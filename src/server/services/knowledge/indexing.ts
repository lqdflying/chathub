import type { LobeChatDatabase } from '@lobechat/database';
import { isChunkableFile } from '@lobechat/utils';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { getServerDB } from '@/database/core/db-adaptor';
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

const job = z.object({ id: z.string(), revision: z.number().int(), userId: z.string() });

export async function indexPage(
  db: LobeChatDatabase,
  { id, revision, userId }: z.infer<typeof job>,
) {
  const current = and(
    eq(pages.userId, userId),
    eq(pages.id, id),
    eq(pages.revision, revision),
    eq(pages.deleted, false),
  );
  const [page] = await db.select().from(pages).where(current);
  if (!page) return;
  try {
    const unparsed = await db
      .select({ fileType: files.fileType, id: files.id, name: files.name })
      .from(knowledgePageFiles)
      .innerJoin(files, eq(files.id, knowledgePageFiles.fileId))
      .where(
        and(eq(knowledgePageFiles.pageId, id), eq(files.userId, userId), isNull(files.chunkTaskId)),
      );
    for (const file of unparsed) {
      if (!isChunkableFile(file.name, file.fileType)) continue;
      const { ChunkService } = await import('@/server/services/chunk');
      await new ChunkService(db, userId).asyncParseFileToChunks(file.id, {}, true);
    }
    const { config, fingerprint } = await resolveRagEmbeddingConfig(db, userId);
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
  const rows = await db
    .update(pages)
    .set({ indexStatus: 'pending' })
    .where(
      and(eq(pages.userId, userId), eq(pages.deleted, false), id ? eq(pages.id, id) : undefined),
    )
    .returning({ id: pages.id, revision: pages.revision });
  for (const row of rows) await enqueuePageIndex(db, userId, row.id, row.revision);
  return rows.length;
}

export async function runPageIndex(payload: unknown) {
  await indexPage(await getServerDB(), job.parse(payload));
}
