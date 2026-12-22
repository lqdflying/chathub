import { LOADING_FLAT } from '@lobechat/const';
import type { LobeChatDatabase, Transaction } from '@lobechat/database';
import {
  ConversationGenerationEnqueueInput,
  ConversationGenerationEnqueueSchema,
  buildConversationGenerationLane,
  isActiveConversationGenerationStatus,
  isRetryableTerminalConversationGenerationStatus,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { sql } from 'drizzle-orm';
import { makeWorkerUtils } from 'graphile-worker';

import { AsyncTaskModel } from '@/database/models/asyncTask';
import { ConversationGenerationModel } from '@/database/models/conversationGeneration';
import { MessageModel } from '@/database/models/message';
import { attachPlanningPhaseEnteredAt } from '@/helpers/planningPhaseEnteredAt';
import { hashGenerationDebugValue, logGenerationDebugSafe } from '@/libs/logger/generationDebug';
import { describeToolsDebugError } from '@/libs/logger/toolsDebug';
import { withConversationWriteLockOrThrow } from '@/server/services/conversationWriteLock';

import {
  clearOperationPlaceholders,
  finalizeOperationWithCleanup,
  withConversationDbTransaction,
} from './assistantPlaceholders';
import {
  CONVERSATION_GENERATION_CLEANUP_PAGE_SIZE,
  CONVERSATION_GENERATION_EVENT_PAGE_SIZE,
  CONVERSATION_GENERATION_MAX_ATTEMPTS,
  CONVERSATION_GENERATION_SSE_REPLAY_GAP_MAX,
  CONVERSATION_GENERATION_STALE_PROCESSING_MS,
  CONVERSATION_GENERATION_TASK,
} from './constants';
import { resolveConversationRuntimePayload } from './credentials';
import {
  toPersistedConversationMessageSessionId,
  toPersistedConversationSessionId,
} from './inboxSession';
import { findUnsupportedConversationTool } from './tools';

let workerUtilsPromise: Promise<Awaited<ReturnType<typeof makeWorkerUtils>>> | undefined;

const getWorkerUtils = async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required for conversation generation');
  }
  workerUtilsPromise ??= (async () => {
    const utils = await makeWorkerUtils({ connectionString: process.env.DATABASE_URL });
    await utils.migrate();
    return utils;
  })();
  return workerUtilsPromise;
};

interface EnqueueGraphileJobOptions {
  jobKey?: string;
  runAt?: Date;
}

const readGraphileJobId = (result: unknown, fallback: string) => {
  const rows = Array.isArray(result)
    ? result
    : (result as { rows?: Array<{ workerJobId?: string }> } | undefined)?.rows;
  return rows?.[0]?.workerJobId ? String(rows[0].workerJobId) : fallback;
};

const enqueueGraphileJobInDatabase = async (
  database: LobeChatDatabase | Transaction,
  payload: { operationId: string; userId: string },
  options: EnqueueGraphileJobOptions = {},
) => {
  const jobKey = options.jobKey ?? payload.operationId;
  const runAt = options.runAt ? options.runAt.toISOString() : null;
  const result = await database.execute(sql`
    SELECT (graphile_worker.add_job(
      ${CONVERSATION_GENERATION_TASK},
      ${JSON.stringify(payload)}::json,
      job_key := ${jobKey},
      run_at := COALESCE(${runAt}::timestamptz, now()),
      max_attempts := ${CONVERSATION_GENERATION_MAX_ATTEMPTS}
    )).id::text AS "workerJobId"
  `);
  return readGraphileJobId(result, jobKey);
};

const enqueueGraphileJobWithRecovery = async (
  database: LobeChatDatabase,
  payload: { operationId: string; userId: string },
  options: EnqueueGraphileJobOptions = {},
) => {
  const jobKey = options.jobKey ?? payload.operationId;
  try {
    return await enqueueGraphileJobInDatabase(database, payload, options);
  } catch (enqueueError) {
    try {
      const utils = await getWorkerUtils();
      const job = await utils.addJob(CONVERSATION_GENERATION_TASK, payload, {
        jobKey,
        maxAttempts: CONVERSATION_GENERATION_MAX_ATTEMPTS,
        runAt: options.runAt,
      });
      return String(job.id);
    } catch (fallbackError) {
      console.warn('[conversation-generation] failed to enqueue Graphile job', {
        enqueueError: enqueueError instanceof Error ? enqueueError.message : String(enqueueError),
        error: fallbackError instanceof Error ? fallbackError.message : String(fallbackError),
        operationId: payload.operationId,
      });
      return undefined;
    }
  }
};

