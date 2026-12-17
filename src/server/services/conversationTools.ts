import { INBOX_SESSION_ID } from '@lobechat/const';
import type { LobeChatDatabase, Transaction } from '@lobechat/database';
import { TRPCError } from '@trpc/server';
import { and, eq, isNull } from 'drizzle-orm';

import {
  agents,
  agentsToSessions,
  chatGroupsAgents,
  messagePlugins,
  messages,
  sessions,
} from '@/database/schemas';
import {
  AskUserApi,
  AskUserIdentifier,
  RoleApi,
  RoleIdentifier,
  TodoApi,
  TodoIdentifier,
} from '@/tools/conversation';
import {
  type Answer,
  type DecisionInput,
  askArgs,
  pending,
  questionHash,
  roleArgs,
  roleHash,
  todoArgs,
} from '@/tools/conversation/schema';

import { withConversationWriteLockOrThrow } from './conversationWriteLock';
import { canResumeToolTurn } from './skillTools';

type Database = LobeChatDatabase | Transaction;
const conflict = () =>
  new TRPCError({ code: 'CONFLICT', message: 'The request or assistant has changed.' });

// Resolve the speaker from the stored parent. The model cannot select an assistant to edit.
const findSpeaker = async (db: Database, userId: string, parentId: string) => {
  const [parent] = await db
    .select({
      agentId: messages.agentId,
      groupId: messages.groupId,
      sessionId: messages.sessionId,
    })
    .from(messages)
    .where(
      and(eq(messages.id, parentId), eq(messages.userId, userId), eq(messages.role, 'assistant')),
    );
  if (!parent) return;
  const fields = { id: agents.id, instructions: agents.systemRole, title: agents.title };
  const owned = eq(agents.userId, userId);
  if (parent.groupId) {
    if (!parent.agentId) return;
    const [member] = await db
      .select(fields)
      .from(agents)
      .innerJoin(chatGroupsAgents, eq(agents.id, chatGroupsAgents.agentId))
      .where(
        and(
          owned,
          eq(agents.id, parent.agentId),
          eq(chatGroupsAgents.userId, userId),
          eq(chatGroupsAgents.chatGroupId, parent.groupId),
          eq(chatGroupsAgents.enabled, true),
        ),
      );
    return member;
  }
  const [speaker] = await db
    .select(fields)
    .from(agents)
    .innerJoin(agentsToSessions, eq(agents.id, agentsToSessions.agentId))
    .innerJoin(sessions, eq(agentsToSessions.sessionId, sessions.id))
    .where(
      and(
        owned,
        eq(agentsToSessions.userId, userId),
        eq(sessions.userId, userId),
        parent.sessionId && parent.sessionId !== INBOX_SESSION_ID
          ? eq(sessions.id, parent.sessionId)
          : eq(sessions.slug, INBOX_SESSION_ID),
      ),
    );
  return speaker;
};

export const prepareConversationTool = async (
  db: Database,
  userId: string,
  input: {
    apiName: string;
    args?: unknown;
    identifier: string;
    parentId: string;
  },
) => {
  const { apiName, args, identifier, parentId } = input;
  if (identifier === TodoIdentifier && apiName === TodoApi) {
    const parsed = todoArgs.safeParse(args);
    return parsed.success
      ? parsed.data
      : { error: 'Provide 1–30 tasks with at most one active step.' };
  }
  if (identifier === AskUserIdentifier && apiName === AskUserApi) {
    const parsed = askArgs.safeParse(args);
    if (!parsed.success)
      return {
        error:
          'Provide valid questions with distinct choices and an optional recommendation from those choices.',
      };
    return {
      proposalHash: questionHash(parentId, parsed.data.questions),
      status: 'pending' as const,
    };
  }
  if (identifier === RoleIdentifier && apiName === RoleApi) {
    const parsed = roleArgs.safeParse(args);
    if (!parsed.success) return { error: 'Provide the complete replacement instructions.' };
    const speaker = await findSpeaker(db, userId, parentId);
    if (!speaker) return { error: 'The assistant is unavailable.' };
    if (speaker.instructions === parsed.data.instructions)
      return { error: 'The instructions have not changed.' };
    return {
      proposalHash: roleHash(
        parentId,
        speaker.id,
        speaker.instructions ?? '',
        parsed.data.instructions,
      ),
      status: 'pending' as const,
    };
  }
  return { error: 'Unknown chat tool.' };
};

