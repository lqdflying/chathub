import type { LobeChatDatabase } from '@lobechat/database';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { sha256 } from 'js-sha256';
import { z } from 'zod';

import { serverFeatureFlags } from '@/config/featureFlags';
import {
  agents,
  chunks,
  fileChunks,
  files,
  messages,
  messagesFiles,
  knowledgePages as pages,
} from '@/database/schemas';
import { parseKnowledgeLink, referencePath } from '@/helpers/knowledgeReference';
import {
  KnowledgeIdentifier,
  LibraryId,
  attachmentMarkdown,
  pageInput,
} from '@/tools/knowledge/model';

import { type Database, getPage, listNotebooks, missing, references, stale } from './pages';
import { messageScope, pageScope, readTopicDraft, scopeFiles, searchKnowledge } from './search';

const text = z.string().min(1);
const offset = z.number().int().nonnegative().default(0);
const target = z.object({ pageId: text, revision: z.number().int().positive() });
const fields = {
  markdown: z.string(),
  notebook: text,
  parentId: z.string().optional(),
  title: text,
};
const drafts = {
  kb_attach: target.extend({ fileId: text }).strict(),
  kb_create: z.object(fields).strict(),
  kb_delete: target.strict(),
  kb_update: target.extend(z.object({ ...fields, append: text }).partial().shape).strict(),
};
type Parent = {
  groupId: string | null;
  messageOrder: bigint;
  sessionId: string | null;
  threadId: string | null;
  topicId: string | null;
};
export async function knowledgeAccess(
  db: Database,
  userId: string,
  parentId: string,
  parent: Parent,
  speakerId: string,
) {
  if (!serverFeatureFlags(userId).enableKnowledgeBase) throw missing();
  const [speaker] = await db
    .select({ plugins: agents.plugins })
    .from(agents)
    .where(and(eq(agents.id, speakerId), eq(agents.userId, userId)));
  if (!speaker?.plugins?.includes(KnowledgeIdentifier)) throw missing();
  const draft = parent.topicId ? undefined : await readTopicDraft(db, userId, parent);
  const scope = draft ?? (await messageScope(db, userId, parentId, speakerId));
  const catalog = await listNotebooks(db, userId);
  const notebooks = catalog.filter((n) => scope.notebooks.includes(n.id));
  const ids = notebooks.map((n) => n.id);
  if (!ids.length) throw missing();
  const fileIds = await scopeFiles(db, userId, ids);
  return { db, fileIds, ids, notebooks, parentId, speakerId, topicId: parent.topicId, userId };
}
type Access = Awaited<ReturnType<typeof knowledgeAccess>>;

export async function readKnowledge(access: Access, api: string, args: unknown) {
  const { db, userId, ids, notebooks, fileIds } = access;
  const start = z.object({ offset }).parse(args ?? {}).offset;
  if (api === 'kb_list') {
    const items = await db
      .select({
        id: pages.id,
        notebook: sql<string>`coalesce(${pages.agentId},'library')`,
        parentId: pages.parentId,
        revision: pages.revision,
        title: pages.title,
      })
      .from(pages)
      .where(pageScope(userId, ids))
      .orderBy(asc(pages.id))
      .limit(51)
      .offset(start);
    const total = notebooks.reduce((sum, book) => sum + book.count, 0);
    const sourceStart = Math.max(0, start - total);
    const sources =
      items.length > 50
        ? []
        : await db
            .select({ id: files.id, name: files.name })
            .from(files)
            .where(and(eq(files.userId, userId), inArray(files.id, fileIds)))
            .orderBy(asc(files.id))
            .limit(51 - items.length)
            .offset(sourceStart);
    return {
      nextOffset: items.length + sources.length > 50 ? start + 50 : undefined,
      notebooks,
      pages: items.slice(0, 50),
      sources: sources.slice(0, Math.max(0, 50 - items.length)),
    };
  }
  if (api === 'kb_search') {
    const { query } = z.object({ query: text.max(8000) }).parse(args);
    const hits = await searchKnowledge(db as LobeChatDatabase, userId, ids, query, start);
    return { hits, nextOffset: hits.length >= 30 ? start + 30 : undefined };
  }
  const { id: raw } = z.object({ id: text }).parse(args);
  const ref = parseKnowledgeLink(raw, process.env.APP_URL);
  const id = ref?.id ?? raw;
  if (ref?.kind === 'notebook' || (!ref && ids.includes(id))) {
    const notebook = notebooks.find((n) => n.id === id);
    if (!notebook) throw missing();
    const rows = await db
      .select({
        id: pages.id,
        parentId: pages.parentId,
        revision: pages.revision,
        title: pages.title,
      })
      .from(pages)
      .where(pageScope(userId, [id]))
      .orderBy(asc(pages.title), asc(pages.id))
      .offset(start)
      .limit(51);
    return {
      nextOffset: rows.length > 50 ? start + 50 : undefined,
      notebook,
      pages: rows.slice(0, 50),
    };
  }
  const limit = 12_000;
  const scopedFile = fileIds.includes(id);
  if (ref?.kind === 'file' && !scopedFile) throw missing();
  if (scopedFile && (!ref || ref.kind === 'file')) {
    const [result] = await db
      .select({
        // Untyped parameters select PostgreSQL's pattern-and-escape overload.
        text: sql<string>`substring(coalesce(string_agg(${chunks.text},chr(10) order by ${chunks.index}), '') from ${start + 1}::integer for ${limit + 1}::integer)`,
      })
      .from(chunks)
      .innerJoin(fileChunks, eq(chunks.id, fileChunks.chunkId))
      .where(
        and(eq(fileChunks.fileId, id), eq(fileChunks.userId, userId), eq(chunks.userId, userId)),
      );
    return {
      id,
      nextOffset: result.text.length > limit ? start + limit : undefined,
      text: result.text.slice(0, limit),
    };
  }
  const page = await getPage(db, userId, id);
  if (page.deleted || !ids.includes(page.agentId ?? LibraryId)) throw missing();
  return {
    id,
    link: referencePath({ id, kind: 'page' }),
    markdown: page.markdown.slice(start, start + limit),
    nextOffset: page.markdown.length > start + limit ? start + limit : undefined,
    notebook: page.agentId ?? LibraryId,
    parentId: page.parentId,
    revision: page.revision,
    title: page.title,
  };
}

