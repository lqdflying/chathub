// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import { getTestDB } from '@lobechat/database/test-utils';
import { type QueueMessageInput, buildConversationGenerationLane } from '@lobechat/types';
import { asc, eq, inArray } from 'drizzle-orm';
import { makeWorkerUtils } from 'graphile-worker';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConversationGenerationModel } from '@/database/models/conversationGeneration';
import { files, messages, messagesFiles, topics, users } from '@/database/schemas';

import { executeConversationGeneration } from './execute';
import { ConversationQueueService } from './queue';
import { ConversationGenerationService } from './service';

const { chat, buildPayload, unsupported } = vi.hoisted(() => ({
  buildPayload: vi.fn(async (_input: unknown) => ({ payload: { messages: [] } })),
  chat: vi.fn(),
  unsupported: vi.fn(),
}));
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeWithUserPayload: () => ({ chat }),
}));
vi.mock('./credentials', () => ({
  loadConversationRuntimeState: async () => ({}),
  resolveConversationRuntimePayload: async () => ({ runtimeProvider: 'openai' }),
}));
vi.mock('./tools', () => ({
  executeConversationToolStep: async () => ({
    content: 'waiting',
    shouldContinue: false,
    success: true,
  }),
  findUnsupportedConversationTool: unsupported,
  resolveConversationToolHttpMcp: async () => false,
}));
vi.mock('./payload', () => ({ buildConversationChatPayload: buildPayload }));
vi.mock('@/server/services/file', () => ({
  FileService: class {
    async getFullFileUrl(key: string) {
      return key;
    }
  },
}));