const describeEnqueueDebugError = (error: unknown) => {
  const trpcCode = error instanceof TRPCError ? error.code : undefined;
  return { errorClass: describeToolsDebugError(error).errorClass, trpcCode };
};

const requestChatImageCancellation = async (
  db: LobeChatDatabase,
  userId: string,
  operationId: string,
) => {
  const rows = await new MessageModel(db, userId).findChatImageMessagesByOperation(operationId);
  const taskIds = new Set<string>();
  for (const row of rows) {
    const metadata = row.metadata as { chatImage?: { items?: Array<{ taskId?: string }> } } | null;
    for (const item of metadata?.chatImage?.items || []) {
      if (item.taskId) taskIds.add(item.taskId);
    }
  }
  const asyncTaskModel = new AsyncTaskModel(db, userId);
  await Promise.all(
    [...taskIds].map((taskId) => asyncTaskModel.requestChatImageCancellation(taskId)),
  );
};

export class ConversationGenerationService {
  constructor(
    private db: LobeChatDatabase,
    private userId: string,
  ) {}

  enqueue = async (input: ConversationGenerationEnqueueInput) => {
    const parsed = ConversationGenerationEnqueueSchema.parse(input);
    logGenerationDebugSafe('enqueue_received', {
      hasIdempotencyKey: Boolean(parsed.idempotencyKey),
      kind: parsed.kind,
      replaceActive: Boolean(parsed.replaceActive),
      spanId: parsed.debugSpanId,
    });
    try {
      const unsupportedTool = await findUnsupportedConversationTool({
        config: parsed.config,
        db: this.db,
        userId: this.userId,
      });
      if (unsupportedTool) {
        logGenerationDebugSafe('enqueue_rejected', {
          kind: parsed.kind,
          reason: unsupportedTool.deferReason || 'unsupported_tool',
          spanId: parsed.debugSpanId,
          toolName: unsupportedTool.identifier,
        });
        return {
          deferred: true,
          reason: unsupportedTool.deferReason || 'unsupported_tool',
          toolName: unsupportedTool.identifier,
        };
      }
      try {
        await resolveConversationRuntimePayload({
          db: this.db,
          fetchOnClient: parsed.config.fetchOnClient,
          provider: parsed.config.provider,
          userId: this.userId,
        });
      } catch (error) {
        if (error instanceof TRPCError && error.code === 'PRECONDITION_FAILED') {
          logGenerationDebugSafe('enqueue_rejected', {
            kind: parsed.kind,
            reason: 'fetch_on_client',
            spanId: parsed.debugSpanId,
          });
          const imageProvider = parsed.config.imageGeneration?.provider;
          return {
            deferred: true,
            reason: 'fetch_on_client',
            ...(parsed.config.plugins?.includes('lobe-image-designer') && imageProvider
              ? { toolName: 'lobe-image-designer' }
              : {}),
          };
        }
        throw error;
      }

      return await withConversationWriteLockOrThrow(
        this.db,
        this.userId,
        async (transaction) => this.enqueueInTransaction(transaction, parsed),
        parsed.expectedConversationVersion,
      );
    } catch (error) {
      // Precise reasons are already logged at the throw site (lane/idempotency
      // CONFLICT). Expected browser deferrals return structured results above.
      if (!(error instanceof TRPCError && error.code === 'CONFLICT')) {
        logGenerationDebugSafe('enqueue_rejected', {
          kind: parsed.kind,
          spanId: parsed.debugSpanId,
          ...describeEnqueueDebugError(error),
        });
      }
      throw error;
    }
  };

