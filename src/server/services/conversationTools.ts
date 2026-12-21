import { INBOX_SESSION_ID } from '@lobechat/const';
import type { LobeChatDatabase, Transaction } from '@lobechat/database';
import { TRPCError } from '@trpc/server';
import { and, desc, eq, gt, inArray, isNull, lte } from 'drizzle-orm';
import isEqual from 'fast-deep-equal';

import {
  agents,
  agentsToSessions,
  chatGroupsAgents,
  messagePlugins,
  messages,
  sessions,
} from '@/database/schemas';
import {
  fingerprintAssistantRole,
  hashGenerationDebugValue,
  logGenerationDebugSafe,
} from '@/libs/logger/generationDebug';
import {
  AskUserApi,
  AskUserIdentifier,
  RoleApi,
  RoleIdentifier,
  RoleReadApi,
  RoleReadIdentifier,
  TodoApi,
  TodoIdentifier,
} from '@/tools/conversation';
import {
  type Answer,
  type DecisionInput,
  askArgs,
  pending,
  questionHash,
  readRoleDecision,
  roleArgs,
  roleHash,
  roleReadArgs,
  todoArgs,
} from '@/tools/conversation/schema';
import { KnowledgeManifest } from '@/tools/knowledge';
import { KnowledgeIdentifier } from '@/tools/knowledge/model';
import { safeParseJSON } from '@/utils/safeParseJSON';

import { withConversationWriteLockOrThrow } from './conversationWriteLock';
import { missing, writePage } from './knowledge/pages';
import {
  knowledgeAccess,
  knowledgeFailure,
  prepareKnowledgeChange,
  readKnowledge,
  repeatsFailedAttachment,
} from './knowledge/tools';
import { canResumeToolTurn } from './skillTools';

type Database = LobeChatDatabase | Transaction;
const conflict = () =>
  new TRPCError({ code: 'CONFLICT', message: 'The request or assistant has changed.' });

// Resolve the speaker from the stored parent. The model cannot select an assistant to edit.
const findRoleParent = async (db: Database, userId: string, parentId: string) => {
  const [parent] = await db
    .select({
      agentId: messages.agentId,
      groupId: messages.groupId,
      messageOrder: messages.messageOrder,
      sessionId: messages.sessionId,
      threadId: messages.threadId,
      topicId: messages.topicId,
    })
    .from(messages)
    .where(
      and(eq(messages.id, parentId), eq(messages.userId, userId), eq(messages.role, 'assistant')),
    );
  return parent;
};

type RoleParent = Awaited<ReturnType<typeof findRoleParent>>;

const currentTurnTools = async (db: Database, userId: string, parent: RoleParent) => {
  const scope = and(
    eq(messages.userId, userId),
    parent.topicId ? eq(messages.topicId, parent.topicId) : isNull(messages.topicId),
    parent.groupId ? eq(messages.groupId, parent.groupId) : isNull(messages.groupId),
    parent.threadId ? eq(messages.threadId, parent.threadId) : isNull(messages.threadId),
    parent.groupId || parent.topicId
      ? undefined
      : parent.sessionId
        ? eq(messages.sessionId, parent.sessionId)
        : isNull(messages.sessionId),
    lte(messages.messageOrder, parent.messageOrder),
  );
  const [lastUser] = await db
    .select({ order: messages.messageOrder })
    .from(messages)
    .where(and(scope, eq(messages.role, 'user')))
    .orderBy(desc(messages.messageOrder))
    .limit(1);
  const turnParents = db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        scope,
        eq(messages.role, 'assistant'),
        lastUser ? gt(messages.messageOrder, lastUser.order) : undefined,
        parent.groupId && parent.agentId ? eq(messages.agentId, parent.agentId) : undefined,
      ),
    );
  return and(
    eq(messages.userId, userId),
    eq(messages.role, 'tool'),
    eq(messagePlugins.userId, userId),
    inArray(messages.parentId, turnParents),
  );
};

// Check persisted decisions even if the provider emits a tool absent from its request.
const hasRoleDecision = async (db: Database, userId: string, parent: RoleParent) => {
  const scope = await currentTurnTools(db, userId, parent);
  const results = await db
    .select({ content: messages.content })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(and(scope, eq(messagePlugins.identifier, RoleIdentifier)));
  return results.some(({ content }) => readRoleDecision(content));
};

// Intervening reads can hide a repeated failure from the consecutive-batch loop guard.
const repeatedKnowledgeFailure = async (
  db: Database,
  userId: string,
  parentId: string,
  apiName: string,
  args: unknown,
  reason: string,
) => {
  const parent = await findRoleParent(db, userId, parentId);
  if (!parent) return false;
  const scope = await currentTurnTools(db, userId, parent);
  const previous = await db
    .select({ args: messagePlugins.arguments, content: messages.content })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(
      and(
        scope,
        eq(messagePlugins.identifier, KnowledgeIdentifier),
        eq(messagePlugins.apiName, apiName),
      ),
    );
  const failures = previous
    .filter((row) => safeParseJSON(row.content ?? '')?.reason === reason)
    .map((row) => safeParseJSON(row.args ?? ''));
  if (failures.some((input) => isEqual(input, args))) return true;
  if (apiName !== 'kb_attach' || reason !== 'file_unavailable') return false;
  return repeatsFailedAttachment(db, userId, args, failures);
};

