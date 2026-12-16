// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { inArray } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import { SkillModel } from '@/database/models/skill';
import { TopicModel } from '@/database/models/topic';
import { messagePlugins, messages, topics, users } from '@/database/schemas';

import { decideSkillProposal, prepareSkillTool } from './skillTools';

describe.skipIf(!process.env.DATABASE_TEST_URL)('skill approval transaction', () => {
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
    const args = { description: 'Review code', instructions: 'Check the diff', name: 'review' };
    const propose = async (apiName: string, draft: Partial<typeof args>) => {
      const result = await prepareSkillTool(model, {
        apiName,
        args: draft,
        selectedIds: [],
        topicId,
      });
      if (!('proposalHash' in result)) throw new Error(JSON.stringify(result));
      const [row] = await db
        .insert(messages)
        .values({
          content: JSON.stringify(result),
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
          proposalHash: result.proposalHash,
        });
    };

    const reject = await propose('create_skill', args);
    expect(await model.findById('review')).toBeUndefined();
    await expect(reject(false)).resolves.toMatchObject({ status: 'rejected' });
    await expect(reject(true)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await model.findById('review')).toBeUndefined();

    const create = await propose('create_skill', args);
    await expect(create(true, 'skill-proposal-other')).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(create(true)).resolves.toMatchObject({ status: 'approved' });
    await expect(create(true)).rejects.toMatchObject({ code: 'CONFLICT' });
    const duplicate = await propose('create_skill', { ...args, instructions: 'Overwrite' });
    await expect(duplicate(true)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await model.queryTopicSkills(topicId)).toEqual([]);
    expect(await model.toggleTopicSkill(topicId, 'review', true)).toEqual(['review']);
    expect((await topicModel.findById(topicId))?.metadata).toMatchObject({ model: 'model-a' });
    await topicModel.update(topicId, { metadata: { historySummaryLastMessageId: 'cursor' } });
    const fresh = new SkillModel(db, userId);
    expect(await fresh.queryTopicSkills(topicId)).toMatchObject([{ identifier: 'review' }]);
    const stale = await propose('update_skill', { ...args, instructions: 'Stale' });
    const edit = await propose('update_skill', { description: 'Review diffs', name: 'review' });
    expect((await fresh.findById('review'))?.description).toBe(args.description);
    await edit(true);
    await expect(stale(true)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await fresh.findById('review')).toMatchObject({
      description: 'Review diffs',
      instructions: args.instructions,
      sourceType: 'chat',
    });
    const unchecked = await propose('update_skill', { instructions: 'Unchecked', name: 'review' });
    await model.toggleTopicSkill(topicId, 'review', false);
    await expect(unchecked(true)).rejects.toMatchObject({ code: 'CONFLICT' });
    await model.toggleTopicSkill(topicId, 'review', true);
    await model.delete('review');
    expect((await topicModel.findById(topicId))?.metadata).toMatchObject({
      historySummaryLastMessageId: 'cursor',
      skillIds: [],
    });
  }, 60_000);
});