  enqueueInTransaction = async (
    transaction: LobeChatDatabase | Transaction,
    input: ConversationGenerationEnqueueInput,
  ) => {
    const parsed = ConversationGenerationEnqueueSchema.parse(input);
    const persistedSessionId = toPersistedConversationSessionId(parsed.sessionId);
    const lane = buildConversationGenerationLane({
      agentId: parsed.agentId,
      groupId: parsed.groupId,
      kind: parsed.kind,
      sessionId: persistedSessionId,
      targetId: parsed.config.targetId,
      threadId: parsed.threadId,
      topicId: parsed.topicId,
      userId: this.userId,
    });
    const model = new ConversationGenerationModel(transaction, this.userId);
    if (parsed.idempotencyKey) {
      const existing = await model.findByIdempotencyKey(parsed.idempotencyKey);
      if (existing) {
        if (
          existing.kind !== parsed.kind ||
          existing.lane !== lane ||
          existing.config.model !== parsed.config.model ||
          existing.config.provider !== parsed.config.provider
        ) {
          logGenerationDebugSafe('enqueue_rejected', {
            kind: parsed.kind,
            reason: 'idempotency_conflict',
            spanId: parsed.debugSpanId,
            trpcCode: 'CONFLICT',
          });
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'Generation idempotency key was already used for another request.',
          });
        }

        // Failed/interrupted/cancelled memory compaction must not stick the topic:
        // retire the key and fall through to create a new Graphile job. Keep true
        // idempotency for pending/processing/cancelling/succeeded.
        const canRetryCompaction =
          parsed.kind === 'memory_compaction' &&
          isRetryableTerminalConversationGenerationStatus(existing.status);
        if (canRetryCompaction) {
          const released = await model.releaseIdempotencyKey(existing.id, parsed.idempotencyKey);
          if (!released) {
            // Lost a race (another enqueue retired the key or status changed).
            // Re-read; if still present, replay as before.
            const raced = await model.findByIdempotencyKey(parsed.idempotencyKey);
            if (raced) {
              logGenerationDebugSafe('enqueue_persisted', {
                idempotentReplay: true,
                kind: parsed.kind,
                spanId: parsed.debugSpanId,
                status: raced.status,
              });
              return raced;
            }
          } else {
            logGenerationDebugSafe('enqueue_persisted', {
              idempotentReplay: false,
              kind: parsed.kind,
              reason: 'retry_after_terminal',
              spanId: parsed.debugSpanId,
              status: existing.status,
            });
          }
        } else {
          logGenerationDebugSafe('enqueue_persisted', {
            idempotentReplay: true,
            kind: parsed.kind,
            spanId: parsed.debugSpanId,
            status: existing.status,
          });
          return existing;
        }
      }
    }

    const messageModel = new MessageModel(transaction, this.userId);
    const active = await model.findActiveByLane(lane);
    if (active && !parsed.replaceActive) {
      logGenerationDebugSafe('enqueue_rejected', {
        kind: parsed.kind,
        reason: 'lane_active',
        spanId: parsed.debugSpanId,
        trpcCode: 'CONFLICT',
      });
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'A generation is already running for this conversation.',
      });
    }
    if (active && parsed.replaceActive) {
      await requestChatImageCancellation(transaction, this.userId, active.id);
      await model.requestCancel(active.id);
    }

    const defaultChat =
      !parsed.topicId &&
      !parsed.groupId &&
      !parsed.threadId &&
      ['chat', 'continue', 'regenerate'].includes(parsed.kind);
    const laneGeneration =
      (await model.findMaxLaneGeneration(
        lane,
        defaultChat ? (persistedSessionId ?? null) : undefined,
      )) + 1;

    let assistantMessageId = parsed.assistantMessageId;
    if (
      ['chat', 'regenerate', 'continue', 'group_agent'].includes(parsed.kind) &&
      !parsed.config.imageRetry &&
      !assistantMessageId
    ) {
      const created = await messageModel.create({
        content: LOADING_FLAT,
        fromModel: parsed.config.model,
        fromProvider: parsed.config.provider,
        groupId: parsed.groupId,
        parentId: parsed.parentMessageId || parsed.userMessageId,
        role: 'assistant',
        sessionId: toPersistedConversationMessageSessionId(parsed.sessionId, parsed.groupId),
        threadId: parsed.threadId,
        topicId: parsed.topicId,
      });
      assistantMessageId = created.id;
    }

    const operation = await model.create({
      agentId: parsed.agentId,
      assistantMessageId,
      config: {
        ...parsed.config,
        debugSpanId: parsed.debugSpanId ?? parsed.config.debugSpanId,
      },
      conversationVersion: parsed.conversationVersion ?? parsed.expectedConversationVersion,
      groupId: parsed.groupId,
      idempotencyKey: parsed.idempotencyKey,
      kind: parsed.kind,
      lane,
      laneGeneration,
      parentMessageId: parsed.parentMessageId,
      sessionId: persistedSessionId,
      threadId: parsed.threadId,
      topicId: parsed.topicId,
      userMessageId: parsed.userMessageId,
    });

    const workerJobId = await enqueueGraphileJobInDatabase(transaction, {
      operationId: operation.id,
      userId: this.userId,
    });
    const queued = await model.update(operation.id, { workerJobId });
    if (!queued) throw new Error('Conversation generation could not record its worker job.');

    logGenerationDebugSafe('enqueue_persisted', {
      idempotencyKeyHash: parsed.idempotencyKey
        ? hashGenerationDebugValue(parsed.idempotencyKey)
        : undefined,
      idempotentReplay: false,
      jobAdded: Boolean(workerJobId),
      kind: parsed.kind,
      laneGeneration,
      laneHash: hashGenerationDebugValue(lane),
      spanId: parsed.debugSpanId,
    });

    return { ...queued, assistantMessageId, workerJobId };
  };

  cancel = async (operationId: string) => {
    const model = new ConversationGenerationModel(this.db, this.userId);
    const current = await model.findById(operationId);
    if (!current) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Generation operation was not found.' });
    }
    if (!isActiveConversationGenerationStatus(current.status)) return current;

    const operation = await model.requestCancel(operationId);
    if (!operation) {
      return (await model.findById(operationId)) || current;
    }
    await requestChatImageCancellation(this.db, this.userId, operationId);

    if (current.status === 'pending') {
      const cancelled = await finalizeOperationWithCleanup({
        db: this.db,
        operation: current,
        status: 'cancelled',
      });
      if (!cancelled) return (await model.findById(operationId)) || operation;
      return cancelled;
    }

    const revision = await model.bumpRevision(operationId);
    await model.insertEvent({
      operationId,
      payload: { status: revision?.status || 'cancelling' },
      revision: revision?.revision ?? operation.revision + 1,
      type: 'status',
    });
    return revision || operation;
  };

  getOperation = async (operationId: string) => {
    const operation = await new ConversationGenerationModel(this.db, this.userId).findById(
      operationId,
    );
    if (!operation) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Generation operation was not found.' });
    }
    return operation;
  };

  getOperationByIdempotencyKey = async (idempotencyKey: string) => {
    return new ConversationGenerationModel(this.db, this.userId).findByIdempotencyKey(
      idempotencyKey,
    );
  };

  listActive = async () => {
    const model = new ConversationGenerationModel(this.db, this.userId);
    const operations = await model.listActiveByUser();
    const missingIds = operations
      .filter(
        (operation) =>
          operation.phase === 'planning' && !operation.config?.planningPhaseEnteredAt,
      )
      .map((operation) => operation.id);
    return attachPlanningPhaseEnteredAt(
      operations,
      await model.latestPlanningPhaseEnteredAt(missingIds),
    );
  };

  listEvents = async (cursor = 0, options?: { liveTail?: boolean }) => {
    const model = new ConversationGenerationModel(this.db, this.userId);
    const latest = await model.latestEventId();
    const liveTail = options?.liveTail ?? cursor === 0;
    if (cursor > latest) {
      return { cursor: latest, events: [], reset: true };
    }
    if (cursor > 0 && latest - cursor > CONVERSATION_GENERATION_SSE_REPLAY_GAP_MAX) {
      return { cursor: latest, events: [], reset: true };
    }
    if (liveTail && cursor === 0) {
      // Announce the tail boundary so the client resyncs. A silent jump
      // would skip a `done` that landed between listActive and this poll.
      return { cursor: latest, events: [], reset: true };
    }
    const events = await model.listEventsAfter(cursor, CONVERSATION_GENERATION_EVENT_PAGE_SIZE);
    return {
      cursor: events.at(-1)?.id ?? cursor,
      events,
      reset: false,
    };
  };
}

