import type { LobeChatDatabase } from '@lobechat/database';
import {
  RAG_CHAT_CANDIDATE_LIMIT,
  RAG_CHAT_MINIMUM_SIMILARITY,
  RAG_CHAT_RESULT_LIMIT,
} from '@lobechat/types';
import { and, cosineDistance, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';

import { serverFeatureFlags } from '@/config/featureFlags';
import { ChunkModel } from '@/database/models/chunk';
import {
  agents,
  chatGroupsAgents,
  chunks,
  embeddings,
  messages,
  knowledgePages as pages,
  knowledgePageChunks as relations,
  topics,
} from '@/database/schemas';
import { RagEmbeddingService, resolveRagEmbeddingConfig } from '@/server/services/rag';
import { type KnowledgeScope, LibraryId, knowledgeScope } from '@/tools/knowledge/model';

import { type Database, missing } from './pages';

export const notebookOf = sql<string>`coalesce(${pages.agentId},'library')`;
export const pageScope = (userId: string, notebooks: string[]) =>
  and(eq(pages.userId, userId), eq(pages.deleted, false), inArray(notebookOf, notebooks));

export async function savedScope(db: Database, userId: string, topicId?: string | null) {
  if (!topicId) return;
  const [topic] = await db
    .select({ metadata: topics.metadata })
    .from(topics)
    .where(and(eq(topics.id, topicId), eq(topics.userId, userId)));
  if (!topic) throw missing();
  return topic.metadata?.knowledge;
}

export async function messageScope(
  db: Database,
  userId: string,
  messageId: string,
  speakerId?: string,
) {
  if (!serverFeatureFlags(userId).enableKnowledgeBase) return { automatic: false, notebooks: [] };
  const [message] = await db
    .select({
      groupId: messages.groupId,
      metadata: messages.metadata,
      sessionId: messages.sessionId,
      topicId: messages.topicId,
    })
    .from(messages)
    .where(and(eq(messages.id, messageId), eq(messages.userId, userId)));
  if (!message) throw missing();
  const saved = await savedScope(db, userId, message.topicId);
  if (saved) return saved;
  if (!message.topicId) {
    const draft = knowledgeScope.safeParse(
      (message.metadata as { knowledge?: unknown } | null)?.knowledge,
    );
    if (draft.success) return draft.data;
  }
  if (message.groupId) {
    // A browser may supply a speaker only for an enabled member of this owned group.
    if (!speakerId) return { automatic: false, notebooks: [] };
    const [member] = await db
      .select({ id: agents.id })
      .from(chatGroupsAgents)
      .innerJoin(agents, eq(agents.id, chatGroupsAgents.agentId))
      .where(
        and(
          eq(agents.userId, userId),
          eq(chatGroupsAgents.userId, userId),
          eq(chatGroupsAgents.chatGroupId, message.groupId),
          eq(chatGroupsAgents.agentId, speakerId),
          eq(chatGroupsAgents.enabled, true),
        ),
      );
    return member
      ? { automatic: true, notebooks: [member.id] }
      : { automatic: false, notebooks: [] };
  }
  const { rows } = await db.execute<{
    id: string;
  }>(sql`
    SELECT a.id FROM agents a JOIN agents_to_sessions x ON a.id=x.agent_id
        JOIN sessions s ON s.id=x.session_id WHERE x.user_id=${userId} AND a.user_id=${userId} AND s.user_id=${userId}
        AND ${message.sessionId && message.sessionId !== 'inbox' ? sql`s.id=${message.sessionId}` : sql`s.slug='inbox'`} LIMIT 1
  `);
  return { automatic: true, notebooks: rows.map((r) => r.id) };
}

export async function scopeFiles(db: Database, userId: string, notebooks: string[]) {
  if (!notebooks.length) return [];
  const ids = JSON.stringify(notebooks);
  const { rows } = await db.execute<{ id: string }>(sql`
    WITH selected AS (SELECT jsonb_array_elements_text(${ids}::jsonb) AS id)
    SELECT f.id FROM files f WHERE f.user_id=${userId} AND (
      EXISTS (SELECT 1 FROM knowledge_page_files x JOIN knowledge_pages p ON p.id=x.page_id
        WHERE x.file_id=f.id AND p.user_id=${userId} AND NOT p.deleted AND coalesce(p.agent_id,'library') IN (SELECT id FROM selected))
      OR EXISTS (SELECT 1 FROM agents_files af WHERE af.file_id=f.id AND af.enabled AND af.user_id=${userId} AND af.agent_id IN (SELECT id FROM selected))
      OR EXISTS (SELECT 1 FROM knowledge_base_files k JOIN knowledge_bases b ON b.id=k.knowledge_base_id
        WHERE k.file_id=f.id AND b.user_id=${userId} AND k.user_id=${userId} AND
        (${notebooks.includes(LibraryId)} OR EXISTS (SELECT 1 FROM agents_knowledge_bases a WHERE a.knowledge_base_id=b.id AND a.enabled AND a.user_id=${userId} AND a.agent_id IN (SELECT id FROM selected))))
      OR (${notebooks.includes(LibraryId)} AND (f.source='knowledge_base' OR (f.chunk_task_id IS NOT NULL AND f.source IS NULL AND NOT EXISTS
        (SELECT 1 FROM knowledge_page_files x WHERE x.file_id=f.id))))
    )
  `);
  return rows.map((r) => r.id);
}

export async function retrieveKnowledge(
  db: LobeChatDatabase,
  userId: string,
  scope: KnowledgeScope,
  embedding: number[],
  fingerprint: string,
  query: string,
) {
  const notebooks = scope.automatic ? scope.notebooks : [];
  const fileIds = await scopeFiles(db, userId, notebooks);
  const fileResult = await new ChunkModel(db, userId).semanticSearchForChatWithStats({
    embedding,
    fileIds,
    fingerprint,
    query,
  });
  const distance = cosineDistance(embeddings.embeddings, embedding);
  const hits = notebooks.length
    ? await db
        .select({
          fileId: sql<string>`'page:' || ${pages.id}`,
          fileName: pages.title,
          id: chunks.id,
          index: chunks.index,
          similarity: sql<number>`1 - (${distance})`,
          text: sql<string>`coalesce(${chunks.text},'')`,
        })
        .from(embeddings)
        .innerJoin(chunks, eq(chunks.id, embeddings.chunkId))
        .innerJoin(relations, eq(relations.chunkId, chunks.id))
        .innerJoin(pages, eq(pages.id, relations.pageId))
        .where(
          and(
            pageScope(userId, notebooks),
            eq(chunks.userId, userId),
            eq(embeddings.userId, userId),
            isNotNull(embeddings.chunkId),
            eq(embeddings.model, fingerprint),
            eq(pages.fingerprint, fingerprint),
            eq(pages.indexStatus, 'ready'),
            eq(relations.revision, pages.revision),
          ),
        )
        .orderBy(distance)
        .limit(RAG_CHAT_CANDIDATE_LIMIT)
    : [];
  const eligible = hits.filter((h) => h.similarity >= RAG_CHAT_MINIMUM_SIMILARITY);
  const results = [...fileResult.chunks, ...eligible]
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, RAG_CHAT_RESULT_LIMIT);
  const stats = {
    ...fileResult.stats,
    candidateCount: fileResult.stats.candidateCount + hits.length,
    eligibleCount: fileResult.stats.eligibleCount + eligible.length,
    selectedCount: results.length,
    selectedScores: results.map((c) => c.similarity),
  };
  return { chunks: results, fileIds, stats };
}

