/** @vitest-environment node */
import { getTestDB } from '@lobechat/database/test-utils';
import { eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  files,
  messagePlugins,
  messages,
  messagesFiles,
  threads,
  topics,
  users,
} from '@/database/schemas';
import { topicRouter } from '@/server/routers/lambda/topic';

import { runTopicHistoryTool } from './index';

const readBytes = vi.hoisted(() => vi.fn());
const getServerDB = vi.hoisted(() => vi.fn());
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB }));
vi.mock('@/database/server', () => ({ getServerDB }));
vi.mock('@/const/auth', async (load) => ({
  ...(await load<typeof import('@/const/auth')>()),
  enableAuth: true,
}));
vi.mock('@/server/services/file', () => ({
  FileService: class {
    getFileByteArray = readBytes;
  },
}));

describe.skipIf(!process.env.DATABASE_TEST_URL)('Topic History in PostgreSQL', () => {
  const key = randomUUID();
  const userId = 'owner-' + key;
  const other = 'other-' + key;
  const topicId = 'tpc_' + key.replaceAll('-', '').slice(0, 12);
  const foreignId = 'foreign-' + key;
  const threadId = 'thread-' + key;
  const uploadId = 'upload-' + key;
  const outputId = 'output-' + key;
  const unrelatedId = 'unrelated-' + key;
  const foreignFile = 'foreign-file-' + key;
  const large = 'x'.repeat(11999) + '🌏' + 'end of document';
  let db: Awaited<ReturnType<typeof getTestDB>>;
  const call = (apiName: string, args: object) =>
    runTopicHistoryTool(db, userId, { apiName, args });

  beforeAll(async () => {
    db = await getTestDB();
    getServerDB.mockResolvedValue(db);
    await db.insert(users).values([{ id: userId }, { id: other }]);
    await db.insert(topics).values([
      { historySummary: 'An earlier decision', id: topicId, title: 'Migration', userId },
      { id: foreignId, title: 'Migration private', userId: other },
    ]);
    const [first] = await db
      .insert(messages)
      .values({ content: 'Original question', role: 'user', topicId, userId })
      .returning();
    await db.insert(threads).values({
      id: threadId,
      sourceMessageId: first.id,
      title: 'Thread',
      topicId,
      type: 'continuation',
      userId,
    });
    await db.insert(messages).values(
      Array.from({ length: 1000 }, (_, i) => ({
        content: String(i),
        role: 'assistant',
        topicId,
        userId,
      })),
    );
    await db.insert(messages).values([
      { content: 'Verify IAM_100% exactly', role: 'user', threadId, topicId, userId },
      { content: 'Verify IAMX100Y instead', role: 'user', topicId, userId },
      { content: large, id: 'long-' + key, role: 'assistant', topicId, userId },
      { content: 'Hidden', role: 'user', topicId: foreignId, userId: other },
    ]);
    await db.insert(files).values(
      [uploadId, outputId, unrelatedId, foreignFile].map((id) => ({
        fileType: 'text/plain',
        id,
        name: 'reference.txt',
        size: 20000,
        url: 'files/' + id,
        userId: id === foreignFile ? other : userId,
      })),
    );
    await db.insert(messagesFiles).values({ fileId: uploadId, messageId: first.id, userId });
    const [tool] = await db
      .insert(messages)
      .values({
        content: JSON.stringify({
          files: [{ fileId: outputId }, { fileId: foreignFile }],
          stdout: 'hidden sandbox output',
        }),
        role: 'tool',
        topicId,
        userId,
      })
      .returning();
    await db
      .insert(messagePlugins)
      .values({ id: tool.id, identifier: 'lobe-sandbox--data', apiName: 'exportFile', userId });
  }, 20_000);

  afterAll(async () => {
    if (db) await db.delete(users).where(inArray(users.id, [userId, other]));
  });

  it('finds owned topics by title or text and reads the saved summary', async () => {
    const hit = { topics: [expect.objectContaining({ topicId })] };
    expect(await call('searchTopics', { query: 'Migration' })).toEqual(hit);
    expect(await call('searchTopics', { assistantId: 'inbox', query: 'IAM_100%' })).toEqual(hit);
    expect(await call('searchTopics', { query: 'Migration', to: '2000-01-01' })).toEqual({
      topics: [],
    });
    expect(await call('getTopicSummary', { topicId })).toMatchObject({
      summary: 'An earlier decision',
    });
    expect(await call('getTopicSummary', { topicId: foreignId })).toEqual({
      error: 'Topic not found.',
    });
    expect(
      await runTopicHistoryTool(db, userId, {
        apiName: 'readTopic',
        args: { topicId },
        currentTopicId: topicId,
      }),
    ).toHaveProperty('error');
  });

  it('reads a topic ID through the browser route and keeps automatic references independent', async () => {
    const caller = topicRouter.createCaller({ rawAuthUserId: userId, userId } as never);
    const request = { accountScope: 'user:' + userId, apiName: 'readTopic', args: { topicId } };
    await expect(caller.runHistoryTool(request)).resolves.toMatchObject({
      messages: expect.arrayContaining([expect.objectContaining({ content: 'Original question' })]),
      topicId,
    });
    await expect(
      caller.runHistoryTool({ ...request, accountScope: 'user:' + other }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller.runHistoryTool({ ...request, args: { topicId: foreignId } }),
    ).resolves.toEqual({ error: 'Topic not found.' });
    await expect(caller.resolveTopicReferences({ ids: [topicId] })).resolves.toContain(
      'An earlier decision',
    );
  });

  it('searches literal text inside threads, and reads beyond row 1,000 without losing characters', async () => {
    const hits = await call('searchTopicMessages', { query: 'iam_100%', topicId });
    expect(hits.messages).toEqual([
      expect.objectContaining({ threadId, excerpt: 'Verify IAM_100% exactly' }),
    ]);
    const rows = [];
    let cursor: string | undefined;
    do {
      const page = await call('readTopic', { cursor, topicId });
      rows.push(...(page.messages as { id: string; content: string }[]));
      cursor = page.nextCursor as string | undefined;
    } while (cursor && rows.length < 1100);
    expect(cursor).toBeUndefined();
    expect(new Set(rows.map((row) => row.id)).size).toBe(1005);
    expect(
      rows
        .filter((row) => row.id === 'long-' + key)
        .map((row) => row.content)
        .join(''),
    ).toBe(large);
    expect(JSON.stringify(rows)).not.toContain('hidden sandbox output');
    expect(await call('readTopic', { messageId: 'long-' + key, topicId })).toHaveProperty(
      'nextCursor',
    );
  });

  it('checks topic membership and file ownership before reading uploads or generated files', async () => {
    readBytes.mockClear();
    expect(await call('listTopicFiles', { topicId })).toMatchObject({
      files: [
        { fileId: uploadId, source: 'upload' },
        { fileId: outputId, source: 'sandbox' },
      ],
    });
    for (const fileId of [unrelatedId, foreignFile]) {
      expect(await call('readTopicFile', { fileId, topicId })).toHaveProperty('error');
    }
    expect(readBytes).not.toHaveBeenCalled();
    readBytes.mockResolvedValue(Buffer.from(large));
    const args = { fileId: outputId, topicId };
    const page = await call('readTopicFile', args);
    expect(page.nextCursor).toBe('11999');
    const rest = await call('readTopicFile', { ...args, cursor: page.nextCursor });
    expect(String(page.content) + rest.content).toBe(large);
    expect(readBytes).toHaveBeenCalledWith('files/' + outputId);
    readBytes.mockResolvedValueOnce(Buffer.from('original attachment'));
    expect(await call('readTopicFile', { fileId: uploadId, topicId })).toMatchObject({
      content: 'original attachment',
    });
    readBytes.mockRejectedValueOnce(new Error('private endpoint'));
    expect(await call('readTopicFile', args)).toEqual({
      error: 'File contents unavailable.',
      title: 'Migration',
      topicId,
    });
  });

  it('reads a Word attachment as document text or paged original bytes', async () => {
    const bytes = await readFile('packages/file-loaders/src/loaders/docx/fixtures/test.docx');
    const args = { fileId: uploadId, topicId };
    await db.update(files).set({ name: 'source.docx' }).where(eq(files.id, uploadId));
    try {
      readBytes.mockResolvedValue(bytes);
      expect(await call('readTopicFile', args)).toMatchObject({
        content: expect.stringContaining('简单报告'),
        encoding: 'extracted_text',
      });
      const raw = { ...args, encoding: 'base64' };
      const first = await call('readTopicFile', raw);
      expect(first.nextCursor).toBeDefined();
      const last = await call('readTopicFile', { ...raw, cursor: first.nextCursor });
      expect(String(first.content) + last.content).toBe(bytes.toString('base64'));
    } finally {
      await db.update(files).set({ name: 'reference.txt' }).where(eq(files.id, uploadId));
    }
  });
});
