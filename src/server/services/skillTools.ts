import type { LobeChatDatabase, Transaction } from '@lobechat/database';
import { TRPCError } from '@trpc/server';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';

import { SkillModel } from '@/database/models/skill';
import { messagePlugins, messages, userInstalledSkills } from '@/database/schemas';
import { hashGenerationDebugValue, logGenerationDebugSafe } from '@/libs/logger/generationDebug';
import { selectedSkillMetadata } from '@/services/skill/context';
import { parseSkill, serializeSkill } from '@/services/skill/parser';
import { readSkillToolResult, skillArguments, skillProposalHash } from '@/services/skill/proposal';
import type { SkillProposal } from '@/services/skill/proposal';
import { AskUserIdentifier, RoleIdentifier } from '@/tools/conversation';
import { isWaitingForUser } from '@/tools/conversation/schema';
import { KnowledgeIdentifier } from '@/tools/knowledge/model';
import {
  SkillCreateApiName,
  SkillLoaderApiName,
  SkillLoaderManifest,
  SkillUpdateApiName,
} from '@/tools/skills';

import { withConversationWriteLockOrThrow } from './conversationWriteLock';
import { speakerSkillToolIds } from './skillLinks';

const unavailable = { error: 'Choose a skill from available_skills.' };
const invalid = {
  error: 'Provide a valid skill name, description and Markdown instructions within 128 KiB.',
};

const buildSkill = (
  args: { description?: string; instructions?: string; name: string },
  previous?: {
    description: string;
    instructions: string;
  },
) =>
  parseSkill(
    serializeSkill({
      description: args.description ?? previous?.description ?? '',
      identifier: args.name,
      instructions: args.instructions ?? previous?.instructions ?? '',
    }),
  );

export const prepareSkillTool = async (
  model: SkillModel,
  {
    apiName,
    args,
    getToolIds,
    selectedIds,
    topicId,
  }: {
    apiName: string;
    args?: unknown;
    getToolIds?: () => Promise<string[]>;
    selectedIds: string[];
    topicId?: string | null;
  },
) => {
  const parsed = skillArguments.safeParse(args);
  if (!parsed.success) return invalid;
  const input = parsed.data;
  const identifier = input.name;
  const create = apiName === SkillCreateApiName;
  if (!create && apiName !== SkillUpdateApiName && apiName !== SkillLoaderApiName)
    return unavailable;

  if (!create) {
    const skills = topicId
      ? await model.queryTopicSkills(topicId, true)
      : await model.query([identifier]);
    const skill = skills.find((item) => item.identifier === identifier);
    if (!skill) return unavailable;
    const tools = skill.linkedToolIds?.length ? await getToolIds?.() : [];
    if (!selectedSkillMetadata(topicId ? undefined : selectedIds, [skill], tools).length)
      return unavailable;
    if (apiName === SkillLoaderApiName)
      return { contentHash: skill.contentHash, identifier, name: skill.name, status: 'loaded' };
  }

  const current = create ? undefined : await model.findById(identifier);
  if (!create && !current) return unavailable;

  try {
    const draft = buildSkill(input, current);
    if (
      current &&
      current.description === draft.description &&
      current.instructions === draft.instructions
    )
      return { error: 'The proposed skill has no changes.' };
  } catch {
    return invalid;
  }

  const baseHash = current?.contentHash;
  const proposalHash = skillProposalHash(input, baseHash);
  logGenerationDebugSafe('skill_approval', {
    operation: create ? SkillCreateApiName : SkillUpdateApiName,
    outcome: 'pending',
    proposalHash: hashGenerationDebugValue(proposalHash),
    skillHash: hashGenerationDebugValue(identifier),
    topicHash: topicId ? hashGenerationDebugValue(topicId) : undefined,
  });
  return {
    baseHash,
    identifier,
    proposalHash,
    status: 'pending',
  } satisfies SkillProposal;
};

const conflict = () =>
  new TRPCError({ code: 'CONFLICT', message: 'Skill or proposal has changed.' });

