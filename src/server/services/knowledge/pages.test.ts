// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import { getTestDB } from '@lobechat/database/test-utils';
import { FileSource } from '@lobechat/types';
import { eq, inArray, sql } from 'drizzle-orm';
import { makeWorkerUtils } from 'graphile-worker';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import { EmbeddingModel } from '@/database/models/embedding';
import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import {
  agents,
  agentsFiles,
  agentsKnowledgeBases,
  agentsToSessions,
  asyncTasks,
  chatGroups,
  chatGroupsAgents,
  chunks,
  embeddings,
  fileChunks,
  files,
  globalFiles,
  knowledgeBaseFiles,
  knowledgeBases,
  knowledgePageChunks,
  knowledgePages,
  knowledgeRevisions,
  messagePlugins,
  messages,
  messagesFiles,
  sessions,
  topics,
  users,
} from '@/database/schemas';
import { KnowledgeIdentifier, attachmentMarkdown } from '@/tools/knowledge/model';

import {
  decideConversationTool,
  prepareConversationTool,
  previewKnowledge,
} from '../conversationTools';
import { indexPage, reindexPages } from './indexing';
import { emptyTrash, getPage, pageDetail, references, writePage } from './pages';
import { loadKnowledgeReferences } from './references';
import { messageScope, notebookFileScope, retrieveKnowledge, scopeFiles, searchKnowledge } from './search';

const tasks = vi.hoisted(() => ({ embed: vi.fn(), parse: vi.fn() }));
vi.mock('@/server/services/chunk', () => ({
  ChunkService: class {
    asyncEmbeddingFileChunks = tasks.embed;
    asyncParseFileToChunks = tasks.parse;
  },
}));

const vector = () => [1, ...Array.from({ length: 1023 }, () => 0)];
vi.mock('@/server/services/rag', () => ({
  resolveRagEmbeddingConfig: async () => ({ config: {}, fingerprint: 'kb-test' }),
  RagEmbeddingService: class {
    async embed(input: string | string[]) {
      return (Array.isArray(input) ? input : [input]).map(vector);
    }
  },
}));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn() }));

it('extracts file IDs and links without treating code as an attachment', () => {
  expect(
    references(
      '[note](/knowledge/pages/abc) [[Title]] ![a](/webapi/knowledge/f1) `[ignore](/webapi/knowledge/f2)`',
    ),
  ).toEqual({ targets: ['abc'], fileIds: ['f1'], wikiTitles: ['Title'] });
});

it('records portable IDs, absolute local paths and bare links while ignoring code and other hosts', () => {
  const id = '01234567-89ab-cdef-0123-456789abcdef';
  const origin = 'https://chat.example.org';
  expect(
    references(
      [
        'kb:' + id,
        '[other](' + origin + '/knowledge/pages/second?chunk=ab)',
        '/knowledge/pages/third',
        '![pic](' + origin + '/webapi/knowledge/png#preview)',
        '[external](https://example.org/webapi/knowledge/other)',
        '`/knowledge/pages/ignore`',
        'kb-notebook:agt_demo',
      ].join('\n\n'),
      origin,
    ),
  ).toEqual({ fileIds: ['png'], targets: [id, 'second', 'third'], wikiTitles: [] });
});