export const sweepPendingConversationGenerationJobs = async (db: LobeChatDatabase) => {
  const pending = await new ConversationGenerationModel(db, 'system').listPendingWithoutJob();
  for (const operation of pending) {
    const workerJobId = await enqueueGraphileJobWithRecovery(db, {
      operationId: operation.id,
      userId: operation.userId,
    });
    logGenerationDebugSafe('sweep_reenqueued', {
      ageMs: operation.createdAt
        ? Math.max(0, Date.now() - new Date(operation.createdAt).getTime())
        : undefined,
      jobAdded: Boolean(workerJobId),
      kind: operation.kind,
      operationHash: hashGenerationDebugValue(operation.id),
      reason: 'pending_without_job',
      status: operation.status,
    });
    if (workerJobId) {
      await new ConversationGenerationModel(db, operation.userId).update(operation.id, {
        workerJobId,
      });
    }
  }
};

export const sweepStaleConversationGenerationOperations = async (db: LobeChatDatabase) => {
  const heartbeatBefore = new Date(Date.now() - CONVERSATION_GENERATION_STALE_PROCESSING_MS);
  const systemModel = new ConversationGenerationModel(db, 'system');
  const staleProcessing = await systemModel.listStaleProcessing(heartbeatBefore);

  for (const operation of staleProcessing) {
    const model = new ConversationGenerationModel(db, operation.userId);
    if (operation.attempt >= CONVERSATION_GENERATION_MAX_ATTEMPTS) {
      const error = {
        message: 'Generation stopped responding on its final retry attempt.',
        type: 'StaleProcessing',
      };
      await finalizeOperationWithCleanup({
        db,
        error,
        operation,
        status: 'failed',
      });
      continue;
    }

    const error = {
      message: 'Generation stopped responding and was queued for retry.',
      type: 'StaleProcessing',
    };
    const pending = await model.requeueStaleProcessing(operation.id, heartbeatBefore, error);
    if (!pending) continue;

    await model.insertEvent({
      operationId: operation.id,
      payload: {
        error,
        status: 'pending',
      },
      revision: pending.revision,
      type: 'status',
    });

    const workerJobId = await enqueueGraphileJobWithRecovery(
      db,
      {
        operationId: operation.id,
        userId: operation.userId,
      },
      { jobKey: `${operation.id}:recovery:${pending.revision}` },
    );
    logGenerationDebugSafe('sweep_reenqueued', {
      ageMs: operation.startedAt
        ? Math.max(0, Date.now() - new Date(operation.startedAt).getTime())
        : undefined,
      attempt: operation.attempt,
      jobAdded: Boolean(workerJobId),
      kind: operation.kind,
      operationHash: hashGenerationDebugValue(operation.id),
      reason: 'stale_processing',
      status: 'processing',
    });
    if (workerJobId) {
      await model.update(operation.id, { workerJobId });
    }
  }

  const staleCancelling = await systemModel.listStaleCancelling(heartbeatBefore);
  for (const operation of staleCancelling) {
    await finalizeOperationWithCleanup({
      db,
      operation,
      status: 'cancelled',
    });
  }

  let after: { finishedAt: Date; id: string } | undefined;
  for (;;) {
    const cursor = after;
    const page = await withConversationDbTransaction(db, async (trx) => {
      const rows = await new ConversationGenerationModel(trx, 'system').listUncleanedFinished({
        after: cursor,
        limit: CONVERSATION_GENERATION_CLEANUP_PAGE_SIZE,
      });
      for (const operation of rows) {
        try {
          // Nested trx = SAVEPOINT so a failed statement can ROLLBACK TO it
          // without aborting the page lock transaction.
          await withConversationDbTransaction(trx, async (rowTrx) => {
            await clearOperationPlaceholders(rowTrx, operation);
            await new ConversationGenerationModel(rowTrx, operation.userId).markPlaceholdersCleaned(
              operation.id,
            );
          });
        } catch (error) {
          console.error(
            `[conversation-generation] placeholder cleanup failed for ${operation.id}`,
            error,
          );
        }
      }
      return rows;
    });
    if (page.length === 0) break;
    const last = page.at(-1);
    if (!last?.finishedAt || page.length < CONVERSATION_GENERATION_CLEANUP_PAGE_SIZE) break;
    after = {
      finishedAt: new Date(last.finishedAt),
      id: last.id,
    };
  }
};

export const enqueueConversationGenerationJob = enqueueGraphileJobWithRecovery;

export const isActiveOperation = isActiveConversationGenerationStatus;
