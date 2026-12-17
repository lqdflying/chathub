// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  agents,
  agentsToSessions,
  chatGroups,
  chatGroupsAgents,
  messagePlugins,
  messages,
  sessions,
  users,
} from '@/database/schemas';
import { conversationToolsRouter } from '@/server/routers/lambda/conversationTools';
import { prepareSkillContext } from '@/services/skill/context';
import {
  AskUserApi,
  AskUserIdentifier,
  RoleApi,
  RoleIdentifier,
  TodoApi,
  TodoIdentifier,
} from '@/tools/conversation';
import { pending } from '@/tools/conversation/schema';

import { invokeConversationTool } from './conversationGeneration/tools';
import { sanitizeServerToolMessageForClient } from './serverToolMessage';

vi.mock('@/server/services/mcp', () => ({}));
vi.mock('@/server/services/mcp/oauth', () => ({}));
vi.mock('@/server/services/sandbox', () => ({}));
vi.mock('@/server/services/topicHistory', () => ({}));
vi.mock('./conversationGeneration/dalle', () => ({}));
vi.mock('./conversationGeneration/credentials', () => ({}));
vi.mock('@/server/services/search', () => ({ SearchService: class {} }));
vi.mock('@/tools/web-browsing/ExecutionRuntime', () => ({ WebBrowsingExecutionRuntime: class {} }));
const getServerDB = vi.hoisted(() => vi.fn());
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB }));
vi.mock('@/database/server', () => ({ getServerDB }));
vi.mock('@/const/auth', async (load) => ({
  ...(await load<typeof import('@/const/auth')>()),
  enableAuth: true,
}));

