import type { LobeChatDatabase, Transaction } from '@lobechat/database';
import { TRPCError } from '@trpc/server';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { remark } from 'remark';
import remarkGfm from 'remark-gfm';

import {
  agents,
  knowledgePageFiles as attachments,
  chunks,
  files,
  knowledgePageChunks,
  knowledgePageLinks as links,
  knowledgePages as pages,
  knowledgeRevisions as revisions,
} from '@/database/schemas';
import {
  type KnowledgeLink,
  knowledgeLinks,
  parseKnowledgeLink,
} from '@/helpers/knowledgeReference';
import { LibraryId, type PageInput, pageInput } from '@/tools/knowledge/model';

export type Database = LobeChatDatabase | Transaction;
export const missing = () =>
  new TRPCError({ code: 'NOT_FOUND', message: 'Knowledge item unavailable.' });
export const stale = () =>
  new TRPCError({ code: 'CONFLICT', message: 'The page has changed. Reload before saving.' });
const parser = remark().use(remarkGfm);
type MarkdownNode = { children?: MarkdownNode[]; type: string; url?: string; value?: string };

export function references(markdown: string, origin = process.env.APP_URL) {
  const fileIds = new Set<string>();
  const targets = new Set<string>();
  const wikiTitles = new Set<string>();
  const add = (ref?: KnowledgeLink) => {
    if (ref?.kind === 'file') fileIds.add(ref.id);
    if (ref?.kind === 'page') targets.add(ref.id);
  };
  function visit(node: MarkdownNode) {
    if (node.url && ['link', 'image', 'definition'].includes(node.type)) {
      add(parseKnowledgeLink(node.url, origin));
      return;
    }
    if (node.type === 'text' && node.value) {
      for (const { ref } of knowledgeLinks(node.value, origin)) add(ref);
      for (const match of node.value.matchAll(/\[\[([^\n\]]+)]]/g)) wikiTitles.add(match[1]);
    }
    node.children?.forEach(visit);
  }
  visit(parser.parse(markdown));
  return { fileIds: [...fileIds], targets: [...targets], wikiTitles: [...wikiTitles] };
}

export async function listNotebooks(db: Database, userId: string) {
  const rows = await db.execute<{
    count: number;
    id: string;
    inbox: boolean;
    title: string;
  }>(sql`
    SELECT a.id, coalesce(nullif(a.title,''), s.title, a.id) AS title, coalesce(s.slug = 'inbox',false) AS inbox,
      (SELECT count(*)::int FROM knowledge_pages p WHERE p.user_id=${userId} AND p.agent_id=a.id AND NOT p.deleted) AS count
    FROM agents a LEFT JOIN LATERAL (
      SELECT s.slug,s.title FROM agents_to_sessions x JOIN sessions s ON s.id=x.session_id
      WHERE x.agent_id=a.id AND x.user_id=${userId} AND s.user_id=${userId}
      ORDER BY (s.slug='inbox') DESC LIMIT 1
    ) s ON true WHERE a.user_id=${userId} AND a.virtual IS NOT TRUE
    ORDER BY inbox DESC NULLS LAST, title
  `);
  const {
    rows: [library],
  } = await db.execute<{ count: number }>(
    sql`SELECT count(*)::int AS count FROM knowledge_pages WHERE user_id=${userId} AND agent_id IS NULL AND NOT deleted`,
  );
  return [
    ...rows.rows,
    { count: library.count, id: LibraryId, inbox: false, title: 'Library' },
  ];
}

export async function getPage(db: Database, userId: string, id: string) {
  const [page] = await db
    .select()
    .from(pages)
    .where(and(eq(pages.id, id), eq(pages.userId, userId)));
  if (!page) throw missing();
  return page;
}

export const enqueuePageIndex = async (
  db: Database,
  userId: string,
  id: string,
  revision: number,
  repairAttachments = false,
) => {
  const available = await db.execute(sql`SELECT to_regnamespace('graphile_worker') AS queue`);
  if (!available.rows[0]?.queue) {
    await db
      .update(pages)
      .set({ indexStatus: 'failed' })
      .where(and(eq(pages.id, id), eq(pages.userId, userId), eq(pages.revision, revision)));
    return;
  }
  // Graphile replaces an object payload on autosave. Its public jobs view
  // exposes flags, so the next revision can inherit a requested repair.
  const key = 'knowledge:' + id;
  await db.execute(sql`
    WITH request AS (
      SELECT ${repairAttachments}::boolean OR EXISTS (
        SELECT 1 FROM graphile_worker.jobs
        WHERE key = ${key} AND task_identifier = 'index_knowledge_page'
          AND flags ? 'repairAttachments' AND (locked_at IS NOT NULL OR attempts < max_attempts)
      ) AS repair
    )
    SELECT graphile_worker.add_job('index_knowledge_page',
        (${JSON.stringify({ id, revision, userId })}::jsonb || jsonb_build_object('repairAttachments', repair))::json,
        run_at := now()+interval '4 seconds', job_key := ${key}, job_key_mode := 'replace',
        flags := CASE WHEN repair THEN ARRAY['repairAttachments'] END, max_attempts := 3)
    FROM request
  `);
};

