// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AgentModel } from '@/database/models/agent';
import { MessageModel } from '@/database/models/message';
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

import { buildConversationChatPayload } from './conversationGeneration/payload';
import { invokeConversationTool } from './conversationGeneration/tools';
import { sanitizeServerToolMessageForClient } from './serverToolMessage';

vi.mock('@/server/services/file', () => ({ FileService: class {} }));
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
    await db
      .insert(messages)
      .values({ content: 'Edit role', role: 'user', sessionId, userId: owner });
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

  it('commits a role once per user turn and logs matching protected fingerprints', async () => {
    const newTurn = () =>
      db.insert(messages).values({ content: 'Edit role', role: 'user', sessionId, userId: owner });
    await newTurn();
    const { id } = await parent();
    const instructions = 'Approved private role';
    const update = await propose(id, RoleIdentifier, RoleApi, { instructions });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.stubEnv('CHATHUB_GENERATION_DEBUG', '1');
    vi.stubEnv('KEY_VAULTS_SECRET', 'test-only-role-key');
    try {
      await caller().decide({ ...update, decision: { action: 'approve' } });
      expect(await role()).toBe(instructions);
      const event = log.mock.calls.find(
        ([prefix]) => prefix === '[chathub-generation-debug:role_approval]',
      );
      expect(event).toBeDefined();
      expect(JSON.stringify(event)).not.toContain(instructions);
      const data = JSON.parse(event![1]);
      expect(data.approvedRoleHash).toMatch(/^[\da-f]{16}$/);
      expect(data.savedRoleHash).toBe(data.approvedRoleHash);
      expect(JSON.stringify(event)).not.toContain(update.messageId);
      const agent = await new AgentModel(db, owner).findBySessionId(sessionId);
      const [decision] = await db
        .select({
          content: messages.content,
          id: messages.id,
          parentId: messages.parentId,
          role: messages.role,
        })
        .from(messages)
        .where(eq(messages.id, update.messageId));
      const tool = {
        apiName: RoleApi,
        arguments: JSON.stringify({ instructions }),
        id: 'call',
        identifier: RoleIdentifier,
        type: 'builtin',
      };
      await buildConversationChatPayload({
        config: { model: 'gpt-6.3-astra', provider: 'openai', systemRole: 'Outdated' },
        db,
        messages: [
          { content: 'Edit role', id: 'request', role: 'user' },
          { content: '', id, role: 'assistant', tools: [tool] },
          { ...decision, plugin: tool, tool_call_id: tool.id },
        ] as any,
        runtimeState: {
          enabledAiModels: [
            { abilities: { functionCall: true }, id: 'gpt-6.3-astra', providerId: 'openai' },
          ],
          runtimeConfig: {},
        } as any,
        savedSystemRole: agent?.systemRole,
        sessionId,
        userId: owner,
      });
      const context = log.mock.calls.find(
        ([prefix]) => prefix === '[chathub-generation-debug:role_context]',
      );
      expect(JSON.parse(context![1])).toMatchObject({
        loadedRoleHash: data.savedRoleHash,
        messageHash: data.messageHash,
        roleIncluded: true,
      });
      expect(JSON.stringify(context)).not.toContain(instructions);
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
    }
    const repeat = async () =>
      caller().prepare({
        apiName: RoleApi,
        args: { instructions: 'Another revision' },
        identifier: RoleIdentifier,
        parentId: (await parent()).id,
      });
    expect(await repeat()).toHaveProperty('error');
    await newTurn();
    expect(await repeat()).toMatchObject({ status: 'pending' });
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
      expect(await caller().readRole({ parentId: id })).toBe(
        expectedId === agentId ? await role() : 'Group instructions',
      );
      await caller().decide({ ...draft, decision: { action: 'reject' } });
    }
  });

  it('reads the approved role for the next model call and stores only a receipt', async () => {
    await db
      .insert(messages)
      .values({ content: 'Change role', role: 'user', sessionId, userId: owner });
    const instructions = 'Keep {{date}} literal. Use short replies.';
    const proposing = await parent();
    const proposal = await propose(proposing.id, RoleIdentifier, RoleApi, { instructions });
    await caller().decide({ ...proposal, decision: { action: 'approve' } });
    const assistant = await parent();
    const tool = {
      apiName: 'read_assistant_role',
      arguments: '{}',
      id: 'read-call',
      identifier: 'lobe-assistant-role-read',
      type: 'builtin' as const,
    };
    const input = {
      apiName: tool.apiName,
      args: {},
      identifier: tool.identifier,
      parentId: assistant.id,
    };
    expect(await caller(other).prepare(input)).toHaveProperty('error');
    expect(await caller(other).readRole({ parentId: assistant.id })).toBeUndefined();
    expect(await caller().prepare({ ...input, args: { agentId } })).toHaveProperty('error');
    expect(await caller().readRole({ parentId: assistant.id })).toBe(instructions);
    const result = await invokeConversationTool({
      assistantMessage: assistant as any,
      attempt: 1,
      config: { model: 'gpt-6.3-astra', provider: 'openai' },
      db,
      inputHash: 'hash',
      payload: tool,
      userId: owner,
    });
    expect(result).toMatchObject({ shouldContinue: true, success: true });
    expect(JSON.parse(result.content)).toEqual({ status: 'roleRead' });
    const messageModel = new MessageModel(db, owner);
    await messageModel.update(assistant.id, { tools: [tool] });
    const stored = await messageModel.create({
      content: result.content,
      parentId: assistant.id,
      plugin: tool,
      role: 'tool',
      sessionId,
      tool_call_id: tool.id,
    });
    const rows = await messageModel.query({ sessionId });
    const request = async () =>
      buildConversationChatPayload({
        config: { model: 'gpt-6.3-astra', provider: 'openai', systemRole: 'Injected text' },
        db,
        messages: rows,
        runtimeState: {
          enabledAiModels: [
            { abilities: { functionCall: true }, id: 'gpt-6.3-astra', providerId: 'openai' },
          ],
          runtimeConfig: {},
        } as any,
        sessionId,
        userId: owner,
      });
    const outgoing = await request();
    const read = outgoing.messages.find((item) => item.tool_call_id === tool.id);
    expect(JSON.parse(read!.content as string)).toEqual({ instructions, status: 'roleRead' });
    expect(rows.find((row) => row.id === stored.id)?.content).toBe('{"status":"roleRead"}');
    expect(await role()).toBe(instructions);
    rows.push({ content: 'Next question', id: 'user-2', role: 'user' } as any);
    const history = (await request()).messages.find((item) => item.tool_call_id === tool.id);
    expect(history?.content).toBe('{"status":"roleRead"}');
  });

  it('distinguishes an empty role from an unavailable assistant', async () => {
    const [session] = await db.insert(sessions).values({ userId: owner }).returning();
    const [agent] = await db.insert(agents).values({ userId: owner, systemRole: null }).returning();
    const [assistant] = await db
      .insert(messages)
      .values({ content: '', role: 'assistant', sessionId: session.id, userId: owner })
      .returning();
    const input = {
      apiName: 'read_assistant_role',
      identifier: 'lobe-assistant-role-read',
      parentId: assistant.id,
    };
    expect(await caller().prepare(input)).toHaveProperty('error');
    await db
      .insert(agentsToSessions)
      .values({ agentId: agent.id, sessionId: session.id, userId: owner });
    expect(await caller().prepare(input)).toEqual({ status: 'roleRead' });
    expect(await caller().readRole({ parentId: assistant.id })).toBe('');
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
      if (scenario === 'role') {
        const proposal = (parentId: string) =>
          caller().prepare({
            apiName: RoleApi,
            args: { instructions: 'Follow-up role' },
            identifier: RoleIdentifier,
            parentId,
          });
        const [followUp, peerReply] = await db
          .insert(messages)
          .values(
            [agentId, peer.id].map((member) => ({
              agentId: member,
              content: '',
              groupId,
              role: 'assistant',
              userId: owner,
            })),
          )
          .returning();
        expect(await proposal(followUp.id)).toHaveProperty('error');
        expect(await proposal(peerReply.id)).toMatchObject({ status: 'pending' });
      }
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