describe.skipIf(!process.env.DATABASE_TEST_URL)('chat tools in PostgreSQL', () => {
  const owner = randomUUID();
  const other = randomUUID();
  const caller = (userId = owner) =>
    conversationToolsRouter.createCaller({ userId, rawAuthUserId: userId } as never);
  let db: Awaited<ReturnType<typeof getTestDB>>;
  let sessionId: string;
  let agentId: string;
  const role = async () =>
    (await db.select().from(agents).where(eq(agents.id, agentId)))[0].systemRole;
  const parent = async () => {
    const id = randomUUID();
    const row = { id, userId: owner, sessionId, role: 'assistant', content: '' };
    await db.insert(messages).values(row);
    return row;
  };
  beforeAll(async () => {
    db = await getTestDB();
    getServerDB.mockResolvedValue(db);
    await db.insert(users).values([{ id: owner }, { id: other }]);
    sessionId = (await db.insert(sessions).values({ userId: owner }).returning())[0].id;
    agentId = (
      await db
        .insert(agents)
        .values({ userId: owner, title: 'Reviewer', systemRole: 'Original' })
        .returning()
    )[0].id;
    await db.insert(agentsToSessions).values({ agentId, sessionId, userId: owner });
  });
  afterAll(async () => {
    await db.delete(users).where(inArray(users.id, [owner, other]));
  });
  const propose = async (
    parentId: string,
    identifier: string,
    apiName: string,
    args: object,
    groupId?: string,
  ) => {
    const result = await caller().prepare({ parentId, identifier, apiName, args });
    const { proposalHash } = pending.parse(result);
    const [row] = await db
      .insert(messages)
      .values({
        userId: owner,
        groupId,
        sessionId: groupId ? null : sessionId,
        parentId,
        role: 'tool',
        content: JSON.stringify(result),
      })
      .returning();
    await db.insert(messagePlugins).values({
      userId: owner,
      id: row.id,
      apiName,
      identifier,
      arguments: JSON.stringify(args),
      type: 'builtin',
    });
    return { messageId: row.id, proposalHash };
  };

  it('pauses mixed requests, checks ownership and resumes exactly once with validated answers', async () => {
    const { id } = await parent();
    const update = await propose(id, RoleIdentifier, RoleApi, {
      instructions: 'Write compact replies',
    });
    const ask = await propose(id, AskUserIdentifier, AskUserApi, {
      questions: [{ question: 'Which?', options: ['A', 'B'] }, { question: 'Why?' }],
    });
    expect(await role()).toBe('Original');
    expect(await caller().previewRole(update)).toMatchObject({
      instructions: 'Original',
      proposed: 'Write compact replies',
      title: 'Reviewer',
    });
    await expect(caller(other).previewRole(update)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      caller(other).decide({ ...update, decision: { action: 'approve' } }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      caller().decide({ ...ask, decision: { action: 'approve' } }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      caller().decide({
        ...ask,
        decision: {
          action: 'submit',
          answers: [{ choices: ['A', 'B'] }, { choices: [], text: 'test' }],
        },
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(await caller().decide({ ...update, decision: { action: 'approve' } })).toEqual({
      status: 'approved',
      shouldContinue: false,
    });
    expect(await role()).toBe('Write compact replies');
    const answers = [{ choices: ['A'] }, { choices: [], text: 'More readable' }];
    const submit = () => caller().decide({ ...ask, decision: { action: 'submit', answers } });
    const outcomes = await Promise.allSettled([submit(), submit()]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toEqual([
      { status: 'fulfilled', value: { status: 'answered', answers, shouldContinue: true } },
    ]);
    const [row] = await db.select().from(messages).where(eq(messages.id, ask.messageId));
    const visible = sanitizeServerToolMessageForClient({
      ...row,
      plugin: { identifier: AskUserIdentifier },
    } as any);
    expect(JSON.parse(visible.content)).toEqual({ status: 'answered', answers });
  });

  it('blocks stale role writes, permits rejection and never sends a rejected draft back to the model', async () => {
    const { id } = await parent();
    const args = { instructions: 'Draft secret' };
    const update = await propose(id, RoleIdentifier, RoleApi, args);
    await db.update(agents).set({ systemRole: 'Newer manual edit' }).where(eq(agents.id, agentId));
    await expect(
      caller().decide({ ...update, decision: { action: 'approve' } }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await caller().decide({ ...update, decision: { action: 'reject' } })).toEqual({
      status: 'rejected',
      shouldContinue: true,
    });
    expect(await role()).toBe('Newer manual edit');
    const plugin = {
      identifier: RoleIdentifier,
      apiName: RoleApi,
      arguments: JSON.stringify(args),
      id: 'call',
    };
    const context = await prepareSkillContext(
      [
        { id, role: 'assistant', content: '', tools: [plugin] },
        {
          id: update.messageId,
          parentId: id,
          role: 'tool',
          content: '{"status":"rejected"}',
          plugin,
          tool_call_id: 'call',
        },
      ] as any,
      [],
      async () => [],
    );
    expect(JSON.stringify(context.messages)).not.toContain('Draft secret');
    expect(JSON.stringify(context.messages)).toContain('rejected');
  });

  it('resolves an inbox or group speaker from the parent without accepting a target from the model', async () => {
    const [inbox] = await db.insert(sessions).values({ userId: owner, slug: 'inbox' }).returning();
    const [group] = await db.insert(chatGroups).values({ userId: owner }).returning();
    const [member] = await db
      .insert(agents)
      .values({ userId: owner, systemRole: 'Group instructions' })
      .returning();
    await db.insert(agentsToSessions).values({ agentId, sessionId: inbox.id, userId: owner });
    await db
      .insert(chatGroupsAgents)
      .values({ chatGroupId: group.id, agentId: member.id, userId: owner });
    for (const [source, expectedId] of [
      [{}, agentId],
      [{ groupId: group.id, agentId: member.id }, member.id],
    ] as const) {
      const id = randomUUID();
      await db
        .insert(messages)
        .values({ id, role: 'assistant', content: '', userId: owner, ...source });
      const draft = await propose(
        id,
        RoleIdentifier,
        RoleApi,
        { instructions: 'New instructions' },
        'groupId' in source ? source.groupId : undefined,
      );
      expect((await caller().previewRole(draft)).id).toBe(expectedId);
      await caller().decide({ ...draft, decision: { action: 'reject' } });
    }
  });

  it.each(['question', 'role', 'new user', 'same member'])(
    'checks the latest turn for the requesting group member (%s)',
    async (scenario) => {
      const [group] = await db.insert(chatGroups).values({ userId: owner }).returning();
      const [peer] = await db.insert(agents).values({ userId: owner }).returning();
      const groupId = group.id;
      await db
        .insert(chatGroupsAgents)
        .values(
          [agentId, peer.id].map((id) => ({ agentId: id, chatGroupId: groupId, userId: owner })),
        );
      const id = randomUUID();
      await db.insert(messages).values({
        agentId,
        content: '',
        groupId,
        id,
        role: 'assistant',
        userId: owner,
      });
      const request =
        scenario === 'role'
          ? await propose(id, RoleIdentifier, RoleApi, { instructions: 'Group role' }, groupId)
          : await propose(
              id,
              AskUserIdentifier,
              AskUserApi,
              { questions: [{ question: 'Which file?' }] },
              groupId,
            );
      await db.insert(messages).values({
        agentId: peer.id,
        content: 'Parallel response',
        groupId,
        role: 'assistant',
        userId: owner,
      });
      if (scenario === 'new user' || scenario === 'same member') {
        await db.insert(messages).values({
          agentId: scenario === 'same member' ? agentId : null,
          content: 'New turn',
          groupId,
          role: scenario === 'new user' ? 'user' : 'assistant',
          userId: owner,
        });
      }
      const result = await caller().decide({
        ...request,
        decision: scenario === 'role' ? { action: 'approve' } : { action: 'skip' },
      });
      expect(result.shouldContinue).toBe(scenario === 'question' || scenario === 'role');
    },
  );

  it('records Skip without resuming an obsolete request', async () => {
    const { id } = await parent();
    const ask = await propose(id, AskUserIdentifier, AskUserApi, {
      questions: [{ question: 'Which file?' }],
    });
    await db
      .insert(messages)
      .values({ content: 'Continue', role: 'user', sessionId, userId: owner });
    expect(await caller().decide({ ...ask, decision: { action: 'skip' } })).toEqual({
      status: 'skipped',
      shouldContinue: false,
    });
  });

  it('uses the same validation and pause rules in the worker and browser', async () => {
    const assistant = await parent();
    for (const [identifier, apiName, args, expected] of [
      [TodoIdentifier, TodoApi, { todos: [{ status: 'in_progress', task: 'Read' }] }, true],
      [RoleIdentifier, RoleApi, { instructions: 'Updated' }, false],
      [
        AskUserIdentifier,
        AskUserApi,
        {
          questions: [{ question: 'Pick', options: ['A', 'B'], multiple: true, recommended: 'A' }],
        },
        false,
      ],
    ] as const) {
      const browser = await caller().prepare({ identifier, apiName, args, parentId: assistant.id });
      const worker = await invokeConversationTool({
        assistantMessage: assistant as any,
        attempt: 1,
        config: {} as any,
        db,
        inputHash: 'hash',
        payload: {
          identifier,
          apiName,
          arguments: JSON.stringify(args),
          type: 'builtin',
          id: 'call',
        },
        userId: owner,
      });
      expect(worker).toMatchObject({ success: true, shouldContinue: expected });
      expect(JSON.parse(worker.content)).toEqual(browser);
    }
    expect(
      await caller().prepare({
        parentId: assistant.id,
        identifier: RoleIdentifier,
        apiName: RoleApi,
        args: { instructions: 'no', approve: true },
      }),
    ).toHaveProperty('error');
    expect(
      await caller().prepare({
        parentId: assistant.id,
        identifier: TodoIdentifier,
        apiName: TodoApi,
        args: { todos: [] },
      }),
    ).toHaveProperty('error');
  });
});