// Serialize moves, restores and permanent deletion for the same account.
const lockPages = (tx: Transaction, userId: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'knowledge:' + userId}, 0))`);

export async function emptyTrash(
  tx: Transaction,
  userId: string,
  confirmed: { id: string; revision: number }[],
) {
  await lockPages(tx, userId);
  const eligible = and(
    eq(pages.userId, userId),
    eq(pages.deleted, true),
    sql`
      (${pages.id}, ${pages.revision}) IN (
        SELECT id, revision FROM jsonb_to_recordset(${JSON.stringify(confirmed)}::jsonb)
        AS confirmed(id text, revision integer)
      )
    `,
  );
  // Page deletion cascades to the mapping, but the chunks own the embeddings.
  const indexed = tx
    .select({ id: knowledgePageChunks.chunkId })
    .from(knowledgePageChunks)
    .innerJoin(pages, eq(pages.id, knowledgePageChunks.pageId))
    .where(eligible);
  await tx.delete(chunks).where(and(eq(chunks.userId, userId), inArray(chunks.id, indexed)));
  return tx.delete(pages).where(eligible).returning({ id: pages.id });
}

export async function writePage(tx: Transaction, userId: string, raw: PageInput) {
  const input = pageInput.parse(raw);
  await lockPages(tx, userId);
  const previous = input.id ? await getPage(tx, userId, input.id) : undefined;
  if (previous && previous.revision !== input.revision) throw stale();
  const id = previous?.id ?? randomUUID();
  const agentId = input.notebook === LibraryId ? null : input.notebook;
  if (agentId) {
    const [agent] = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.userId, userId)));
    if (!agent) throw missing();
  }
  if (input.parentId) {
    const parent = await getPage(tx, userId, input.parentId);
    if (parent.deleted || parent.agentId !== agentId) throw missing();
    const cycle = await tx.execute(sql`
      WITH RECURSIVE ancestors AS (
            SELECT id,parent_id FROM knowledge_pages WHERE id=${parent.id} AND user_id=${userId}
            UNION SELECT p.id,p.parent_id FROM knowledge_pages p JOIN ancestors a ON a.parent_id=p.id WHERE p.user_id=${userId}
          ) SELECT 1 FROM ancestors WHERE id=${id}
    `);
    if (cycle.rows.length)
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'A page cannot contain itself.' });
  }
  const { fileIds, targets, wikiTitles } = references(input.markdown);
  if (fileIds.length) {
    const owned = await tx
      .select({ id: files.id })
      .from(files)
      .where(and(eq(files.userId, userId), inArray(files.id, fileIds)));
    if (owned.length !== fileIds.length) throw missing();
  }
  const values = {
    agentId,
    deleted: input.deleted,
    fingerprint: null,
    indexStatus: input.deleted ? 'deleted' : 'pending',
    markdown: input.markdown,
    parentId: input.parentId,
    revision: (previous?.revision ?? 0) + 1,
    title: input.title,
    updatedAt: new Date(),
  };
  const [page] = previous
    ? await tx
        .update(pages)
        .set(values)
        .where(
          and(eq(pages.id, id), eq(pages.userId, userId), eq(pages.revision, previous.revision)),
        )
        .returning()
    : await tx
        .insert(pages)
        .values({ ...values, id, userId })
        .returning();
  if (!page) throw stale();
  // Moving or trashing one page promotes its children in the original notebook.
  if (previous && (previous.agentId !== agentId || input.deleted)) {
    const moved = await tx
      .update(pages)
      .set({
        indexStatus: 'pending',
        parentId: previous.parentId,
        revision: sql`${pages.revision}+1`,
        updatedAt: new Date(),
      })
      .where(and(eq(pages.parentId, id), eq(pages.userId, userId)))
      .returning();
    for (const child of moved) {
      await tx.insert(revisions).values({
        markdown: child.markdown,
        pageId: child.id,
        revision: child.revision,
        title: child.title,
      });
      if (!child.deleted) await enqueuePageIndex(tx, userId, child.id, child.revision);
    }
  }
  await tx
    .insert(revisions)
    .values({ markdown: page.markdown, pageId: id, revision: page.revision, title: page.title });
  await tx.delete(attachments).where(eq(attachments.pageId, id));
  if (fileIds.length)
    await tx.insert(attachments).values(fileIds.map((fileId) => ({ fileId, pageId: id })));
  await tx.delete(links).where(eq(links.pageId, id));
  if (targets.length || wikiTitles.length) {
    const owned = await tx
      .select({ id: pages.id })
      .from(pages)
      .where(
        and(
          eq(pages.userId, userId),
          sql`(${inArray(pages.id, targets)} OR ${inArray(pages.title, wikiTitles)})`,
        ),
      );
    if (owned.length)
      await tx.insert(links).values(owned.map((row) => ({ pageId: id, targetId: row.id })));
  }
  if (!page.deleted) await enqueuePageIndex(tx, userId, id, page.revision);
  return page;
}

export async function pageDetail(db: Database, userId: string, id: string) {
  const page = await getPage(db, userId, id);
  const history = await db
    .select({ revision: revisions.revision, savedAt: revisions.savedAt })
    .from(revisions)
    .where(eq(revisions.pageId, id))
    .orderBy(desc(revisions.revision));
  const backlinks = await db
    .select({ id: pages.id, title: pages.title })
    .from(links)
    .innerJoin(pages, eq(links.pageId, pages.id))
    .where(and(eq(links.targetId, id), eq(pages.userId, userId), eq(pages.deleted, false)));
  const filesList = await db
    .select({ fileType: files.fileType, id: files.id, name: files.name, size: files.size })
    .from(attachments)
    .innerJoin(files, eq(attachments.fileId, files.id))
    .where(and(eq(attachments.pageId, id), eq(files.userId, userId)));
  return { backlinks, files: filesList, history, page };
}