const findSpeaker = async (db: Database, userId: string, parent: RoleParent) => {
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

export const loadSavedAssistantRole = async (db: Database, userId: string, parentId: string) => {
  const parent = await findRoleParent(db, userId, parentId);
  if (!parent) return;
  const speaker = await findSpeaker(db, userId, parent);
  if (speaker) return speaker.instructions ?? '';
};

const resolveAccess = async (db: Database, userId: string, parentId: string) => {
  const parent = await findRoleParent(db, userId, parentId);
  if (!parent) throw missing();
  const speaker = await findSpeaker(db, userId, parent);
  if (!speaker) throw missing();
  return knowledgeAccess(db, userId, parentId, parent, speaker.id);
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
  if (identifier === KnowledgeIdentifier) {
    const operation = KnowledgeManifest.api.some((entry) => entry.name === apiName)
      ? apiName
      : 'unknown';
    try {
      const access = await resolveAccess(db, userId, parentId);
      if (['kb_list', 'kb_read', 'kb_search'].includes(apiName)) {
        const data = await readKnowledge(access, apiName, args);
        logGenerationDebugSafe('builtin_tool_settled', {
          operation,
          outcome: 'completed',
          toolName: identifier,
        });
        return { data };
      }
      const { proposalHash } = await prepareKnowledgeChange(access, apiName, args);
      logGenerationDebugSafe('builtin_tool_settled', {
        operation,
        outcome: 'pending',
        toolName: identifier,
      });
      return { proposalHash, status: 'pending' as const };
    } catch (error) {
      const failure = knowledgeFailure(error, apiName);
      const retryBlocked =
        failure.reason !== 'internal_error' &&
        (await repeatedKnowledgeFailure(db, userId, parentId, apiName, args, failure.reason));
      logGenerationDebugSafe('builtin_tool_settled', {
        operation,
        outcome: 'failed',
        reason: failure.reason,
        retryBlocked,
        toolName: identifier,
      });
      return {
        ...failure,
        error: (retryBlocked ? 'Repeated attempt stopped. ' : '') + failure.error,
        retryBlocked,
      };
    }
  }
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
  if (identifier === RoleReadIdentifier && apiName === RoleReadApi) {
    if (!roleReadArgs.safeParse(args).success) return { error: 'Read the role without arguments.' };
    const role = await loadSavedAssistantRole(db, userId, parentId);
    if (role === undefined) return { error: 'The assistant is unavailable.' };
    // Persist only the receipt. The next model request loads the text for this speaker.
    return { status: 'roleRead' as const };
  }
  if (identifier === RoleIdentifier && apiName === RoleApi) {
    const parsed = roleArgs.safeParse(args);
    if (!parsed.success) return { error: 'Provide the complete replacement instructions.' };
    const parent = await findRoleParent(db, userId, parentId);
    if (!parent) return { error: 'The assistant is unavailable.' };
    if (await hasRoleDecision(db, userId, parent))
      return { error: 'The user already decided this role change. Wait for a new user request.' };
    const speaker = await findSpeaker(db, userId, parent);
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
  const parent = await findRoleParent(db, userId, row.parentId);
  if (!parent || (await hasRoleDecision(db, userId, parent))) throw conflict();
  const speaker = await findSpeaker(db, userId, parent);
  const draft = roleArgs.safeParse(row.args);
  if (
    !speaker ||
    !draft.success ||
    roleHash(row.parentId, speaker.id, speaker.instructions ?? '', draft.data.instructions) !== hash
  )
    throw conflict();
  return { ...speaker, proposed: draft.data.instructions };
};

const knowledgePreview = async (
  db: Database,
  userId: string,
  row: Awaited<ReturnType<typeof getPendingRequest>>,
  hash: string,
) => {
  if (row.identifier !== KnowledgeIdentifier || !row.apiName) throw conflict();
  const access = await resolveAccess(db, userId, row.parentId);
  const change = await prepareKnowledgeChange(access, row.apiName, row.args);
  if (change.proposalHash !== hash) throw conflict();
  return change;
};

export const previewKnowledge = async (
  db: LobeChatDatabase,
  userId: string,
  messageId: string,
  hash: string,
) => {
  const request = await getPendingRequest(db, userId, messageId, hash);
  const { preview } = await knowledgePreview(db, userId, request, hash);
  return preview;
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
) => {
  let approval: { approvedRoleHash?: string; savedRoleHash?: string } | undefined;
  const decisionResult = await withConversationWriteLockOrThrow(db, userId, async (tx) => {
    const { decision, messageId, proposalHash } = input;
    const row = await getPendingRequest(tx, userId, messageId, proposalHash);
    let result:
      | { pageId?: string; status: 'approved' | 'rejected' | 'skipped' }
      | { answers: Answer[]; status: 'answered' };
    if (row.identifier === KnowledgeIdentifier) {
      if (decision.action === 'approve') {
        const change = await knowledgePreview(tx, userId, row, proposalHash);
        const page = await writePage(tx, userId, change.input);
        result = { pageId: page.id, status: 'approved' };
      } else if (decision.action === 'reject') result = { status: 'rejected' };
      else throw conflict();
    } else if (row.identifier === RoleIdentifier && row.apiName === RoleApi) {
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
          .returning({ systemRole: agents.systemRole });
        if (!updated) throw conflict();
        approval = {
          approvedRoleHash: fingerprintAssistantRole(messageId, speaker.proposed),
          savedRoleHash: fingerprintAssistantRole(messageId, updated.systemRole),
        };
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
  if (approval) {
    logGenerationDebugSafe('role_approval', {
      ...approval,
      messageHash: hashGenerationDebugValue(input.messageId),
    });
  }
  return decisionResult;
};
