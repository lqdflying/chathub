// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  chunks,
  fileChunks,
  files,
  knowledgePageFiles,
  knowledgePages,
  users,
} from '@/database/schemas';

import { fileRouter } from '../file';

const getServerDB = vi.hoisted(() => vi.fn());
const storage = vi.hoisted(() => ({ deleteFile: vi.fn(), deleteFiles: vi.fn() }));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB }));
vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://chat.example.com' } }));
vi.mock('@/const/auth', async (load) => ({
  ...(await load<typeof import('@/const/auth')>()),
  enableAuth: true,
}));
vi.mock('@/server/services/file', () => ({ FileService: vi.fn(() => storage) }));

describe.skipIf(!process.env.DATABASE_TEST_URL)('source deletion in PostgreSQL', () => {
  it('returns every owned page including Trash, rolls back the batch and deletes after unlinking', async () => {
    const db = await getTestDB();
    getServerDB.mockResolvedValue(db);
    const userId = randomUUID();
    const other = randomUUID();
    const caller = fileRouter.createCaller({ userId, rawAuthUserId: userId } as never);
    await db.insert(users).values([{ id: userId }, { id: other }]);
    onTestFinished(async () => {
      await db.delete(knowledgePages).where(inArray(knowledgePages.userId, [userId, other]));
      await db.delete(users).where(inArray(users.id, [userId, other]));
    });
    const [linked, free, privateFile] = await db
      .insert(files)
      .values(
        [userId, userId, other].map((owner, i) => ({
          fileType: 'text/plain',
          name: i + '.txt',
          size: 5,
          url: 'test/' + i,
          userId: owner,
        })),
      )
      .returning();
    const [chunk, privateChunk] = await db
      .insert(chunks)
      .values([
        { userId, text: 'hello' },
        { userId: other, text: 'private' },
      ])
      .returning();
    await db.insert(fileChunks).values([
      { fileId: free.id, chunkId: chunk.id, userId },
      { fileId: privateFile.id, chunkId: privateChunk.id, userId: other },
    ]);
    const pages = await db
      .insert(knowledgePages)
      .values([
        { id: randomUUID(), title: 'Active', userId },
        { id: randomUUID(), deleted: true, title: 'Trashed', userId },
        { id: randomUUID(), title: 'Private', userId: other },
      ])
      .returning();
    await db.insert(knowledgePageFiles).values(
      pages.map((page) => ({
        fileId: page.userId === userId ? linked.id : privateFile.id,
        pageId: page.id,
      })),
    );
    const blockedBy = pages.slice(0, 2).map((page) => ({
      deleted: page.deleted,
      fileId: linked.id,
      fileName: linked.name,
      pageId: page.id,
      title: page.title,
    }));
    expect(await caller.removeFile({ id: linked.id })).toEqual({ blockedBy });
    expect(await caller.removeFiles({ ids: [free.id, linked.id, privateFile.id] })).toEqual({
      blockedBy,
    });
    expect(await db.select().from(files).where(eq(files.userId, userId))).toHaveLength(2);
    expect(await db.select().from(fileChunks).where(eq(fileChunks.fileId, free.id))).toHaveLength(
      1,
    );
    expect(storage.deleteFile).not.toHaveBeenCalled();
    expect(storage.deleteFiles).not.toHaveBeenCalled();
    await db.delete(knowledgePageFiles).where(eq(knowledgePageFiles.fileId, linked.id));
    await caller.removeFiles({ ids: [free.id, linked.id, privateFile.id] });
    expect(await db.select().from(files).where(eq(files.userId, userId))).toHaveLength(0);
    expect(await db.select().from(chunks).where(eq(chunks.id, privateChunk.id))).toHaveLength(1);
    expect(storage.deleteFiles.mock.calls[0][0]).toHaveLength(2);
    expect(storage.deleteFiles).toHaveBeenCalledWith(
      expect.arrayContaining([free.url, linked.url]),
    );
  }, 60_000);
});