export async function searchKnowledge(
  db: LobeChatDatabase,
  userId: string,
  notebooks: string[],
  query: string,
  offset = 0,
) {
  if (!notebooks.length) return [];
  const ids = await scopeFiles(db, userId, notebooks);
  const { rows } = await db.execute<{
    id: string;
    kind: 'file' | 'page';
    snippet: string;
    title: string;
  }>(sql`
    WITH sources AS (
      SELECT id,title,markdown AS body,'page' AS kind FROM knowledge_pages WHERE user_id=${userId} AND NOT deleted AND coalesce(agent_id,'library') IN (SELECT jsonb_array_elements_text(${JSON.stringify(notebooks)}::jsonb))
      UNION ALL
      SELECT f.id,f.name,c.text,'file' FROM files f LEFT JOIN file_chunks x ON x.file_id=f.id AND x.user_id=${userId}
        LEFT JOIN chunks c ON c.id=x.chunk_id AND c.user_id=${userId} WHERE f.user_id=${userId} AND f.id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
    ), matches AS (
      SELECT DISTINCT ON (kind,id) kind,id,title,substring(body from greatest(1,strpos(lower(body),lower(${query}))-80) for 320) AS snippet
      FROM sources WHERE strpos(lower(title),lower(${query}))>0 OR strpos(lower(body),lower(${query}))>0 ORDER BY kind,id
    ) SELECT * FROM matches ORDER BY title,id LIMIT 30 OFFSET ${offset}
  `);
  if (!offset && query.trim()) {
    try {
      const { config, fingerprint } = await resolveRagEmbeddingConfig(db, userId);
      if (config && fingerprint) {
        const [vector] = await new RagEmbeddingService(config).embed(query, 'query');
        const found = await retrieveKnowledge(
          db,
          userId,
          { automatic: true, notebooks },
          vector,
          fingerprint,
          query,
        );
        for (const hit of found.chunks) {
          const id = hit.fileId.replace(/^page:/, '');
          if (!rows.some((r) => r.id === id))
            rows.push({
              id,
              kind: hit.fileId.startsWith('page:') ? 'page' : 'file',
              snippet: (hit.text ?? '').slice(0, 320),
              title: hit.fileName,
            });
        }
      }
    } catch {
      // Literal matches stay available while the embedding service is offline.
    }
  }
  return rows;
}

export async function readTopicDraft(
  db: Database,
  userId: string,
  parent: {
    groupId: string | null;
    messageOrder: bigint;
    sessionId: string | null;
    threadId: string | null;
  },
) {
  const [row] = await db
    .select({ metadata: messages.metadata })
    .from(messages)
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.role, 'user'),
        sql`
          ${messages.topicId} is null AND ${messages.sessionId} is not distinct from ${parent.sessionId}
              AND ${messages.groupId} is not distinct from ${parent.groupId} AND ${messages.threadId} is not distinct from ${parent.threadId}
              AND ${messages.messageOrder} < ${parent.messageOrder}
        `,
      ),
    )
    .orderBy(desc(messages.messageOrder))
    .limit(1);
  return knowledgeScope.safeParse((row?.metadata as { knowledge?: unknown } | null)?.knowledge)
    .data;
}
