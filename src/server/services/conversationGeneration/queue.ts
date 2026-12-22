import { LOADING_FLAT } from '@lobechat/const';
import type { LobeChatDatabase, Transaction } from '@lobechat/database';
import {
  type ChangeQueuedMessageInput,
  type ConversationGenerationOperation,
  type MessageQueueScope,
  type QueueMessageInput,
  type QueuedMessage,
  buildConversationGenerationLane,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';

import { ConversationGenerationModel } from '@/database/models/conversationGeneration';
import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import {
  conversationGenerationEvents as events,
  files,
  messages,
  conversationGenerationOperations as operations,
  conversationQueuedMessages as queue,
} from '@/database/schemas';
import { buildHistorySummaryForRequest } from '@/helpers/memoryArchivePrompt';
import { hashGenerationDebugValue, logGenerationDebugSafe } from '@/libs/logger/generationDebug';
import { withConversationWriteLockOrThrow } from '@/server/services/conversationWriteLock';

import { clearUnfinishedPlaceholders } from './assistantPlaceholders';
import { CONVERSATION_GENERATION_TURN_COMPLETE } from './constants';
import { resolveConversationRuntimePayload } from './credentials';
import {
  resolveConversationInboxSessionId,
  toPersistedConversationSessionId,
} from './inboxSession';
import { ConversationGenerationService } from './service';
import { findUnsupportedConversationTool } from './tools';

type Draft = typeof queue.$inferSelect;

const conflict = () =>
  new TRPCError({ code: 'CONFLICT', message: 'The conversation queue changed.' });
const requestKey = (id: string) => `chat-queue:${id}`;

const validateContent = (content: string, fileIds: string[]) => {
  if (!content.trim() && !fileIds.length) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'A queued message cannot be empty.' });
  }
};

const isRunning = (operation: ConversationGenerationOperation) =>
  operation.status === 'pending' || operation.status === 'processing';

export class ConversationQueueService {
  constructor(
    private db: LobeChatDatabase,
    private userId: string,
  ) {}

  private lane = (scope: MessageQueueScope) =>
    buildConversationGenerationLane({
      sessionId: toPersistedConversationSessionId(scope.sessionId),
      threadId: scope.threadId,
      topicId: scope.topicId,
      userId: this.userId,
    });

  private inLane = (lane: string) => and(eq(queue.userId, this.userId), eq(queue.lane, lane));

  private latestReply = async (tx: Transaction, scope: MessageQueueScope) => {
    const op = await tx.query.conversationGenerationOperations.findFirst({
      orderBy: desc(operations.laneGeneration),
      where: and(eq(operations.userId, this.userId), eq(operations.lane, this.lane(scope))),
    });
    if (
      !op ||
      op.groupId ||
      !['chat', 'continue', 'regenerate'].includes(op.kind) ||
      resolveConversationInboxSessionId(op.sessionId) !== scope.sessionId ||
      op.topicId !== (scope.topicId ?? null) ||
      op.threadId !== (scope.threadId ?? null)
    )
      throw conflict();
    return op;
  };

  private validateAnchor = async (
    tx: Transaction,
    op: ConversationGenerationOperation,
    id: string,
  ) => {
    const message = await tx.query.messages.findFirst({
      columns: { groupId: true, sessionId: true, threadId: true, topicId: true },
      where: and(eq(messages.userId, this.userId), eq(messages.id, id)),
    });
    if (
      !message ||
      message.groupId ||
      message.sessionId !== op.sessionId ||
      message.topicId !== op.topicId ||
      message.threadId !== op.threadId
    )
      throw conflict();
  };