describe.skipIf(!process.env.DATABASE_TEST_URL)('queued topic messages in PostgreSQL', () => {
  const userId = randomUUID();
  const otherUserId = randomUUID();
  const config = { model: 'test', provider: 'openai' };
  let db: LobeChatDatabase;
  let queue: ConversationQueueService;
  let model: ConversationGenerationModel;
  let service: ConversationGenerationService;
  let scope: { sessionId: string; topicId: string };
  let operationId: string;
  let lane: string;
  const request = (content: string): QueueMessageInput => ({
    ...scope,
    config,
    content,
    fileIds: [],
    id: randomUUID(),
    operationId,
  });
  const transcript = () =>
    db
      .select({ content: messages.content })
      .from(messages)
      .where(eq(messages.topicId, scope.topicId))
      .orderBy(asc(messages.messageOrder))
      .then((rows) => rows.map((message) => message.content));
  const execute = (id: string) => executeConversationGeneration({ db, operationId: id, userId });

  beforeAll(async () => {
    db = (await getTestDB()) as LobeChatDatabase;
    const worker = await makeWorkerUtils({ connectionString: process.env.DATABASE_TEST_URL });
    await worker.migrate();
    await worker.release();
    await db.insert(users).values([{ id: userId }, { id: otherUserId }]);
    queue = new ConversationQueueService(db, userId);
    model = new ConversationGenerationModel(db, userId);
    service = new ConversationGenerationService(db, userId);
  });
  afterAll(async () => {
    if (db) await db.delete(users).where(inArray(users.id, [userId, otherUserId]));
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    chat.mockImplementation(async () => new Response('event: text\ndata: "answer"\n\n'));
    scope = { sessionId: 'inbox', topicId: randomUUID() };
    lane = buildConversationGenerationLane({ ...scope, userId });
    await db.insert(topics).values({ id: scope.topicId, title: 'Test', userId });
    const [user] = await db
      .insert(messages)
      .values({
        content: 'first',
        role: 'user',
        topicId: scope.topicId,
        userId,
      })
      .returning();
    const operation = await db.transaction((tx) =>
      service.enqueueInTransaction(tx, {
        config,
        kind: 'chat',
        topicId: scope.topicId,
        userMessageId: user.id,
      }),
    );
    operationId = operation.id;
  });

  it('keeps drafts outside the transcript and starts one job per completed answer without a browser', async () => {
    const second = request('second');
    await Promise.all([queue.add(second), queue.add(second)]);
    const third = request('third');
    await queue.add(third);
    expect(await queue.list(scope)).toMatchObject([{ content: 'second' }, { content: 'third' }]);
    expect(await transcript()).toHaveLength(2);
    await execute(operationId);
    expect(buildPayload).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        messages: [expect.objectContaining({ content: 'first' })],
      }),
    );
    const next = await model.findActiveByLane(lane);
    expect(next).toMatchObject({
      idempotencyKey: `chat-queue:${second.id}`,
      laneGeneration: 2,
      sessionId: null,
      status: 'pending',
      workerJobId: expect.any(String),
    });
    expect(await transcript()).toEqual(['first', 'answer', 'second', expect.any(String)]);
    await queue.add(second);
    await execute(operationId);
    expect(await queue.list(scope)).toMatchObject([{ content: 'third' }]);
    await execute(next!.id);
    expect(buildPayload).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        messages: ['first', 'answer', 'second'].map((content) =>
          expect.objectContaining({ content }),
        ),
      }),
    );
    const last = await model.findActiveByLane(lane);
    await execute(last!.id);
    expect(await transcript()).toEqual(['first', 'answer', 'second', 'answer', 'third', 'answer']);
    expect(await queue.list(scope)).toEqual([]);
    const events = (await model.listEventsAfter(0, 100)).filter((event) => event.type === 'queue');
    expect(
      events.filter((event) => event.payload.started).map((event) => event.operationId),
    ).toEqual([next!.id, last!.id]);
    expect(JSON.stringify(events)).not.toContain('second');
  });

  it('waits for an answer after a tool asks the user to decide', async () => {
    const draft = request('later');
    await queue.add(draft);
    const call = {
      function: { arguments: '{}', name: 'lobe-ask-user____ask_user____builtin' },
      id: randomUUID(),
      index: 0,
      type: 'function',
    };
    chat.mockResolvedValueOnce(
      new Response('event: tool_calls\ndata: ' + JSON.stringify([call]) + '\n\n'),
    );
    await execute(operationId);
    expect((await model.findById(operationId))?.status).toBe('succeeded');
    expect(await model.findActiveByLane(lane)).toBeUndefined();
    expect(await queue.list(scope)).toMatchObject([{ content: 'later' }]);
    const parent = await model.findById(operationId);
    const continuation = await db.transaction((tx) =>
      service.enqueueInTransaction(tx, {
        config,
        kind: 'continue',
        topicId: scope.topicId,
        userMessageId: parent?.userMessageId ?? undefined,
      }),
    );
    await execute(continuation.id);
    expect((await model.findActiveByLane(lane))?.idempotencyKey).toBe(`chat-queue:${draft.id}`);
  });

  it('handles a queued follow-up during streaming without changing the running transcript', async () => {
    let resolve!: (response: Response) => void;
    chat.mockImplementationOnce(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    const running = execute(operationId);
    await vi.waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    const draft = request('during streaming');
    await queue.add(draft);
    expect((await model.findActiveByLane(lane))?.id).toBe(operationId);
    expect(await transcript()).not.toContain(draft.content);
    resolve(new Response('event: text\ndata: "done"\n\n'));
    await running;
    expect(await transcript()).toEqual(['first', 'done', draft.content, expect.any(String)]);
    expect((await model.findActiveByLane(lane))?.idempotencyKey).toBe(`chat-queue:${draft.id}`);
  });

  it('keeps drafts paused after a provider error even when the answer contains partial text', async () => {
    const draft = request('wait for the full answer');
    await queue.add(draft);
    chat.mockResolvedValueOnce(
      new Response('event: text\ndata: "partial"\n\nevent: error\ndata: {"message":"failed"}\n\n'),
    );
    await execute(operationId);
    expect((await model.findById(operationId))?.status).toBe('failed');
    expect(await model.findActiveByLane(lane)).toBeUndefined();
    expect(await queue.list(scope)).toMatchObject([{ id: draft.id }]);
  });

  it('holds an edit across completion, keeps files and skills, and removes a later draft', async () => {
    const [file] = await db
      .insert(files)
      .values({
        fileType: 'text/plain',
        name: 'input.txt',
        size: 42,
        url: 'file',
        userId,
      })
      .returning();
    const draft = request('before');
    await queue.add({
      ...draft,
      config: { ...config, activatedSkillIds: ['writer'], ragQuery: 'before' },
      fileIds: [file.id],
    });
    const removed = request('deleted');
    await queue.add(removed);
    await queue.change({ ...scope, change: { type: 'edit' }, id: draft.id, revision: 0 });
    await execute(operationId);
    expect(await transcript()).toEqual(['first', 'answer']);
    await queue.change({ ...scope, change: { type: 'delete' }, id: removed.id, revision: 0 });
    await expect(
      queue.change({ ...scope, change: { type: 'delete' }, id: draft.id, revision: 0 }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await queue.change({
      ...scope,
      change: { content: 'after', type: 'save' },
      id: draft.id,
      revision: 1,
    });
    const next = await model.findActiveByLane(lane);
    expect(next?.config).toMatchObject({ activatedSkillIds: ['writer'], ragQuery: 'after' });
    expect(
      await db
        .select()
        .from(messagesFiles)
        .where(eq(messagesFiles.messageId, next!.userMessageId!)),
    ).toMatchObject([{ fileId: file.id }]);
    expect(await transcript()).toEqual(['first', 'answer', 'after', expect.any(String)]);
    expect(await queue.list(scope)).toEqual([]);
  });

  it('atomically interrupts only the observed reply and keeps the rest in order', async () => {
    const waiting = request('wait');
    const urgent = request('urgent');
    await queue.add(waiting);
    await queue.add(urgent);
    const sendNow = (id: string) =>
      queue.change({
        ...scope,
        change: { operationId, type: 'sendNow' },
        id,
        revision: 0,
      });
    const attempts = await Promise.allSettled([sendNow(urgent.id), sendNow(urgent.id)]);
    expect(attempts.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect((await model.findById(operationId))?.status).toBe('cancelling');
    expect(await queue.list(scope)).toMatchObject([{ content: 'wait' }]);
    await expect(sendNow(waiting.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    await execute(operationId);
    expect((await model.findById(operationId))?.status).toBe('cancelled');
    const next = await model.findActiveByLane(lane);
    expect(next?.idempotencyKey).toBe(`chat-queue:${urgent.id}`);
    await execute(next!.id);
    expect(await transcript()).toEqual([
      'first',
      '',
      'urgent',
      'answer',
      'wait',
      expect.any(String),
    ]);
  });

  it('handles an add arriving just after completion, and holds on explicit stop', async () => {
    await execute(operationId);
    await queue.add(request('late'));
    const next = await model.findActiveByLane(lane);
    expect(next?.laneGeneration).toBe(2);
    const draft = request('held');
    await queue.add({ ...draft, operationId: next!.id });
    await service.cancel(next!.id);
    expect(await queue.list(scope)).toMatchObject([{ content: 'held' }]);
    expect(await model.findActiveByLane(lane)).toBeUndefined();
    await queue.change({
      ...scope,
      change: { type: 'sendNow', operationId: null },
      id: draft.id,
      revision: 0,
    });
    expect((await model.findActiveByLane(lane))?.laneGeneration).toBe(3);
  });

  it('blocks foreign access, cross-thread sends and deleted history', async () => {
    const draft = request('private');
    const other = new ConversationQueueService(db, otherUserId);
    await queue.add(draft);
    expect(await other.list(scope)).toEqual([]);
    expect(await queue.list({ ...scope, threadId: 'another' })).toEqual([]);
    await expect(other.add({ ...draft, id: randomUUID() })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    await expect(
      queue.add({ ...draft, id: randomUUID(), threadId: 'another' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      other.change({ ...scope, change: { type: 'delete' }, id: draft.id, revision: 0 }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await db.delete(topics).where(eq(topics.id, scope.topicId));
    expect(await queue.list(scope)).toEqual([]);
    await expect(queue.add(draft)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('rejects an unsupported tool and preserves a finished answer when a file disappears', async () => {
    unsupported.mockResolvedValueOnce({ identifier: 'kagi' });
    await expect(queue.add(request('browser'))).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    const [file] = await db
      .insert(files)
      .values({
        fileType: 'text/plain',
        name: 'missing.txt',
        size: 42,
        url: 'file',
        userId,
      })
      .returning();
    const draft = { ...request(''), fileIds: [file.id] };
    await queue.add(draft);
    const later = request('other draft');
    await queue.add(later);
    await db.delete(files).where(eq(files.id, file.id));
    await execute(operationId);
    expect((await model.findById(operationId))?.status).toBe('succeeded');
    expect(await transcript()).toEqual(['first', 'answer']);
    await queue.change({ ...scope, change: { type: 'delete' }, id: later.id, revision: 0 });
    expect(await queue.list(scope)).toMatchObject([{ id: draft.id }]);
    await queue.change({ ...scope, change: { type: 'delete' }, id: draft.id, revision: 0 });
    expect(await queue.list(scope)).toEqual([]);
  });
});