const getPendingRequest = async (db: Database, userId: string, messageId: string, hash: string) => {
  const [row] = await db
    .select({
      apiName: messagePlugins.apiName,
      args: messagePlugins.arguments,
      content: messages.content,
      groupId: messages.groupId,
      identifier: messagePlugins.identifier,
      parentId: messages.parentId,
      sessionId: messages.sessionId,
      threadId: messages.threadId,
      topicId: messages.topicId,
    })
    .from(messages)
    .innerJoin(
      messagePlugins,
      and(eq(messages.id, messagePlugins.id), eq(messagePlugins.userId, userId)),
    )
    .where(and(eq(messages.id, messageId), eq(messages.role, 'tool'), eq(messages.userId, userId)))
    .for('update');
  if (!row?.parentId || !row.content || !row.args) throw conflict();
  try {
    if (pending.parse(JSON.parse(row.content)).proposalHash !== hash) throw conflict();
    return { ...row, args: JSON.parse(row.args) as unknown, parentId: row.parentId };
  } catch {
    throw conflict();
  }
};

const rolePreview = async (
  db: Database,
  userId: string,
  row: Awaited<ReturnType<typeof getPendingRequest>>,
  hash: string,
) => {
  if (row.identifier !== RoleIdentifier || row.apiName !== RoleApi) throw conflict();
  const speaker = await findSpeaker(db, userId, row.parentId);
  const draft = roleArgs.safeParse(row.args);
  if (
    !speaker ||
    !draft.success ||
    roleHash(row.parentId, speaker.id, speaker.instructions ?? '', draft.data.instructions) !== hash
  )
    throw conflict();
  return { ...speaker, proposed: draft.data.instructions };
};

export const previewAssistantRole = async (
  db: LobeChatDatabase,
  userId: string,
  messageId: string,
  hash: string,
) => rolePreview(db, userId, await getPendingRequest(db, userId, messageId, hash), hash);

export const decideConversationTool = async (
  db: LobeChatDatabase,
  userId: string,
  input: DecisionInput,
) =>
  withConversationWriteLockOrThrow(db, userId, async (tx) => {
    const { decision, messageId, proposalHash } = input;
    const row = await getPendingRequest(tx, userId, messageId, proposalHash);
    let result:
      | { status: 'approved' | 'rejected' | 'skipped' }
      | { answers: Answer[]; status: 'answered' };
    if (row.identifier === RoleIdentifier && row.apiName === RoleApi) {
      if (decision.action === 'approve') {
        const speaker = await rolePreview(tx, userId, row, proposalHash);
        const [updated] = await tx
          .update(agents)
          .set({ systemRole: speaker.proposed, updatedAt: new Date() })
          .where(
            and(
              eq(agents.id, speaker.id),
              eq(agents.userId, userId),
              speaker.instructions === null
                ? isNull(agents.systemRole)
                : eq(agents.systemRole, speaker.instructions),
            ),
          )
          .returning({ id: agents.id });
        if (!updated) throw conflict();
        result = { status: 'approved' };
      } else if (decision.action === 'reject') result = { status: 'rejected' };
      else throw conflict();
    } else if (row.identifier === AskUserIdentifier && row.apiName === AskUserApi) {
      const parsed = askArgs.safeParse(row.args);
      if (!parsed.success || questionHash(row.parentId, parsed.data.questions) !== proposalHash)
        throw conflict();
      if (decision.action === 'skip') result = { status: 'skipped' };
      else if (decision.action === 'submit') {
        const { answers } = decision;
        const { questions } = parsed.data;
        if (
          answers.length !== questions.length ||
          answers.some(
            ({ choices, text }, i) =>
              (!choices.length && !text) ||
              (!questions[i].multiple && choices.length > 1) ||
              new Set(choices).size !== choices.length ||
              choices.some((choice) => !questions[i].options?.includes(choice)),
          )
        )
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Check the answers for each question.',
          });
        result = { answers, status: 'answered' };
      } else throw conflict();
    } else throw conflict();

    await tx
      .update(messages)
      .set({ content: JSON.stringify(result), updatedAt: new Date() })
      .where(and(eq(messages.id, messageId), eq(messages.userId, userId)));
    return { ...result, shouldContinue: await canResumeToolTurn(tx, userId, row) };
  });