  private validateFiles = async (tx: Transaction, fileIds: string[]) => {
    if (!fileIds.length) return;
    const owned = await tx
      .select({ id: files.id })
      .from(files)
      .where(and(eq(files.userId, this.userId), inArray(files.id, fileIds)));
    if (owned.length !== fileIds.length) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'An attachment is unavailable.' });
    }
  };

  list = (scope: MessageQueueScope): Promise<QueuedMessage[]> =>
    this.db
      .select({
        content: queue.content,
        editing: queue.editing,
        fileIds: queue.fileIds,
        id: queue.id,
        revision: queue.revision,
      })
      .from(queue)
      .where(this.inLane(this.lane(scope)))
      .orderBy(asc(queue.position));

  add = async (input: QueueMessageInput) => {
    const { config, content, id } = input;
    const fileIds = [...new Set(input.fileIds)];
    validateContent(content, fileIds);
    if (await findUnsupportedConversationTool({ config, db: this.db, userId: this.userId })) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'This tool needs an open tab.' });
    }
    await resolveConversationRuntimePayload({
      db: this.db,
      fetchOnClient: config.fetchOnClient,
      provider: config.provider,
      userId: this.userId,
    });
    return withConversationWriteLockOrThrow(this.db, this.userId, async (tx) => {
      const model = new ConversationGenerationModel(tx, this.userId);
      const source = await model.findById(input.operationId);
      if (!source || source.groupId) throw conflict();
      const lane = source.lane;
      const requestedLane = this.lane(input);
      if (lane !== requestedLane) {
        // Accept an in-flight add only when this exact operation moved from the requested lane.
        const moved =
          !input.topicId &&
          source.topicId &&
          (await tx.query.conversationGenerationEvents.findFirst({
            columns: { id: true },
            where: and(
              eq(events.operationId, source.id),
              eq(events.userId, this.userId),
              eq(events.type, 'queue'),
              sql`${events.payload}->>'previousLane' = ${requestedLane}`,
            ),
          }));
        if (!moved) throw conflict();
      }
      const sent = await model.findByIdempotencyKey(requestKey(id));
      if (sent) {
        if (sent.lane !== lane) throw conflict();
        return;
      }
      const existing = await tx.query.conversationQueuedMessages.findFirst({
        where: and(this.inLane(lane), eq(queue.id, id)),
      });
      if (existing) return;

      // Image retries update the existing tool message without creating a new assistant.
      const anchor =
        source.config.imageRetry?.messageId || source.userMessageId || source.assistantMessageId;
      if (!anchor) throw conflict();
      await this.validateAnchor(tx, source, anchor);

      const latest = await this.latestReply(
        tx,
        lane === requestedLane ? input : { ...input, topicId: source.topicId },
      );
      await this.validateFiles(tx, fileIds);
      await tx.insert(queue).values({
        anchorMessageId: anchor,
        config,
        content,
        fileIds,
        id,
        lane,
        userId: this.userId,
      });
      logGenerationDebugSafe('message_queued', {
        operationHash: hashGenerationDebugValue(source.id),
        spanId: config.debugSpanId,
      });
      // Completion may have acquired the write lock before this request.
      if (!(await this.sendNext(tx, latest))) await this.notify(tx, latest, false);
    });
  };

  change = (input: ChangeQueuedMessageInput) =>
    withConversationWriteLockOrThrow(this.db, this.userId, async (tx) => {
      const { change, id, revision } = input;
      const current = await this.latestReply(tx, input);
      const where = and(this.inLane(current.lane), eq(queue.id, id), eq(queue.revision, revision));
      const [draft] = await tx.select().from(queue).where(where).for('update');
      if (!draft) throw conflict();
      switch (change.type) {
        case 'sendNow': {
          // A stale button must never interrupt a new turn that just won the race.
          if (isRunning(current) && current.id !== change.operationId) throw conflict();
          await this.send(tx, current, draft, true);
          return;
        }
        case 'edit': {
          await tx
            .update(queue)
            .set({ editing: true, revision: revision + 1 })
            .where(where);
          break;
        }
        case 'save': {
          validateContent(change.content, draft.fileIds);
          await tx
            .update(queue)
            .set({
              ...(draft.config.ragQuery !== undefined && {
                config: { ...draft.config, ragQuery: change.content },
              }),
              content: change.content,
              editing: false,
              revision: revision + 1,
            })
            .where(where);
          break;
        }
        case 'delete': {
          await tx.delete(queue).where(where);
          break;
        }
      }
      if (!(await this.sendNext(tx, current))) await this.notify(tx, current, false);
    });

  // Serialize the terminal event and handoff with queue edits and Send now.
  finishReply = (
    operation: ConversationGenerationOperation,
    finish: (tx: Transaction) => Promise<ConversationGenerationOperation | undefined>,
  ) =>
    withConversationWriteLockOrThrow(
      this.db,
      this.userId,
      async (tx) => {
        // Save Topic can move the operation after the worker claimed it.
        const completed = await finish(tx);
        if (completed) await this.sendNext(tx, completed);
      },
      operation.conversationVersion ?? undefined,
    );

  private hasCompletedAnswer = async (tx: Transaction, op: ConversationGenerationOperation) => {
    const image = op.config.imageRetry;
    const id = image?.messageId ?? op.assistantMessageId;
    if (!id) return false;
    const answer = await new MessageModel(tx, this.userId).findById(id);
    if (!answer || answer.error || answer.content === LOADING_FLAT) return false;
    if (image) {
      return (
        answer.role === 'tool' &&
        answer.metadata?.chatImage?.operationId === op.id &&
        answer.metadata.serverToolSuccess === true
      );
    }
    // Only completed tool stops have this marker. A question can also finish its worker job.
    const complete =
      (answer.metadata as Record<string, unknown> | null)?.[
        CONVERSATION_GENERATION_TURN_COMPLETE
      ] === true;
    if (answer.tools?.length) return complete;
    return !!answer.content?.trim() || (complete && !!answer.reasoning?.content?.trim());
  };

  private sendNext = async (tx: Transaction, op: ConversationGenerationOperation) => {
    if (op.status !== 'succeeded') return false;
    const [head] = await tx
      .select()
      .from(queue)
      .where(this.inLane(op.lane))
      .orderBy(asc(queue.position))
      .limit(1)
      .for('update');
    if (!head || head.editing || !(await this.hasCompletedAnswer(tx, op))) return false;

    try {
      // A removed attachment or job error must not undo a reply or an edit.
      await tx.transaction((savepoint) => this.send(savepoint, op, head, false));
      return true;
    } catch {
      logGenerationDebugSafe('queue_dispatch_failed', {
        operationHash: hashGenerationDebugValue(op.id),
        spanId: head.config.debugSpanId,
      });
      return false;
    }
  };

  private send = async (
    tx: Transaction,
    op: ConversationGenerationOperation,
    draft: Draft,
    immediate: boolean,
  ) => {
    const { content, fileIds } = draft;
    const { knowledge, ...config } = draft.config;
    const sessionId = toPersistedConversationSessionId(op.sessionId);
    const topicId = op.topicId ?? undefined;
    const threadId = op.threadId ?? undefined;
    // Saving a previously untitled conversation can relocate the anchor while the draft waits.
    await this.validateAnchor(tx, op, draft.anchorMessageId);
    await this.validateFiles(tx, fileIds);
    const topic = topicId ? await new TopicModel(tx, this.userId).findById(topicId) : undefined;
    if (topicId && !topic) throw conflict();
    const useSummary = !!topic && !threadId && !!config.chatConfig?.enableCompressHistory;
    const user = await new MessageModel(tx, this.userId).create({
      content,
      files: fileIds,
      metadata: {
        ...(!topicId && knowledge && { knowledge }),
        ...(config.activatedSkillIds?.length && {
          skills: { activated: config.activatedSkillIds },
        }),
      },
      role: 'user',
      sessionId: sessionId!,
      threadId,
      topicId,
    });
    const next = await new ConversationGenerationService(this.db, this.userId).enqueueInTransaction(
      tx,
      {
        config: {
          ...config,
          historySummary: buildHistorySummaryForRequest({
            archives: topic?.metadata?.memoryArchives,
            enableCompressHistory: useSummary,
            enableUserMemoryArchive: config.chatConfig?.enableUserMemoryArchive,
            topicSummary: topic?.historySummary ?? undefined,
          }),
          historySummaryLastMessageId: useSummary
            ? topic?.metadata?.historySummaryLastMessageId
            : undefined,
        },
        conversationVersion: op.conversationVersion ?? undefined,
        debugSpanId: config.debugSpanId,
        idempotencyKey: requestKey(draft.id),
        kind: 'chat',
        parentMessageId: user.id,
        replaceActive: immediate,
        sessionId,
        threadId,
        topicId,
        userMessageId: user.id,
      },
    );
    if (immediate && isRunning(op))
      await clearUnfinishedPlaceholders(tx, this.userId, [op.assistantMessageId]);
    await tx.delete(queue).where(and(this.inLane(op.lane), eq(queue.id, draft.id)));
    await this.notify(tx, next, true);
  };

  private notify = async (
    tx: Transaction,
    op: ConversationGenerationOperation,
    started: boolean,
  ) => {
    await new ConversationGenerationModel(tx, this.userId).insertEvent({
      operationId: op.id,
      payload: {
        ...(started && {
          assistantMessageId: op.assistantMessageId,
          lane: op.lane,
          laneGeneration: op.laneGeneration,
        }),
        sessionId: resolveConversationInboxSessionId(op.sessionId),
        started,
        threadId: op.threadId,
        topicId: op.topicId,
      },
      revision: 0,
      type: 'queue',
    });
  };
}
