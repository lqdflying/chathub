import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import { serverFeatureFlags } from '@/config/featureFlags';
import {
  chunks,
  files,
  knowledgePageChunks,
  knowledgePages as pages,
  knowledgeRevisions as revisions,
  topics,
} from '@/database/schemas';
import { authedProcedure, router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { reindexPages } from '@/server/services/knowledge/indexing';
import {
  emptyTrash,
  getPage,
  listNotebooks,
  missing,
  pageDetail,
  writePage,
} from '@/server/services/knowledge/pages';
import {
  loadKnowledgeReferences,
  referenceList,
  renderKnowledgeReferences,
} from '@/server/services/knowledge/references';
import {
  pageScope,
  savedScope,
  scopeFiles,
  searchKnowledge,
} from '@/server/services/knowledge/search';
import { resolveRagEmbeddingConfig } from '@/server/services/rag';
import { knowledgeScope, pageInput } from '@/tools/knowledge/model';

const procedure = authedProcedure.use(serverDatabase).use(({ ctx, next }) => {
  if (!serverFeatureFlags(ctx.userId).enableKnowledgeBase) throw missing();
  return next();
});
const id = z.object({ id: z.string().min(1) });

export const notebookRouter = router({
  catalog: procedure.query(async ({ ctx: { serverDB: db, userId } }) => {
    const notebooks = await listNotebooks(db, userId);
    const rows = await db
      .select({
        agentId: pages.agentId,
        deleted: pages.deleted,
        id: pages.id,
        parentId: pages.parentId,
        revision: pages.revision,
        title: pages.title,
      })
      .from(pages)
      .where(eq(pages.userId, userId))
      .orderBy(desc(pages.updatedAt));
    return { notebooks, pages: rows };
  }),
  chunk: procedure.input(id.extend({ chunk: z.string().uuid() })).query(async ({ ctx, input }) => {
    await getPage(ctx.serverDB, ctx.userId, input.id);
    const [row] = await ctx.serverDB
      .select({ text: chunks.text })
      .from(chunks)
      .innerJoin(knowledgePageChunks, eq(knowledgePageChunks.chunkId, chunks.id))
      .where(
        and(
          eq(knowledgePageChunks.pageId, input.id),
          eq(chunks.id, input.chunk),
          eq(chunks.userId, ctx.userId),
        ),
      );
    return (
      row?.text
        ?.split('\n')
        .find((line) => line.trim() && !line.startsWith('# '))
        ?.slice(0, 90) ?? null
    );
  }),
  emptyTrash: procedure
    .input(z.array(id.extend({ revision: z.number().int().positive() })).min(1))
    .mutation(({ ctx, input }) =>
      ctx.serverDB.transaction((tx) => emptyTrash(tx, ctx.userId, input)),
    ),
  estimateReferences: procedure
    .input(z.object({ notebooks: knowledgeScope.shape.notebooks, refs: referenceList }))
    .query(({ ctx, input }) =>
      renderKnowledgeReferences(ctx.serverDB, ctx.userId, input.notebooks, input.refs),
    ),
  mentions: procedure
    .input(z.object({ notebooks: knowledgeScope.shape.notebooks, query: z.string() }))
    .query(({ ctx, input }) =>
      ctx.serverDB
        .select({ agentId: pages.agentId, id: pages.id, title: pages.title })
        .from(pages)
        .where(
          and(
            pageScope(ctx.userId, input.notebooks),
            sql`strpos(lower(${pages.title}),lower(${input.query}))>0`,
          ),
        )
        .orderBy(desc(pages.updatedAt))
        .limit(30),
    ),
  page: procedure.input(id).query(async ({ input, ctx }) => {
    const detail = await pageDetail(ctx.serverDB, ctx.userId, input.id);
    if (detail.page.indexStatus === 'ready') {
      const { fingerprint } = await resolveRagEmbeddingConfig(ctx.serverDB, ctx.userId);
      if (fingerprint !== detail.page.fingerprint) detail.page.indexStatus = 'stale';
    }
    return detail;
  }),
  references: procedure
    .input(
      z.object({
        messageId: z.string().min(1),
        refs: referenceList,
        speakerId: z.string().optional(),
      }),
    )
    .query(({ ctx, input }) =>
      loadKnowledgeReferences(
        ctx.serverDB,
        ctx.userId,
        input.messageId,
        input.refs,
        input.speakerId,
      ),
    ),
  reindex: procedure
    .input(id)
    .mutation(({ ctx, input }) => reindexPages(ctx.serverDB, ctx.userId, input.id)),
  revision: procedure
    .input(id.extend({ revision: z.number().int() }))
    .query(async ({ input, ctx }) => {
      await getPage(ctx.serverDB, ctx.userId, input.id);
      const [row] = await ctx.serverDB
        .select()
        .from(revisions)
        .where(and(eq(revisions.pageId, input.id), eq(revisions.revision, input.revision)));
      if (!row) throw missing();
      return row;
    }),
  save: procedure
    .input(pageInput)
    .mutation(({ ctx, input }) =>
      ctx.serverDB.transaction((tx) => writePage(tx, ctx.userId, input)),
    ),
  search: procedure
    .input(
      z.object({
        offset: z.number().int().nonnegative().default(0),
        query: z.string().trim().min(1),
      }),
    )
    .query(async ({ ctx, input }) => {
      const notebooks = await listNotebooks(ctx.serverDB, ctx.userId);
      return searchKnowledge(
        ctx.serverDB,
        ctx.userId,
        notebooks.map((n) => n.id),
        input.query,
        input.offset,
      );
    }),
  selection: procedure
    .input(z.object({ topicId: z.string().nullish() }))
    .query(async ({ ctx, input }) => ({
      notebooks: await listNotebooks(ctx.serverDB, ctx.userId),
      scope: await savedScope(ctx.serverDB, ctx.userId, input.topicId),
    })),
  setSelection: procedure
    .input(z.object({ scope: knowledgeScope, topicId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const owned = await listNotebooks(ctx.serverDB, ctx.userId);
      if (input.scope.notebooks.some((id) => !owned.some((n) => n.id === id))) throw missing();
      const [updated] = await ctx.serverDB
        .update(topics)
        .set({
          metadata: sql`jsonb_set(coalesce(${topics.metadata},'{}'::jsonb),'{knowledge}',${JSON.stringify(input.scope)}::jsonb)`,
        })
        .where(and(eq(topics.id, input.topicId), eq(topics.userId, ctx.userId)))
        .returning({ id: topics.id });
      if (!updated) throw missing();
      return input.scope;
    }),
  sources: procedure.query(async ({ ctx }) => {
    const notebooks = await listNotebooks(ctx.serverDB, ctx.userId);
    const ids = await scopeFiles(
      ctx.serverDB,
      ctx.userId,
      notebooks.map((n) => n.id),
    );
    return ctx.serverDB
      .select({ fileType: files.fileType, id: files.id, name: files.name, size: files.size })
      .from(files)
      .where(and(eq(files.userId, ctx.userId), inArray(files.id, ids)))
      .orderBy(desc(files.createdAt));
  }),
});