describe.skipIf(!process.env.DATABASE_TEST_URL)('assistant notebooks in PostgreSQL', () => {
  let db: LobeChatDatabase;
  const userId = randomUUID(),
    other = randomUUID(),
    agentId = randomUUID(),
    second = randomUUID(),
    sessionId = randomUUID(),
    topicId = randomUUID();
  const initial = {
    title: 'DNS',
    markdown: '## Resolver\n\nnetworking',
    notebook: agentId,
    parentId: null,
    deleted: false,
  };
  beforeAll(async () => {
    db = (await getTestDB()) as LobeChatDatabase;
    const worker = await makeWorkerUtils({ connectionString: process.env.DATABASE_TEST_URL });
    await worker.migrate();
    await worker.release();
    await db.insert(users).values([{ id: userId }, { id: other }]);
    await db.insert(agents).values([
      { id: agentId, userId, title: 'Azure', plugins: [KnowledgeIdentifier] },
      { id: second, userId, title: 'Coding' },
    ]);
    await db.insert(sessions).values({ id: sessionId, userId });
    await db.insert(agentsToSessions).values({ agentId, sessionId, userId });
    await db.insert(topics).values({
      id: topicId,
      sessionId,
      userId,
      metadata: { knowledge: { automatic: false, notebooks: [agentId] } },
    });
  });
  afterAll(async () => {
    await db.delete(knowledgePages).where(eq(knowledgePages.userId, userId));
    await db.delete(users).where(inArray(users.id, [userId, other]));
  });
  it('ignores a browser speaker override on an ordinary assistant message', async () => {
    const [message] = await db
      .insert(messages)
      .values({ userId, sessionId, role: 'user', content: 'query' })
      .returning({ id: messages.id });
    expect(await messageScope(db, userId, message.id, second)).toEqual({
      automatic: true,
      notebooks: [agentId],
    });
  });

  it.each(['standard', 'inbox'])(
    'uses the %s assistant default without a client selection',
    async (kind) => {
      const owner = randomUUID();
      const id = randomUUID();
      const session = randomUUID();
      const sessionId = kind === 'inbox' ? null : session;
      const chatConfig = { autoCreateTopicThreshold: 2, defaultAutomaticRag: false };
      await db.insert(users).values({ id: owner });
      onTestFinished(async () => {
        await db.delete(users).where(eq(users.id, owner));
      });
      await db.insert(agents).values({ chatConfig, id, userId: owner });
      await db.insert(sessions).values({ id: session, slug: kind, userId: owner });
      await db.insert(agentsToSessions).values({ agentId: id, sessionId: session, userId: owner });
      const [legacy] = await db.insert(topics).values({ sessionId, userId: owner }).returning();
      const message = { content: 'question', role: 'user' as const, sessionId, userId: owner };
      const explicit = { automatic: true, notebooks: ['library'] };
      const [temporary, existing, draft] = await db
        .insert(messages)
        .values([
          message,
          { ...message, topicId: legacy.id },
          { ...message, metadata: { knowledge: explicit } },
        ])
        .returning({ id: messages.id });
      const expected = { automatic: false, notebooks: [id] };
      expect(await messageScope(db, owner, temporary.id, second)).toEqual(expected);
      expect(await messageScope(db, owner, existing.id)).toEqual(expected);
      expect(await messageScope(db, owner, draft.id)).toEqual(explicit);

      const model = new TopicModel(db, owner);
      const created = await model.create({ metadata: { skillIds: ['reviewer'] }, sessionId });
      expect(created.metadata).toEqual({ knowledge: expected, skillIds: ['reviewer'] });
      const custom = await model.create({ metadata: { knowledge: explicit }, sessionId });
      expect(custom.metadata?.knowledge).toEqual(explicit);
      await db
        .update(agents)
        .set({ chatConfig: { ...chatConfig, defaultAutomaticRag: true } })
        .where(eq(agents.id, id));
      const [saved] = await db
        .insert(messages)
        .values({ ...message, topicId: created.id })
        .returning({ id: messages.id });
      expect(await messageScope(db, owner, saved.id)).toEqual(expected);
      expect(await messageScope(db, owner, existing.id)).toEqual({ ...expected, automatic: true });
    },
  );

  it('uses only the enabled group speaker by default and preserves explicit overrides including empty', async () => {
    const [group] = await db.insert(chatGroups).values({ userId }).returning();
    await db.insert(chatGroupsAgents).values({ userId, agentId, chatGroupId: group.id });
    const [topic] = await db.insert(topics).values({ userId, groupId: group.id }).returning();
    const [user] = await db
      .insert(messages)
      .values({ userId, topicId: topic.id, groupId: group.id, role: 'user', content: 'query' })
      .returning({ id: messages.id });
    expect(await messageScope(db, userId, user.id, agentId)).toEqual({
      automatic: true,
      notebooks: [agentId],
    });
    const source = await db.transaction((tx) =>
      writePage(tx, userId, { ...initial, title: 'Group source' }),
    );
    const refs = [{ kind: 'page' as const, id: source.id }];
    expect(await loadKnowledgeReferences(db, userId, user.id, refs, agentId)).toContain(
      'Group source',
    );
    expect(await loadKnowledgeReferences(db, userId, user.id, refs, second)).toContain(
      'Unavailable',
    );
    expect(await messageScope(db, userId, user.id, second)).toEqual({
      automatic: false,
      notebooks: [],
    });
    expect(await messageScope(db, userId, user.id)).toEqual({ automatic: false, notebooks: [] });
    for (const notebooks of [[second], []]) {
      const knowledge = { automatic: false, notebooks };
      await db.update(topics).set({ metadata: { knowledge } }).where(eq(topics.id, topic.id));
      expect(await messageScope(db, userId, user.id, agentId)).toEqual(knowledge);
    }
  });

  it('empties only confirmed trash revisions and removes their index without deleting uploads', async () => {
    const [file] = await db
      .insert(files)
      .values({
        fileType: 'image/png',
        name: 'diagram.png',
        size: 10,
        url: 'private/diagram.png',
        userId,
      })
      .returning();
    const input = { ...initial, markdown: attachmentMarkdown(file), title: 'Diagram' };
    const page = await db.transaction((tx) => writePage(tx, userId, input));
    await indexPage(db, page);
    const indexed = await db
      .select({ id: knowledgePageChunks.chunkId })
      .from(knowledgePageChunks)
      .innerJoin(embeddings, eq(embeddings.chunkId, knowledgePageChunks.chunkId))
      .where(eq(knowledgePageChunks.pageId, page.id));
    expect(indexed.length).toBeGreaterThan(0);
    const ids = indexed.map(({ id }) => id);
    const trash = { ...input, deleted: true };
    const target = await db.transaction((tx) =>
      writePage(tx, userId, { ...trash, id: page.id, revision: page.revision }),
    );
    const library = await db.transaction((tx) =>
      writePage(tx, userId, { ...trash, notebook: 'library' }),
    );
    const active = await db.transaction((tx) => writePage(tx, userId, input));
    const restored = await db.transaction((tx) => writePage(tx, userId, trash));
    const changed = await db.transaction((tx) => writePage(tx, userId, trash));
    const foreign = await db.transaction((tx) =>
      writePage(tx, other, { ...initial, deleted: true, notebook: 'library' }),
    );
    const confirmed = [target, library, active, restored, changed, foreign].map(
      ({ id, revision }) => ({ id, revision }),
    );
    const later = await db.transaction((tx) => writePage(tx, userId, trash));
    await db.transaction((tx) =>
      writePage(tx, userId, { ...input, id: restored.id, revision: restored.revision }),
    );
    await db.transaction((tx) =>
      writePage(tx, userId, { ...trash, id: changed.id, revision: changed.revision }),
    );
    const empty = () => db.transaction((tx) => emptyTrash(tx, userId, confirmed));
    expect((await empty()).map(({ id }) => id).sort()).toEqual([page.id, library.id].sort());
    expect(await empty()).toEqual([]);
    await expect(getPage(db, userId, page.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(
      await db.select().from(knowledgeRevisions).where(eq(knowledgeRevisions.pageId, page.id)),
    ).toEqual([]);
    expect(await db.select().from(chunks).where(inArray(chunks.id, ids))).toEqual([]);
    expect(await db.select().from(embeddings).where(inArray(embeddings.chunkId, ids))).toEqual([]);
    expect((await pageDetail(db, userId, restored.id)).files).toMatchObject([{ id: file.id }]);
    expect((await getPage(db, userId, restored.id)).deleted).toBe(false);
    expect((await getPage(db, userId, changed.id)).deleted).toBe(true);
    expect((await getPage(db, userId, later.id)).deleted).toBe(true);
    expect((await getPage(db, other, foreign.id)).deleted).toBe(true);
  });

  it('rejects stale saves, foreign objects and cycles, and keeps links and history', async () => {
    const page = await db.transaction((tx) => writePage(tx, userId, initial));
    const [file] = await db
      .insert(files)
      .values({
        userId,
        name: 'pic.png',
        size: 10,
        fileType: 'image/png',
        url: 'private/image.png',
      })
      .returning();
    const child = await db.transaction((tx) =>
      writePage(tx, userId, {
        ...initial,
        title: 'Child',
        parentId: page.id,
        markdown:
          'kb:' +
          page.id +
          ' ![pic](' +
          (process.env.APP_URL ?? '') +
          '/webapi/knowledge/' +
          file.id +
          ')',
      }),
    );
    expect((await pageDetail(db, userId, page.id)).backlinks[0].id).toBe(child.id);
    expect(await scopeFiles(db, userId, [agentId])).toContain(file.id);
    expect(await scopeFiles(db, userId, [second])).not.toContain(file.id);
    await expect(db.delete(files).where(eq(files.id, file.id))).rejects.toThrow();
    await expect(
      db.transaction((tx) =>
        writePage(tx, other, {
          ...initial,
          notebook: 'library',
          markdown: attachmentMarkdown(file),
        }),
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(getPage(db, other, page.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const edit = { ...initial, id: page.id, revision: page.revision };
    await expect(
      db.transaction((tx) => writePage(tx, userId, { ...edit, parentId: child.id })),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await db.transaction((tx) => writePage(tx, userId, { ...edit, title: 'Updated' }));
    await expect(db.transaction((tx) => writePage(tx, userId, edit))).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect((await pageDetail(db, userId, page.id)).history).toHaveLength(2);
  });
  it('indexes only current revisions and enforces scope on keyword and pgvector results', async () => {
    const page = await db.transaction((tx) =>
      writePage(tx, userId, { ...initial, notebook: second, title: 'private-term' }),
    );
    await indexPage(db, page);
    const retrieve = (notebooks: string[], automatic = true) =>
      retrieveKnowledge(db, userId, { automatic, notebooks }, vector(), 'kb-test', 'networking');
    const [hit] = (await retrieve([second])).chunks;
    expect(hit.fileId).toBe('page:' + page.id);
    const [question, answer] = await db
      .insert(messages)
      .values([
        { userId, sessionId, topicId, role: 'user', content: 'query' },
        { userId, sessionId, topicId, role: 'assistant', content: 'response' },
      ])
      .returning({ id: messages.id });
    const model = new MessageModel(db, userId);
    const embeddingsId = await new EmbeddingModel(db, userId).create({
      embeddings: vector(),
      model: 'kb-test',
    });
    const saved = await model.replaceMessageQuery({
      messageId: question.id,
      embeddingsId,
      rewriteQuery: 'query',
      userQuery: 'query',
    });
    await model.updateMessageRAG(answer.id, {
      ragQueryId: saved.id,
      fileChunks: [{ id: hit.id, similarity: hit.similarity }],
    });
    const rows = await model.query({ sessionId, topicId });
    expect(rows.find((row) => row.id === answer.id)?.chunksList).toMatchObject([
      { fileId: 'page:' + page.id, filename: 'private-term' },
    ]);
    expect((await retrieve([second], false)).chunks).toEqual([]);
    expect((await retrieve([])).chunks).toEqual([]);
    expect((await retrieve([agentId])).chunks).toEqual([]);
    expect(await searchKnowledge(db, userId, [agentId], 'private-term')).toEqual([]);
    const edited = await db.transaction((tx) =>
      writePage(tx, userId, {
        ...initial,
        id: page.id,
        revision: page.revision,
        notebook: second,
        title: 'changed-term',
      }),
    );
    await indexPage(db, page);
    expect((await retrieve([second])).chunks).toEqual([]);
    expect((await searchKnowledge(db, userId, [second], 'changed-term'))[0].id).toBe(page.id);
    await indexPage(db, edited);
    expect((await retrieve([second])).chunks[0].fileName).toBe('changed-term');
    await db.transaction((tx) =>
      writePage(tx, userId, {
        ...initial,
        id: page.id,
        revision: edited.revision,
        notebook: second,
        deleted: true,
      }),
    );
    expect((await retrieve([second])).chunks).toEqual([]);
  });
  it('loads only explicit in-scope pages without tools, vectors or automatic RAG', async () => {
    const [question] = await db
      .insert(messages)
      .values({ userId, sessionId, topicId, role: 'user', content: 'source' })
      .returning({ id: messages.id });
    const saved = await db.transaction((tx) =>
      writePage(tx, userId, {
        ...initial,
        title: 'Referenced page',
        markdown: 'Specific text </referenced_knowledge>',
      }),
    );
    const hidden = await db.transaction((tx) =>
      writePage(tx, userId, { ...initial, notebook: second, markdown: 'unselected page' }),
    );
    const direct = await loadKnowledgeReferences(db, userId, question.id, [
      { kind: 'page', id: saved.id },
      { kind: 'page', id: hidden.id },
    ]);
    expect(direct).toContain('Specific text');
    expect(direct).not.toContain('unselected page');
    expect(direct.match(/<\/referenced_knowledge>/g)).toHaveLength(1);
    const index = await loadKnowledgeReferences(db, userId, question.id, [
      { kind: 'notebook', id: agentId },
    ]);
    expect(index).toContain('Referenced page');
    expect(index).not.toContain('Specific text');
    await expect(
      loadKnowledgeReferences(db, other, question.id, [{ kind: 'page', id: saved.id }]),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await db.transaction((tx) =>
      writePage(tx, userId, { ...initial, id: saved.id, revision: 1, deleted: true }),
    );
    expect(
      await loadKnowledgeReferences(db, userId, question.id, [{ kind: 'page', id: saved.id }]),
    ).toContain('Unavailable');
  });

  it('restricts file retrieval to active pages even with old uploads, assignments and collections', async () => {
    const [task] = await db
      .insert(asyncTasks)
      .values({ userId, type: 'chunk', status: 'success' })
      .returning();
    const base = {
      fileType: 'text/plain',
      name: 'unique-source-name',
      size: 10,
      url: 'private/test.txt',
      userId,
    };
    const [shared, legacy] = await db
      .insert(files)
      .values([
        { ...base, chunkTaskId: task.id },
        { ...base, source: FileSource.KnowledgeBase },
      ])
      .returning();
    const [collection] = await db
      .insert(knowledgeBases)
      .values({ userId, name: 'Old' })
      .returning();
    await db
      .insert(knowledgeBaseFiles)
      .values({ userId, knowledgeBaseId: collection.id, fileId: legacy.id });
    await db
      .insert(agentsKnowledgeBases)
      .values({ userId, knowledgeBaseId: collection.id, agentId });
    await db.insert(agentsFiles).values({ userId, agentId, fileId: shared.id });
    const matches = async (books: string[]) =>
      (await scopeFiles(db, userId, books)).filter((id) => id === shared.id || id === legacy.id);
    const all = [agentId, second, 'library'];
    expect(await matches(all)).toEqual([]);
    const save = (input: Parameters<typeof writePage>[2]) =>
      db.transaction((tx) => writePage(tx, userId, input));
    const linked = { ...initial, markdown: attachmentMarkdown(shared) };
    const a = await save(linked);
    const b = await save({ ...linked, notebook: 'library' });
    expect(await matches(all)).toEqual([shared.id]);
    expect(await matches([second])).toEqual([]);
    expect(await scopeFiles(db, other, all)).toEqual([]);
    await save({ ...linked, id: a.id, revision: a.revision, markdown: '' });
    expect(await matches([agentId])).toEqual([]);
    expect(await matches(['library'])).toEqual([shared.id]);
    await save({ ...linked, id: b.id, revision: b.revision, notebook: 'library', deleted: true });
    expect(await matches(all)).toEqual([]);
    const reindexable = await db
      .select({ id: files.id })
      .from(files)
      .where(notebookFileScope(db, userId));
    expect(reindexable.map((f) => f.id)).not.toContain(shared.id);
    const hits = await searchKnowledge(db, userId, all, base.name);
    expect(hits.filter((hit) => hit.kind === 'file')).toEqual([]);
    expect(await db.select().from(files).where(eq(files.id, shared.id))).toHaveLength(1);
  });

  it('repairs only missing or failed attachment work on an explicit page reindex', async () => {
    const task = async (type: string, status: string) =>
      (await db.insert(asyncTasks).values({ userId, type, status }).returning())[0].id;
    const base = {
      fileType: 'text/plain',
      name: 'notebook.txt',
      size: 10,
      url: 'test.txt',
      userId,
    };
    const parsed = await task('chunk', 'success');
    const embedded = await task('embedding', 'success');
    const attachments = await db
      .insert(files)
      .values([
        base,
        { ...base, chunkTaskId: await task('chunk', 'error') },
        { ...base, chunkTaskId: await task('chunk', 'processing') },
        { ...base, chunkTaskId: parsed, embeddingTaskId: embedded },
        { ...base, chunkTaskId: parsed, embeddingTaskId: await task('embedding', 'error') },
        { ...base, chunkTaskId: parsed, embeddingTaskId: await task('embedding', 'pending') },
        { ...base, chunkTaskId: parsed },
        { ...base, chunkTaskId: parsed, embeddingTaskId: embedded },
      ])
      .returning();
    const [missing, failed, , healthy, failedVector, , noVector, stale] = attachments;
    for (const file of attachments.slice(3)) {
      const [chunk] = await db.insert(chunks).values({ userId, text: 'sample' }).returning();
      await db.insert(fileChunks).values({ userId, fileId: file.id, chunkId: chunk.id });
      if (file.id === healthy.id || file.id === stale.id) {
        await db.insert(embeddings).values({
          userId,
          chunkId: chunk.id,
          embeddings: vector(),
          model: file.id === healthy.id ? 'kb-test' : 'old',
        });
      }
    }
    const page = await db.transaction((tx) =>
      writePage(tx, userId, {
        ...initial,
        markdown: attachments.map(attachmentMarkdown).join('\n\n'),
      }),
    );
    onTestFinished(async () => {
      await db.delete(knowledgePages).where(eq(knowledgePages.id, page.id));
    });
    tasks.parse.mockClear();
    tasks.embed.mockClear();
    await indexPage(db, page);
    expect(tasks.parse.mock.calls.map(([id]) => id)).toEqual([missing.id]);
    expect(tasks.embed).not.toHaveBeenCalled();
    tasks.parse.mockClear();
    expect(await reindexPages(db, userId, page.id)).toBe(1);
    const edit = await db.transaction((tx) =>
      writePage(tx, userId, {
        ...initial,
        id: page.id,
        markdown: page.markdown + '\n\nEdited during reindex.',
        revision: page.revision,
      }),
    );
    const takeJob = async () => {
      const { rows } = await db.execute<{ payload: Parameters<typeof indexPage>[1] }>(sql`
        SELECT (graphile_worker.remove_job(${'knowledge:' + page.id})).payload AS payload
      `);
      return rows[0].payload;
    };
    const queued = await takeJob();
    expect(queued).toMatchObject({ id: page.id, revision: edit.revision, userId });
    await indexPage(db, queued);
    expect(tasks.parse.mock.calls.map(([id]) => id).sort()).toEqual([missing.id, failed.id].sort());
    expect(tasks.parse.mock.calls.every((call) => call[2].embedAfterParse === true)).toBe(true);
    expect(tasks.embed.mock.calls.map(([id]) => id).sort()).toEqual(
      [failedVector.id, noVector.id, stale.id].sort(),
    );
    expect((await getPage(db, userId, page.id)).indexStatus).toBe('ready');
    await db.transaction((tx) =>
      writePage(tx, userId, {
        ...initial,
        id: page.id,
        markdown: edit.markdown,
        revision: edit.revision,
        title: 'Next edit',
      }),
    );
    expect((await takeJob()).repairAttachments).toBe(false);
  });

  it('reads extracted text from scoped attachment URLs and refuses other files', async () => {
    const [parent] = await db
      .insert(messages)
      .values({ role: 'assistant', userId, topicId, sessionId, content: '' })
      .returning({ id: messages.id });
    const file = {
      name: 'source.pdf',
      fileType: 'application/pdf',
      size: 12,
      url: 'private/source.pdf',
    };
    const [owned, foreign, outside] = await db
      .insert(files)
      .values([
        { ...file, userId },
        { ...file, userId: other },
        { ...file, userId },
      ])
      .returning();
    await db.transaction((tx) =>
      writePage(tx, userId, { ...initial, markdown: attachmentMarkdown(owned) }),
    );
    const [chunk] = await db
      .insert(chunks)
      .values({ userId, text: 'extracted source text', index: 0 })
      .returning();
    await db.insert(fileChunks).values({ userId, chunkId: chunk.id, fileId: owned.id });
    const read = (id: string, offset = 0) =>
      prepareConversationTool(db, userId, {
        apiName: 'kb_read',
        args: { id, offset },
        identifier: KnowledgeIdentifier,
        parentId: parent.id,
      });
    const path = '/webapi/knowledge/' + owned.id;
    for (const link of [owned.id, path, (process.env.APP_URL ?? '') + path]) {
      expect(await read(link)).toMatchObject({
        data: { id: owned.id, text: 'extracted source text' },
      });
    }
    expect(await read(path, 10)).toMatchObject({ data: { id: owned.id, text: 'source text' } });
    for (const link of [
      '/webapi/knowledge/' + foreign.id,
      '/webapi/knowledge/' + outside.id,
      'https://elsewhere.example' + path,
    ]) {
      expect(await read(link)).toHaveProperty('error');
    }
  });

  const addTopicMessage = async (
    role: 'tool' | 'user' | 'assistant',
    content = '',
    parentId?: string,
  ) => {
    const [row] = await db
      .insert(messages)
      .values({ role, content, parentId, userId, topicId, sessionId })
      .returning({ id: messages.id });
    return row.id;
  };

  it('stops the same failed attachment across intervening reads only for the current turn', async () => {
    const page = await db.transaction((tx) => writePage(tx, userId, initial));
    const args = { fileId: 'private-file-id', pageId: page.id, revision: page.revision };
    const prepare = (parentId: string, input: unknown = args) =>
      prepareConversationTool(db, userId, {
        apiName: 'kb_attach',
        identifier: KnowledgeIdentifier,
        args: input,
        parentId,
      });
    await addTopicMessage('user');
    const parent = await addTopicMessage('assistant');
    const failure = await prepare(parent);
    expect(failure).toMatchObject({ reason: 'file_unavailable', retryBlocked: false });
    await db.insert(messagePlugins).values({
      id: await addTopicMessage('tool', JSON.stringify(failure), parent),
      userId,
      identifier: KnowledgeIdentifier,
      arguments: JSON.stringify(args),
      apiName: 'kb_attach',
      type: 'builtin',
    });
    const reader = await addTopicMessage('assistant');
    const read = await prepareConversationTool(db, userId, {
      identifier: KnowledgeIdentifier,
      apiName: 'kb_read',
      parentId: reader,
      args: { id: page.id },
    });
    expect(read).toHaveProperty('data');
    await addTopicMessage('tool', JSON.stringify(read), reader);
    const retry = await addTopicMessage('assistant');
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.stubEnv('CHATHUB_GENERATION_DEBUG', '1');
    try {
      expect(await prepare(retry)).toMatchObject({
        reason: 'file_unavailable',
        retryBlocked: true,
      });
      const entry = log.mock.calls.find(
        ([tag]) => tag === '[chathub-generation-debug:builtin_tool_settled]',
      );
      expect(JSON.parse(entry![1])).toMatchObject({
        operation: 'kb_attach',
        outcome: 'failed',
        reason: 'file_unavailable',
        retryBlocked: true,
      });
      expect(JSON.stringify(entry)).not.toContain(page.id);
      expect(JSON.stringify(entry)).not.toContain(args.fileId);
    } finally {
      vi.unstubAllEnvs();
      log.mockRestore();
    }
    expect(await prepare(retry, { ...args, fileId: 'other' })).toMatchObject({
      retryBlocked: false,
    });
    expect(await prepare(retry, { ...args, revision: null })).toMatchObject({
      reason: 'invalid_arguments',
    });
    await addTopicMessage('user');
    expect(await prepare(await addTopicMessage('assistant'))).toMatchObject({
      retryBlocked: false,
    });
  });

  it('recognizes re-exported bytes only for failed attachments to the same page revision and turn', async () => {
    const page = await db.transaction((tx) => writePage(tx, userId, initial));
    const image = {
      fileType: 'image/png',
      name: 'diagram.png',
      size: 12,
      url: 'private/diagram.png',
    };
    const hash = randomUUID();
    const changedHash = randomUUID();
    await db
      .insert(globalFiles)
      .values([hash, changedHash].map((hashId) => ({ ...image, creator: userId, hashId })));
    const [first, repeated, changed, foreign] = await db
      .insert(files)
      .values([
        { ...image, fileHash: hash, userId },
        { ...image, fileHash: hash, userId },
        { ...image, fileHash: changedHash, userId },
        { ...image, fileHash: hash, userId: other },
      ])
      .returning();
    try {
      const args = { fileId: first.id, pageId: page.id, revision: page.revision };
      const call = { apiName: 'kb_attach', identifier: KnowledgeIdentifier };
      const userMessageId = await addTopicMessage('user');
      const parentId = await addTopicMessage('assistant');
      const failure = await prepareConversationTool(db, userId, { ...call, args, parentId });
      expect(failure).toMatchObject({ reason: 'file_unavailable', retryBlocked: false });
      await db.insert(messagePlugins).values({
        ...call,
        userId,
        type: 'builtin',
        arguments: JSON.stringify(args),
        id: await addTopicMessage('tool', JSON.stringify(failure), parentId),
      });
      const read = await prepareConversationTool(db, userId, {
        ...call,
        apiName: 'kb_read',
        args: { id: page.id },
        parentId: await addTopicMessage('assistant'),
      });
      expect(read).toHaveProperty('data');
      const retry = async (fileId: string, target = page) =>
        prepareConversationTool(db, userId, {
          ...call,
          parentId: await addTopicMessage('assistant'),
          args: { fileId, pageId: target.id, revision: target.revision },
        });
      expect(await retry(repeated.id)).toMatchObject({
        reason: 'file_unavailable',
        retryBlocked: true,
      });
      expect(await retry(changed.id)).toMatchObject({ retryBlocked: false });
      expect(await retry(foreign.id)).toMatchObject({ retryBlocked: false });
      const different = await db.transaction((tx) => writePage(tx, userId, initial));
      expect(await retry(repeated.id, different)).toMatchObject({ retryBlocked: false });
      await db
        .insert(messagesFiles)
        .values({ fileId: repeated.id, userId, messageId: userMessageId });
      expect(await retry(repeated.id)).toMatchObject({ status: 'pending' });
      await db.delete(messagesFiles).where(eq(messagesFiles.messageId, userMessageId));
      expect(await retry(repeated.id)).toMatchObject({ retryBlocked: true });
      const edited = await db.transaction((tx) =>
        writePage(tx, userId, {
          ...initial,
          id: page.id,
          revision: page.revision,
        }),
      );
      expect(await retry(repeated.id, edited)).toMatchObject({
        reason: 'file_unavailable',
        retryBlocked: false,
      });
    } finally {
      await db
        .delete(files)
        .where(inArray(files.id, [first.id, repeated.id, changed.id, foreign.id]));
      await db.delete(globalFiles).where(inArray(globalFiles.hashId, [hash, changedHash]));
    }
  });

  it('attaches only verified topic files and rechecks access at approval before moving a page to Trash', async () => {
    const page = await db.transaction((tx) => writePage(tx, userId, initial));
    const image = {
      fileType: 'image/png',
      name: 'export.png',
      size: 12,
      url: 'private/export.png',
    };
    const [file, foreign] = await db
      .insert(files)
      .values([
        { ...image, userId },
        { ...image, userId: other },
      ])
      .returning();
    const [elsewhere] = await db.insert(topics).values({ sessionId, userId }).returning();
    const exported = JSON.stringify({
      success: true,
      files: [
        { fileId: file.id, filename: file.name },
        { fileId: foreign.id, filename: foreign.name },
      ],
    });
    const sandbox = await addTopicMessage('tool', exported);
    await db.insert(messagePlugins).values({
      id: sandbox,
      userId,
      identifier: 'lobe-sandbox--work',
      apiName: 'exportFile',
      type: 'builtin',
    });
    const parentId = await addTopicMessage('assistant');
    const target = { pageId: page.id, revision: 1 };
    const attach = { ...target, fileId: file.id };
    const prepare = (apiName: string, args: unknown) =>
      prepareConversationTool(db, userId, {
        apiName,
        args,
        identifier: KnowledgeIdentifier,
        parentId,
      });
    const requestApproval = async (apiName: string, args: unknown) => {
      const result = await prepare(apiName, args);
      expect(result).toMatchObject({ status: 'pending' });
      if (!('proposalHash' in result) || !result.proposalHash) throw new Error('Expected proposal');
      const id = await addTopicMessage('tool', JSON.stringify(result), parentId);
      await db.insert(messagePlugins).values({
        id,
        userId,
        identifier: KnowledgeIdentifier,
        apiName,
        arguments: JSON.stringify(args),
        type: 'builtin',
      });
      return {
        messageId: id,
        proposalHash: result.proposalHash,
        decision: { action: 'approve' as const },
      };
    };
    expect(await prepare('kb_attach', { ...attach, fileId: foreign.id })).toMatchObject({
      reason: 'file_unavailable',
    });
    expect(
      await prepare('kb_attach', {
        ...attach,
        fileId: 'https://elsewhere.example/webapi/knowledge/' + file.id,
      }),
    ).toMatchObject({ reason: 'file_unavailable' });
    const proposal = await requestApproval('kb_attach', attach);
    expect((await pageDetail(db, userId, page.id)).files).toEqual([]);
    await db.update(messagePlugins).set({ type: 'default' }).where(eq(messagePlugins.id, sandbox));
    expect(await prepare('kb_attach', attach)).toMatchObject({ reason: 'file_unavailable' });
    const setWorkerStatus = (serverExecuted: boolean, serverToolSuccess: boolean) =>
      db
        .update(messages)
        .set({ metadata: { serverExecuted, serverToolSuccess } })
        .where(eq(messages.id, sandbox));
    await setWorkerStatus(true, false);
    expect(await prepare('kb_attach', attach)).toMatchObject({ reason: 'file_unavailable' });
    await setWorkerStatus(false, true);
    expect(await prepare('kb_attach', attach)).toMatchObject({ reason: 'file_unavailable' });
    await setWorkerStatus(true, true);
    expect(await prepare('kb_attach', attach)).toMatchObject({ status: 'pending' });
    expect(
      (await previewKnowledge(db, userId, proposal.messageId, proposal.proposalHash)).after,
    ).toContain(attachmentMarkdown(file));
    await setWorkerStatus(true, false);
    await expect(decideConversationTool(db, userId, proposal)).rejects.toThrow();
    await setWorkerStatus(true, true);
    await db.update(messages).set({ topicId: elsewhere.id }).where(eq(messages.id, sandbox));
    await expect(decideConversationTool(db, userId, proposal)).rejects.toThrow();
    expect(await prepare('kb_attach', attach)).toMatchObject({ reason: 'file_unavailable' });
    await db.update(messages).set({ topicId }).where(eq(messages.id, sandbox));
    await db
      .update(messagePlugins)
      .set({ identifier: KnowledgeIdentifier })
      .where(eq(messagePlugins.id, sandbox));
    expect(await prepare('kb_attach', attach)).toMatchObject({ reason: 'file_unavailable' });
    await db
      .update(messagePlugins)
      .set({ identifier: 'lobe-sandbox' })
      .where(eq(messagePlugins.id, sandbox));
    await db
      .update(messages)
      .set({ content: JSON.stringify({ success: false, files: [{ fileId: file.id }] }) })
      .where(eq(messages.id, sandbox));
    expect(await prepare('kb_attach', attach)).toMatchObject({ reason: 'file_unavailable' });
    await db
      .insert(messagesFiles)
      .values({ fileId: file.id, userId, messageId: await addTopicMessage('user') });
    expect(await prepare('kb_attach', attach)).toMatchObject({ status: 'pending' });
    expect(
      await prepare('kb_attach', { ...attach, fileId: '/webapi/knowledge/' + file.id }),
    ).toMatchObject({ status: 'pending' });
    await db.delete(messagesFiles).where(eq(messagesFiles.fileId, file.id));
    await db.update(messages).set({ content: exported }).where(eq(messages.id, sandbox));
    expect(await decideConversationTool(db, userId, proposal)).toMatchObject({
      pageId: page.id,
      status: 'approved',
    });
    const saved = await pageDetail(db, userId, page.id);
    expect(saved.files).toMatchObject([{ id: file.id }]);
    expect(saved.page.markdown).toContain(attachmentMarkdown(file));
    expect(await prepare('kb_list', {})).toMatchObject({
      data: { sources: expect.arrayContaining([expect.objectContaining({ id: file.id })]) },
    });
    expect(await prepare('kb_search', { query: file.name })).toMatchObject({
      data: { hits: expect.arrayContaining([expect.objectContaining({ id: page.id })]) },
    });
    expect(await prepare('kb_attach', attach)).toMatchObject({ reason: 'stale_revision' });
    const rename = await requestApproval('kb_update', {
      pageId: page.id,
      revision: saved.page.revision,
      title: 'Renamed after attachment',
    });
    await decideConversationTool(db, userId, rename);
    const updated = await getPage(db, userId, page.id);
    expect(updated.title).toBe('Renamed after attachment');
    expect(updated.markdown).toBe(saved.page.markdown);
    const remove = await requestApproval('kb_delete', {
      pageId: page.id,
      revision: updated.revision,
    });
    expect((await getPage(db, userId, page.id)).deleted).toBe(false);
    await decideConversationTool(db, userId, remove);
    expect((await getPage(db, userId, page.id)).deleted).toBe(true);
  });

  it('requires assistant opt-in and a fresh user approval even with automatic retrieval disabled', async () => {
    const [parent] = await db
      .insert(messages)
      .values({ userId, sessionId, topicId, role: 'assistant', content: '' })
      .returning({ id: messages.id });
    await new TopicModel(db, userId).update(topicId, {
      metadata: { knowledge: { automatic: true, notebooks: [second] } },
    });
    expect(await messageScope(db, userId, parent.id)).toEqual({
      automatic: false,
      notebooks: [agentId],
    });
    const args = { title: 'Draft', markdown: 'approved text', notebook: agentId };
    const input = {
      parentId: parent.id,
      identifier: KnowledgeIdentifier,
      apiName: 'kb_create',
      args,
    };
    expect(
      await prepareConversationTool(db, userId, { ...input, args: { ...args, notebook: second } }),
    ).toHaveProperty('error');
    const prepared = await prepareConversationTool(db, userId, input);
    if (!('proposalHash' in prepared) || !prepared.proposalHash)
      throw new Error(JSON.stringify(prepared));
    const [tool] = await db
      .insert(messages)
      .values({
        userId,
        sessionId,
        topicId,
        parentId: parent.id,
        role: 'tool',
        content: JSON.stringify(prepared),
      })
      .returning({ id: messages.id });
    await db.insert(messagePlugins).values({
      id: tool.id,
      userId,
      apiName: input.apiName,
      identifier: input.identifier,
      arguments: JSON.stringify(args),
      type: 'builtin',
    });
    const decision = {
      messageId: tool.id,
      proposalHash: prepared.proposalHash,
      decision: { action: 'approve' as const },
    };
    expect((await previewKnowledge(db, userId, tool.id, prepared.proposalHash)).after).toContain(
      'approved text',
    );
    expect(await searchKnowledge(db, userId, [agentId], 'approved text')).toEqual([]);
    await expect(decideConversationTool(db, other, decision)).rejects.toThrow();
    const approval = await decideConversationTool(db, userId, decision);
    expect(approval).toMatchObject({ status: 'approved' });
    await expect(decideConversationTool(db, userId, decision)).rejects.toThrow();
    const [created] = await searchKnowledge(db, userId, [agentId], 'approved text');
    expect(created.title).toBe('Draft');
    expect(approval).toMatchObject({ pageId: created.id });
    const read = { ...input, apiName: 'kb_read', args: { id: created.id } };
    expect(await prepareConversationTool(db, userId, read)).toMatchObject({
      data: { markdown: 'approved text' },
    });
    expect(
      await prepareConversationTool(db, userId, {
        ...read,
        args: { id: process.env.APP_URL + '/knowledge/pages/' + created.id },
      }),
    ).toMatchObject({ data: { markdown: 'approved text' } });
    expect(
      await prepareConversationTool(db, userId, {
        ...read,
        args: { id: 'kb-notebook:' + agentId },
      }),
    ).toMatchObject({ data: { notebook: { id: agentId } } });
    expect(
      await prepareConversationTool(db, userId, {
        ...read,
        args: { id: '/knowledge/notebooks/' + second },
      }),
    ).toHaveProperty('error');
    const edit = {
      ...input,
      apiName: 'kb_update',
      args: { pageId: created.id, revision: 1, append: 'New paragraph' },
    };
    const pending = await prepareConversationTool(db, userId, edit);
    if (!('proposalHash' in pending) || !pending.proposalHash)
      throw new Error(JSON.stringify(pending));
    const [request] = await db
      .insert(messages)
      .values({
        userId,
        sessionId,
        topicId,
        parentId: parent.id,
        role: 'tool',
        content: JSON.stringify(pending),
      })
      .returning({ id: messages.id });
    await db.insert(messagePlugins).values({
      id: request.id,
      userId,
      apiName: edit.apiName,
      identifier: input.identifier,
      arguments: JSON.stringify(edit.args),
      type: 'builtin',
    });
    await db.transaction((tx) =>
      writePage(tx, userId, { ...initial, id: created.id, revision: 1, markdown: 'User edit' }),
    );
    const stale = { messageId: request.id, proposalHash: pending.proposalHash };
    await expect(
      decideConversationTool(db, userId, { ...stale, decision: { action: 'approve' } }),
    ).rejects.toThrow();
    expect(
      await decideConversationTool(db, userId, { ...stale, decision: { action: 'reject' } }),
    ).toMatchObject({ status: 'rejected' });
    expect((await getPage(db, userId, created.id)).markdown).toBe('User edit');
    await db.update(agents).set({ plugins: [] }).where(eq(agents.id, agentId));
    expect(await prepareConversationTool(db, userId, read)).toHaveProperty('error');
  });
});
