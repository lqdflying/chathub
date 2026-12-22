import type { LobeChatDatabase } from '@lobechat/database';
import { AsyncTaskStatus, AsyncTaskType } from '@lobechat/types';
import { isChunkableFile } from '@lobechat/utils';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { getServerDB } from '@/database/core/db-adaptor';
import { AsyncTaskModel } from '@/database/models/asyncTask';
import { ChunkModel } from '@/database/models/chunk';
import { EmbeddingModel } from '@/database/models/embedding';
import {
  chunks,
  embeddings,
  files,
  knowledgePageFiles,
  knowledgePages as pages,
  knowledgePageChunks as relations,
} from '@/database/schemas';
import { MarkdownLoader } from '@/libs/langchain/loaders/markdown';
import { RagEmbeddingService, resolveRagEmbeddingConfig } from '@/server/services/rag';

import { enqueuePageIndex } from './pages';

const job = z.object({
  id: z.string(),
  repairAttachments: z.boolean().optional(),
  revision: z.number().int(),
  userId: z.string(),
});

const running = (status?: string | null) =>
  status === AsyncTaskStatus.Pending || status === AsyncTaskStatus.Processing;

async function indexAttachments(
  db: LobeChatDatabase,
  { id, repairAttachments, revision, userId }: z.infer<typeof job>,
  fingerprint?: string,
) {
  const rows = await db
    .select({
      chunkTaskId: files.chunkTaskId,
      embeddingTaskId: files.embeddingTaskId,
      fileType: files.fileType,
      id: files.id,
      name: files.name,
    })
    .from(knowledgePageFiles)
    .innerJoin(pages, eq(pages.id, knowledgePageFiles.pageId))
    .innerJoin(files, eq(files.id, knowledgePageFiles.fileId))
    .where(
      and(
        eq(pages.id, id),
        eq(pages.userId, userId),
        eq(pages.revision, revision),
        eq(pages.deleted, false),
        eq(files.userId, userId),
        repairAttachments ? undefined : isNull(files.chunkTaskId),
      ),
    );
  const supported = rows.filter((file) => isChunkableFile(file.name, file.fileType));
  if (!supported.length) return;

  const ids = supported.map((file) => file.id);
  const tasks = new AsyncTaskModel(db, userId);
  const [parses, embeddings, counts, vectors] = await Promise.all([
    tasks.findByIds(
      supported.flatMap((f) => f.chunkTaskId ?? []),
      AsyncTaskType.Chunking,
    ),
    tasks.findByIds(
      supported.flatMap((f) => f.embeddingTaskId ?? []),
      AsyncTaskType.Embedding,
    ),
    new ChunkModel(db, userId).countByFileIds(ids),
    repairAttachments && fingerprint
      ? new EmbeddingModel(db, userId).countByFileIds(ids, fingerprint)
      : [],
  ]);
  const status = new Map([...parses, ...embeddings].map((t) => [t.id, t.status]));
  const chunkCounts = new Map(counts.map((row) => [row.id, row.count]));
  const embeddedCounts = new Map(vectors.map((row) => [row.id, row.count]));
  const { ChunkService } = await import('@/server/services/chunk');
  const service = new ChunkService(db, userId);

  for (const file of supported) {
    const parse = file.chunkTaskId && status.get(file.chunkTaskId);
    const embedding = file.embeddingTaskId && status.get(file.embeddingTaskId);
    if (running(parse) || running(embedding)) continue;
    const count = chunkCounts.get(file.id);
    if (!count || parse === AsyncTaskStatus.Error) {
      await service.asyncParseFileToChunks(
        file.id,
        {},
        {
          embedAfterParse: repairAttachments,
          skipExist: !file.chunkTaskId,
        },
      );
    } else if (
      repairAttachments &&
      fingerprint &&
      (embedding !== AsyncTaskStatus.Success || embeddedCounts.get(file.id) !== count)
    ) {
      await service.asyncEmbeddingFileChunks(file.id, {});
    }
  }
}

export async function indexPage(db: LobeChatDatabase, input: z.infer<typeof job>) {
  const { id, revision, userId } = input;
  const current = and(
    eq(pages.userId, userId),
    eq(pages.id, id),
    eq(pages.revision, revision),
    eq(pages.deleted, false),
  );
  const [page] = await db.select().from(pages).where(current);
  if (!page) return;
  try {
    const { config, fingerprint } = await resolveRagEmbeddingConfig(db, userId);
    await indexAttachments(db, input, config ? fingerprint : undefined);
    if (!config || !fingerprint) {
      await db.update(pages).set({ indexStatus: 'unconfigured' }).where(current);
      return;
    }
    const sections = await MarkdownLoader('# ' + page.title + '\n\n' + page.markdown);
    const texts = sections.map((s) => s.pageContent.trim()).filter(Boolean);
    const service = new RagEmbeddingService(config);
    const vectors: number[][] = [];
    for (let start = 0; start < texts.length; start += 50)
      vectors.push(...(await service.embed(texts.slice(start, start + 50))));
    if (!texts.length || texts.length !== vectors.length)
      throw new Error('Incomplete page embeddings');
    await db.transaction(async (tx) => {
      const [locked] = await tx.select({ id: pages.id }).from(pages).where(current).for('update');
      if (!locked) return;
      const old = tx
        .select({ id: relations.chunkId })
        .from(relations)
        .where(eq(relations.pageId, id));
      await tx.delete(chunks).where(and(eq(chunks.userId, userId), inArray(chunks.id, old)));
      for (let start = 0; start < texts.length; start += 50) {
        const rows = await tx
          .insert(chunks)
          .values(
            texts
              .slice(start, start + 50)
              .map((text, i) => ({ index: start + i, text, type: 'Markdown', userId })),
          )
          .returning({ id: chunks.id, index: chunks.index });
        await tx
          .insert(relations)
          .values(rows.map((row) => ({ chunkId: row.id, pageId: id, revision })));
        await tx.insert(embeddings).values(
          rows.map((row) => ({
            chunkId: row.id,
            embeddings: vectors[row.index!],
            model: fingerprint,
            userId,
          })),
        );
      }
      await tx.update(pages).set({ fingerprint, indexStatus: 'ready' }).where(current);
    });
  } catch {
    await db.update(pages).set({ indexStatus: 'failed' }).where(current);
    throw new Error('Knowledge page indexing failed');
  }
}

export async function reindexPages(db: LobeChatDatabase, userId: string, id?: string) {
  // Keep the page locked until the job is queued so a concurrent save
  // cannot enqueue a newer revision before this one.
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(pages)
      .set({ indexStatus: 'pending' })
      .where(
        and(eq(pages.userId, userId), eq(pages.deleted, false), id ? eq(pages.id, id) : undefined),
      )
      .returning({ id: pages.id, revision: pages.revision });
    // Provider-wide reindex already dispatches each shared file once.
    for (const row of rows) await enqueuePageIndex(tx, userId, row.id, row.revision, !!id);
    return rows.length;
  });
}

export async function runPageIndex(payload: unknown) {
  await indexPage(await getServerDB(), job.parse(payload));
}