// The conversation write lock serializes decisions, including those from other tabs.
// Only the last decision in the latest batch may start a reply.
export const canResumeToolTurn = async (
  tx: Transaction,
  userId: string,
  row: Pick<
    typeof messages.$inferSelect,
    'groupId' | 'parentId' | 'sessionId' | 'threadId' | 'topicId'
  >,
) => {
  if (!row.parentId) return false;
  let memberId: string | undefined;
  if (row.groupId) {
    const [parent] = await tx
      .select({ agentId: messages.agentId })
      .from(messages)
      .where(
        and(
          eq(messages.id, row.parentId),
          eq(messages.userId, userId),
          eq(messages.groupId, row.groupId),
          eq(messages.role, 'assistant'),
        ),
      );
    if (!parent?.agentId) return false;
    memberId = parent.agentId;
  }
  const [latest] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.userId, userId),
        row.topicId ? eq(messages.topicId, row.topicId) : isNull(messages.topicId),
        row.groupId ? eq(messages.groupId, row.groupId) : isNull(messages.groupId),
        row.groupId || row.topicId
          ? undefined
          : row.sessionId
            ? eq(messages.sessionId, row.sessionId)
            : isNull(messages.sessionId),
        row.threadId ? eq(messages.threadId, row.threadId) : isNull(messages.threadId),
        or(
          eq(messages.role, 'user'),
          and(
            eq(messages.role, 'assistant'),
            memberId ? eq(messages.agentId, memberId) : undefined,
          ),
        ),
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.messageOrder))
    .limit(1);
  if (latest?.id !== row.parentId) return false;
  const siblings = await tx
    .select({ content: messages.content, identifier: messagePlugins.identifier })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.parentId, row.parentId),
        eq(messagePlugins.userId, userId),
        inArray(messagePlugins.identifier, [
          SkillLoaderManifest.identifier,
          KnowledgeIdentifier,
          AskUserIdentifier,
          RoleIdentifier,
        ]),
      ),
    );
  return !siblings.some(({ content, identifier }) => {
    if (identifier !== SkillLoaderManifest.identifier)
      return isWaitingForUser(identifier ?? '', content ?? '');
    const result = readSkillToolResult(content ?? '');
    return result && 'status' in result && result.status === 'pending';
  });
};

// Only the authenticated card action can apply a proposal. The model-facing
// tools never receive a write operation or an approval parameter.
export const decideSkillProposal = async (
  db: LobeChatDatabase,
  userId: string,
  input: { approve: boolean; messageId: string; proposalHash: string },
) =>
  withConversationWriteLockOrThrow(db, userId, async (tx) => {
    const owned = and(
      eq(messages.userId, userId),
      eq(messages.id, input.messageId),
      eq(messages.role, 'tool'),
    );
    const [row] = await tx
      .select({
        apiName: messagePlugins.apiName,
        args: messagePlugins.arguments,
        content: messages.content,
        groupId: messages.groupId,
        parentId: messages.parentId,
        sessionId: messages.sessionId,
        threadId: messages.threadId,
        topicId: messages.topicId,
      })
      .from(messages)
      .innerJoin(
        messagePlugins,
        and(
          eq(messagePlugins.id, messages.id),
          eq(messagePlugins.userId, userId),
          eq(messagePlugins.identifier, SkillLoaderManifest.identifier),
        ),
      )
      .where(owned)
      .for('update');
    if (!row?.content || !row.args) throw conflict();
    const pending = readSkillToolResult(row.content);
    if (
      !pending ||
      !('status' in pending) ||
      pending.status !== 'pending' ||
      input.proposalHash !== pending.proposalHash
    )
      throw conflict();
    const identifier = pending.identifier;
    let appliedUpdate:
      | { contentHash: string; descriptionChanged: boolean; instructionsChanged: boolean }
      | undefined;
    if (input.approve) {
      const args = skillArguments.parse(JSON.parse(row.args));
      if (
        args.name !== identifier ||
        skillProposalHash(args, pending.baseHash) !== input.proposalHash
      )
        throw conflict();

      if (row.apiName === SkillCreateApiName && !pending.baseHash) {
        const [created] = await tx
          .insert(userInstalledSkills)
          .values({
            ...buildSkill(args),
            identifier,
            sourceType: 'chat',
            userId,
          })
          .onConflictDoNothing()
          .returning({ identifier: userInstalledSkills.identifier });
        if (!created) throw conflict();
      } else if (row.apiName === SkillUpdateApiName && pending.baseHash) {
        const model = new SkillModel(tx, userId);
        const previous = await model.findById(identifier);
        if (!previous || previous.contentHash !== pending.baseHash) throw conflict();
        if (previous.linkedToolIds.length) {
          const tools = await speakerSkillToolIds(tx, userId, row.parentId, row.topicId);
          if (!selectedSkillMetadata([], [previous], tools).length) throw conflict();
        } else if (row.topicId) {
          const selected = await model.queryTopicSkills(row.topicId);
          if (!selected.some((skill) => skill.identifier === identifier)) throw conflict();
        }
        const { contentHash, description, instructions } = buildSkill(args, previous);
        const [updated] = await tx
          .update(userInstalledSkills)
          .set({ contentHash, description, instructions, updatedAt: new Date() })
          .where(
            and(
              eq(userInstalledSkills.userId, userId),
              eq(userInstalledSkills.identifier, identifier),
              eq(userInstalledSkills.contentHash, pending.baseHash),
              eq(userInstalledSkills.linkedToolIds, previous.linkedToolIds),
            ),
          )
          .returning({ identifier: userInstalledSkills.identifier });
        if (!updated) throw conflict();
        appliedUpdate = {
          contentHash,
          descriptionChanged: description !== previous.description,
          instructionsChanged: instructions !== previous.instructions,
        };
      } else throw conflict();
    }
    const result = {
      ...appliedUpdate,
      identifier,
      status: input.approve ? 'approved' : 'rejected',
    };
    await tx
      .update(messages)
      .set({ content: JSON.stringify(result), updatedAt: new Date() })
      .where(owned);
    return { ...result, shouldContinue: await canResumeToolTurn(tx, userId, row) };
  });