export async function prepareKnowledgeChange(access: Access, api: string, args: unknown) {
  const { db, userId, parentId, ids, notebooks, fileIds, topicId, speakerId } = access;
  if (!Object.hasOwn(drafts, api)) throw missing();
  const change = drafts[api as keyof typeof drafts].parse(args);
  const old = 'pageId' in change ? await getPage(db, userId, change.pageId) : undefined;
  if (old && (old.deleted || !ids.includes(old.agentId ?? LibraryId))) throw missing();
  if ('revision' in change && old?.revision !== change.revision) throw stale();
  const patch: Partial<z.infer<typeof drafts.kb_update>> =
    api === 'kb_update'
      ? drafts.kb_update.parse(args)
      : api === 'kb_create'
        ? drafts.kb_create.parse(args)
        : {};
  const notebook = patch.notebook ?? old?.agentId ?? LibraryId;
  if (!ids.includes(notebook)) throw missing();
  const parent =
    patch.parentId !== undefined
      ? patch.parentId || null
      : notebook === (old?.agentId ?? LibraryId)
        ? (old?.parentId ?? null)
        : null;
  if (parent) {
    const container = await getPage(db, userId, parent);
    if (container.deleted || (container.agentId ?? LibraryId) !== notebook) throw missing();
  }
  let markdown = patch.markdown ?? old?.markdown ?? '';
  if (patch.append) {
    if (patch.markdown !== undefined) throw missing();
    markdown += '\n' + patch.append;
  }
  if (api === 'kb_attach') {
    const { fileId } = drafts.kb_attach.parse(args);
    const [file] = await db
      .select()
      .from(files)
      .where(and(eq(files.userId, userId), eq(files.id, fileId)));
    if (!file) throw missing();
    if (!fileIds.includes(file.id)) {
      if (!topicId) throw missing();
      const [linked] = await db
        .select({ id: messages.id })
        .from(messagesFiles)
        .innerJoin(messages, eq(messages.id, messagesFiles.messageId))
        .where(
          and(
            eq(messagesFiles.userId, userId),
            eq(messages.userId, userId),
            eq(messages.topicId, topicId),
            eq(messagesFiles.fileId, file.id),
          ),
        )
        .limit(1);
      if (!linked) throw missing();
      fileIds.push(file.id);
    }
    markdown += '\n\n' + attachmentMarkdown(file);
  }
  if (references(markdown).fileIds.some((id) => !fileIds.includes(id))) throw missing();
  const input = pageInput.parse({
    deleted: api === 'kb_delete',
    id: old?.id,
    markdown,
    notebook,
    parentId: parent,
    revision: old?.revision,
    title: patch.title ?? old?.title,
  });
  const describe = (book: string, title: string, container: string | null, body: string) =>
    [notebooks.find((n) => n.id === book)?.title, container, title].filter(Boolean).join(' / ') +
    '\n\n' +
    body;
  const before = old
    ? describe(old.agentId ?? LibraryId, old.title, old.parentId, old.markdown)
    : '';
  const after = input.deleted ? '' : describe(notebook, input.title, parent, markdown);
  const proposalHash = sha256(JSON.stringify([parentId, speakerId, api, input, before, after]));
  return { input, preview: { after, api, before }, proposalHash };
}
