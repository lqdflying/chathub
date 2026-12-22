// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { eq, inArray } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { SkillModel } from '@/database/models/skill';
import { TopicModel } from '@/database/models/topic';
import {
  agents,
  chatGroups,
  chatGroupsAgents,
  messagePlugins,
  messages,
  topics,
  userInstalledPlugins,
  users,
} from '@/database/schemas';
import { skillRouter } from '@/server/routers/lambda/skill';

import { decideSkillProposal, prepareSkillTool } from './skillTools';

const getServerDB = vi.hoisted(() => vi.fn());
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB }));
vi.mock('@/const/auth', async (load) => ({
  ...(await load<typeof import('@/const/auth')>()),
  enableAuth: true,
}));

describe.skipIf(!process.env.DATABASE_TEST_URL)('skill approval transaction', () => {
  it('checks tool links for the requesting member on load and again at approval', async () => {
    const db = await getTestDB();
    getServerDB.mockResolvedValue(db);
    const userId = 'linked-skill-owner';
    const topicId = 'linked-skill-topic';
    const identifier = 'research';
    const model = new SkillModel(db, userId);
    const caller = skillRouter.createCaller({ userId, rawAuthUserId: userId } as never);
    await db.insert(users).values({ id: userId });
    onTestFinished(async () => {
      await db.delete(users).where(eq(users.id, userId));
    });
    await db.insert(topics).values({ id: topicId, userId });
    await model.create({
      contentHash: 'version',
      description: 'Research',
      identifier,
      instructions: 'Private content',
      name: identifier,
      sourceType: 'file',
    });
    await db.insert(userInstalledPlugins).values({
      identifier: 'docs',
      manifest: { identifier: 'docs', type: 'mcp', api: [] } as any,
      type: 'customPlugin',
      userId,
    });
    const [group] = await db.insert(chatGroups).values({ userId }).returning();
    const members = await db
      .insert(agents)
      .values([
        { plugins: ['docs'], userId },
        { plugins: [], userId },
      ])
      .returning();
    await db.insert(chatGroupsAgents).values(
      members.map(({ id }) => ({
        agentId: id,
        chatGroupId: group.id,
        userId,
      })),
    );
    const [speaker, peer] = await db
      .insert(messages)
      .values(
        members.map(({ id }) => ({
          agentId: id,
          content: '',
          groupId: group.id,
          role: 'assistant',
          topicId,
          userId,
        })),
      )
      .returning();
    const link = (linkedToolIds: string[]) =>
      caller.setSkillToolLinks({ identifier, linkedToolIds });
    await expect(link(['lobe-skill-loader'])).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(link(['missing'])).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await link(['docs', 'lobe-topic-history']);
    const load = (parentId: string) =>
      caller.prepareSkillTool({
        apiName: 'load_skill',
        args: { name: identifier },
        parentId,
        selectedIds: [identifier],
        topicId,
      });
    expect(await load(peer.id)).toHaveProperty('error');
    expect(await load(speaker.id)).toEqual({
      contentHash: 'version',
      identifier,
      name: identifier,
      status: 'loaded',
    });
    const args = { description: 'Research articles', name: identifier };
    const apiName = 'update_skill';
    const draft = await caller.prepareSkillTool({
      apiName,
      args,
      parentId: speaker.id,
      selectedIds: [],
      topicId,
    });
    const proposalHash = 'proposalHash' in draft ? draft.proposalHash : undefined;
    if (!proposalHash) throw new Error('Expected a proposal');
    const [row] = await db
      .insert(messages)
      .values({
        content: JSON.stringify(draft),
        groupId: group.id,
        parentId: speaker.id,
        role: 'tool',
        topicId,
        userId,
      })
      .returning();
    await db.insert(messagePlugins).values({
      apiName,
      arguments: JSON.stringify(args),
      id: row.id,
      identifier: 'lobe-skill-loader',
      userId,
    });
    const approve = () =>
      decideSkillProposal(db, userId, {
        approve: true,
        messageId: row.id,
        proposalHash,
      });
    await db.delete(userInstalledPlugins).where(eq(userInstalledPlugins.userId, userId));
    expect(await load(speaker.id)).toHaveProperty('error');
    await expect(approve()).rejects.toMatchObject({ code: 'CONFLICT' });
    await db
      .update(agents)
      .set({ plugins: ['lobe-topic-history'] })
      .where(eq(agents.id, members[0].id));
    await expect(approve()).resolves.toMatchObject({ status: 'approved' });
    expect((await model.findById(identifier))?.linkedToolIds).toEqual([
      'docs',
      'lobe-topic-history',
    ]);
    await link([]);
    expect(await load(speaker.id)).toHaveProperty('error');
  }, 60_000);

  it('persists selections and applies only an approved, current draft for its owner', async () => {
    const db = await getTestDB();
    const userId = 'skill-proposal-owner';
    const topicId = 'skill-proposal-topic';
    const model = new SkillModel(db, userId);
    const topicModel = new TopicModel(db, userId);
    await db.insert(users).values([{ id: userId }, { id: 'skill-proposal-other' }]);
    onTestFinished(async () => {
      await db.delete(users).where(inArray(users.id, [userId, 'skill-proposal-other']));
    });
    await db.insert(topics).values({ id: topicId, metadata: { model: 'model-a' }, userId });
    const [parent] = await db
      .insert(messages)
      .values({ content: '', role: 'assistant', topicId, userId })
      .returning();
    const args = { description: 'Review code', instructions: 'Check the diff', name: 'review' };
    const propose = async (apiName: string, draft: Partial<typeof args>) => {
      const result = await prepareSkillTool(model, {
        apiName,
        args: draft,
        selectedIds: [],
        topicId,
      });
      const proposalHash = 'proposalHash' in result ? result.proposalHash : undefined;
      if (!proposalHash) throw new Error('Expected a skill proposal');
      const [row] = await db
        .insert(messages)
        .values({
          content: JSON.stringify(result),
          parentId: parent.id,
          role: 'tool',
          topicId,
          userId,
        })
        .returning();
      await db.insert(messagePlugins).values({
        apiName,
        arguments: JSON.stringify(draft),
        id: row.id,
        identifier: 'lobe-skill-loader',
        userId,
      });
      return (approve: boolean, owner = userId) =>
        decideSkillProposal(db, owner, {
          approve,
          messageId: row.id,
          proposalHash,
        });
    };

    const reject = await propose('create_skill', args);
    expect(await model.findById('review')).toBeUndefined();
    await expect(reject(false)).resolves.toMatchObject({
      shouldContinue: true,
      status: 'rejected',
    });
    await expect(reject(true)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await model.findById('review')).toBeUndefined();

    const create = await propose('create_skill', args);
    await expect(create(true, 'skill-proposal-other')).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(create(true)).resolves.toMatchObject({ status: 'approved' });
    await expect(create(true)).rejects.toMatchObject({ code: 'CONFLICT' });
    const duplicate = await propose('create_skill', { ...args, instructions: 'Overwrite' });
    await expect(duplicate(true)).rejects.toMatchObject({ code: 'CONFLICT' });
    await duplicate(false);
    expect(await model.queryTopicSkills(topicId)).toEqual([]);
    expect(await model.toggleTopicSkill(topicId, 'review', true)).toEqual(['review']);
    expect((await topicModel.findById(topicId))?.metadata).toMatchObject({ model: 'model-a' });
    await topicModel.update(topicId, { metadata: { historySummaryLastMessageId: 'cursor' } });
    const fresh = new SkillModel(db, userId);
    expect(await fresh.queryTopicSkills(topicId)).toMatchObject([{ identifier: 'review' }]);
    const stale = await propose('update_skill', { ...args, instructions: 'Stale' });
    const edit = await propose('update_skill', { description: 'Review diffs', name: 'review' });
    expect((await fresh.findById('review'))?.description).toBe(args.description);
    const saved = await edit(true);
    expect(saved).toMatchObject({
      descriptionChanged: true,
      instructionsChanged: false,
      shouldContinue: false,
      status: 'approved',
    });
    expect(saved.contentHash).toBe((await fresh.findById('review'))?.contentHash);
    await expect(stale(true)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(stale(false)).resolves.toMatchObject({ shouldContinue: true, status: 'rejected' });
    expect(await fresh.findById('review')).toMatchObject({
      description: 'Review diffs',
      instructions: args.instructions,
      sourceType: 'chat',
    });
    const changeBody = await propose('update_skill', {
      instructions: 'Review the saved body',
      name: 'review',
    });
    const changed = await changeBody(true);
    expect(changed).toMatchObject({
      descriptionChanged: false,
      instructionsChanged: true,
      shouldContinue: true,
      status: 'approved',
    });
    expect(changed.contentHash).not.toBe(saved.contentHash);
    expect(changed.contentHash).toBe((await fresh.findById('review'))?.contentHash);
    const unchecked = await propose('update_skill', { instructions: 'Unchecked', name: 'review' });
    await model.toggleTopicSkill(topicId, 'review', false);
    await expect(unchecked(true)).rejects.toMatchObject({ code: 'CONFLICT' });
    await db.insert(messages).values({ content: 'Newer question', role: 'user', topicId, userId });
    await expect(unchecked(false)).resolves.toMatchObject({
      shouldContinue: false,
      status: 'rejected',
    });
    await model.toggleTopicSkill(topicId, 'review', true);
    await model.delete('review');
    expect((await topicModel.findById(topicId))?.metadata).toMatchObject({
      historySummaryLastMessageId: 'cursor',
      skillIds: [],
    });
  }, 60_000);
});
