import { INBOX_SESSION_ID } from '@lobechat/const';
import { DBMessageItem, TopicRankItem, buildConversationGenerationLane } from '@lobechat/types';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  lte,
  ilike,
  inArray,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';

import {
  TopicItem,
  agentsToSessions,
  chatGroups,
  conversationGenerationEvents,
  messages,
  conversationGenerationOperations as operations,
  conversationQueuedMessages as queue,
  sessions,
  topics,
} from '../schemas';
import { LobeChatDatabase, Transaction } from '../type';
import { genEndDateWhere, genRangeWhere, genStartDateWhere, genWhere } from '../utils/genWhere';
import { idGenerator } from '../utils/idGenerator';
import {
  removeMessageOrder,
  sortMessagesParentFirst,
} from '../utils/sortMessagesParentFirst';

export interface CreateTopicParams {
  clientId?: string;
  favorite?: boolean;
  groupId?: string | null;
  id?: string;
  messages?: string[];
  metadata?: Pick<NonNullable<TopicItem['metadata']>, 'knowledge' | 'skillIds'>;
  sessionId?: string | null;
  title?: string;
}

const ACCOUNT_TOPIC_SEARCH_LIMIT = 30;
const TOPIC_SEARCH_SNIPPET_RADIUS = 80;

const escapeIlike = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`);

const buildTopicSearchSnippet = (content: string, keyword: string): string => {
  const needle = keyword.toLowerCase();
  const index = content.toLowerCase().indexOf(needle);
  if (index < 0) return content.slice(0, TOPIC_SEARCH_SNIPPET_RADIUS * 2);

  const start = Math.max(0, index - TOPIC_SEARCH_SNIPPET_RADIUS);
  const end = Math.min(content.length, index + keyword.length + TOPIC_SEARCH_SNIPPET_RADIUS);
  return `${start > 0 ? '…' : ''}${content.slice(start, end)}${end < content.length ? '…' : ''}`;
};

export interface AccountTopicSearchHit {
  containerId: string | null;
  containerTitle: string | null;
  id: string;
  lastActivityAt: Date;
  snippet: string | null;
  title: string | null;
}

const isPostgresUniqueViolation = (error: unknown): boolean => {
  // DrizzleQueryError wraps the driver's SQLSTATE in cause.
  const failure = error as { cause?: { code?: string }; code?: string };
  return (failure?.code ?? failure?.cause?.code) === '23505';
};

export class TopicCreateContainerMismatchError extends Error {
  constructor() {
    super('TOPIC_CREATE_CONTAINER_MISMATCH');
    this.name = 'TopicCreateContainerMismatchError';
  }
}

const topicMatchesContainer = (
  topic: { groupId: string | null; sessionId: string | null },
  params: Pick<CreateTopicParams, 'groupId' | 'sessionId'>,
) =>
  (topic.groupId ?? null) === (params.groupId ?? null) &&
  (topic.sessionId ?? null) === (params.sessionId ?? null);

export const getAssistantNotebookScope = async (
  db: LobeChatDatabase | Transaction,
  userId: string,
  sessionId?: string | null,
) => {
  const { rows } = await db.execute<{ automatic: boolean | null; id: string }>(sql`
    SELECT a.id, a.chat_config -> 'defaultAutomaticRag' AS automatic
    FROM agents a
    JOIN agents_to_sessions x ON a.id = x.agent_id
    JOIN sessions s ON s.id = x.session_id
    WHERE x.user_id = ${userId} AND a.user_id = ${userId} AND s.user_id = ${userId}
      AND ${sessionId && sessionId !== INBOX_SESSION_ID ? sql`s.id = ${sessionId}` : sql`s.slug = ${INBOX_SESSION_ID}`}
    LIMIT 1
  `);
  const agent = rows[0];
  if (agent) return { automatic: agent.automatic ?? true, notebooks: [agent.id] };
};

const reparentTopicMessages = async (
  tx: Transaction,
  userId: string,
  topicId: string,
  messageIds: string[] | undefined,
  container?: Pick<CreateTopicParams, 'groupId' | 'sessionId'>,
) => {
  if (!messageIds?.length) return;

  const conditions = [eq(messages.userId, userId), inArray(messages.id, messageIds)];
  if (container?.groupId) {
    conditions.push(eq(messages.groupId, container.groupId));
  } else {
    conditions.push(
      isNull(messages.groupId),
      container?.sessionId
        ? eq(messages.sessionId, container.sessionId)
        : isNull(messages.sessionId),
    );
  }

  const moved = await tx
    .update(messages)
    .set({ topicId })
    .where(and(...conditions))
    .returning({ id: messages.id });
  if (container?.groupId || !moved.length) return;

  // Only the default chat moves on Save Topic. Keep title, group and thread jobs independent.
  const sessionId = container?.sessionId ?? INBOX_SESSION_ID;
  const previousLane = buildConversationGenerationLane({ sessionId, userId });
  const lane = buildConversationGenerationLane({ sessionId, topicId, userId });
  const ids = moved.map(({ id }) => id);
  const anchor = sql<string>`coalesce(${operations.config}->'imageRetry'->>'messageId', ${operations.userMessageId}, ${operations.assistantMessageId})`;
  const replies = await tx
    .update(operations)
    .set({ lane, topicId })
    .where(
      and(
        eq(operations.userId, userId),
        eq(operations.lane, previousLane),
        isNull(operations.topicId),
        inArray(anchor, ids),
      ),
    )
    .returning({
      assistantMessageId: operations.assistantMessageId,
      id: operations.id,
      kind: operations.kind,
      laneGeneration: operations.laneGeneration,
      status: operations.status,
    });
  if (!replies.length) return;
  await tx
    .update(queue)
    .set({ lane })
    .where(
      and(
        eq(queue.userId, userId),
        eq(queue.lane, previousLane),
        inArray(queue.anchorMessageId, ids),
      ),
    );

  const latest = replies.reduce((a, b) => (a.laneGeneration > b.laneGeneration ? a : b));
  await tx.insert(conversationGenerationEvents).values({
    operationId: latest.id,
    payload: {
      assistantMessageId: latest.assistantMessageId,
      kind: latest.kind,
      lane,
      laneGeneration: latest.laneGeneration,
      previousLane,
      sessionId,
      started: latest.status === 'processing' || latest.status === 'pending',
      topicId,
    },
    revision: 0,
    type: 'queue',
    userId,
  });
};

/** Minimal topic row for assistant memory rollup (all sessions linked to an agent). */
export interface TopicMemoryRollupRow {
  historySummary: string | null;
  id: string;
  sessionId: string | null;
  title: string | null;
  updatedAt: Date;
}

/** Minimal topic row for the scheduled memory dream (previous-day activity window). */
export interface TopicMemoryDreamRow {
  historySummary: string | null;
  id: string;
  lastActivityAt: Date;
  sessionId: string | null;
  title: string | null;
  updatedAt: Date;
}

interface QueryTopicParams {
  containerId?: string | null; // sessionId or groupId
  current?: number;
  pageSize?: number;
}

export class TopicModel {
  private userId: string;
  private db: LobeChatDatabase | Transaction;

  constructor(db: LobeChatDatabase | Transaction, userId: string) {
    this.userId = userId;
    this.db = db;
  }
  // **************** Query *************** //

  query = async ({ current = 0, pageSize = 9999, containerId }: QueryTopicParams = {}) => {
    const offset = current * pageSize;
    return (
      this.db
        .select({
          createdAt: topics.createdAt,
          favorite: topics.favorite,
          historySummary: topics.historySummary,
          id: topics.id,
          lastActivityAt: topics.lastActivityAt,
          metadata: topics.metadata,
          title: topics.title,
          updatedAt: topics.updatedAt,
        })
        .from(topics)
        .where(and(eq(topics.userId, this.userId), this.matchContainer(containerId)))
        // In boolean sorting, false is considered "smaller" than true.
        // So here we use desc to ensure that topics with favorite as true are in front.
        .orderBy(desc(topics.favorite), desc(topics.lastActivityAt))
        .limit(pageSize)
        .offset(offset)
    );
  };

  findById = async (id: string) => {
    return this.db.query.topics.findFirst({
      where: and(eq(topics.id, id), eq(topics.userId, this.userId)),
    });
  };

  findByClientId = async (clientId: string) => {
    return this.db.query.topics.findFirst({
      where: and(eq(topics.clientId, clientId), eq(topics.userId, this.userId)),
    });
  };

  queryAll = async (): Promise<TopicItem[]> => {
    return this.db
      .select()
      .from(topics)
      .orderBy(topics.updatedAt)
      .where(eq(topics.userId, this.userId));
  };

  /**
   * Topics across every session linked to `agentId` (agents_to_sessions), newest first.
   */
  listTopicsForAgentMemoryRollup = async (
    agentId: string,
    limit: number = 150,
  ): Promise<TopicMemoryRollupRow[]> => {
    return this.db
      .select({
        historySummary: topics.historySummary,
        id: topics.id,
        sessionId: topics.sessionId,
        title: topics.title,
        updatedAt: topics.updatedAt,
      })
      .from(topics)
      .innerJoin(
        agentsToSessions,
        and(
          eq(topics.sessionId, agentsToSessions.sessionId),
          eq(agentsToSessions.agentId, agentId),
          eq(agentsToSessions.userId, this.userId),
        ),
      )
      .where(eq(topics.userId, this.userId))
      .orderBy(desc(topics.updatedAt))
      .limit(Math.min(Math.max(limit, 1), 500));
  };

  private dreamActivityJoin = (agentId: string) =>
    and(
      eq(topics.sessionId, agentsToSessions.sessionId),
      eq(agentsToSessions.agentId, agentId),
      eq(agentsToSessions.userId, this.userId),
    );

  private dreamActivityWhere = (activityFrom: Date, activityTo: Date) =>
    and(
      eq(topics.userId, this.userId),
      gte(topics.lastActivityAt, activityFrom),
      lt(topics.lastActivityAt, activityTo),
    );

  /** Count topics linked to `agentId` active in `[activityFrom, activityTo)`. */
  countTopicsForAssistantMemoryDream = async ({
    activityFrom,
    activityTo,
    agentId,
  }: {
    activityFrom: Date;
    activityTo: Date;
    agentId: string;
  }): Promise<number> => {
    const [row] = await this.db
      .select({ count: count() })
      .from(topics)
      .innerJoin(agentsToSessions, this.dreamActivityJoin(agentId))
      .where(this.dreamActivityWhere(activityFrom, activityTo));

    return Number(row?.count ?? 0);
  };

  /**
   * Newest topics linked to `agentId` active in `[activityFrom, activityTo)`, capped for the
   * dream prompt. Topics without a `historySummary` are included — the dream falls back to a
   * recent-message excerpt for them, so a never-compacted topic still feeds the dream.
   */
  listTopicsForAssistantMemoryDream = async ({
    activityFrom,
    activityTo,
    agentId,
    limit = 30,
  }: {
    activityFrom: Date;
    activityTo: Date;
    agentId: string;
    limit?: number;
  }): Promise<TopicMemoryDreamRow[]> => {
    return this.db
      .select({
        historySummary: topics.historySummary,
        id: topics.id,
        lastActivityAt: topics.lastActivityAt,
        sessionId: topics.sessionId,
        title: topics.title,
        updatedAt: topics.updatedAt,
      })
      .from(topics)
      .innerJoin(agentsToSessions, this.dreamActivityJoin(agentId))
      .where(this.dreamActivityWhere(activityFrom, activityTo))
      .orderBy(desc(topics.lastActivityAt))
      .limit(Math.min(Math.max(limit, 1), 100));
  };

  queryByKeyword = async (keyword: string, containerId?: string | null): Promise<TopicItem[]> => {
    if (!keyword) return [];

    const keywordLowerCase = keyword.toLowerCase();

    // 查询标题匹配的主题
    const topicsByTitle = await this.db.query.topics.findMany({
      orderBy: [desc(topics.favorite), desc(topics.lastActivityAt)],
      where: and(
        eq(topics.userId, this.userId),
        this.matchContainer(containerId),
        ilike(topics.title, `%${keywordLowerCase}%`),
      ),
    });

    // 查询消息内容匹配的主题ID
    const topicIdsByMessages = await this.db
      .select({ topicId: messages.topicId })
      .from(messages)
      .innerJoin(topics, eq(messages.topicId, topics.id))
      .where(
        and(
          eq(messages.userId, this.userId),
          ilike(messages.content, `%${keywordLowerCase}%`),
          eq(topics.userId, this.userId),
          this.matchContainer(containerId),
        ),
      )
      .groupBy(messages.topicId);
    // 如果没有通过消息内容找到主题，直接返回标题匹配的主题
    if (topicIdsByMessages.length === 0) {
      return topicsByTitle;
    }

    // 查询通过消息内容找到的主题
    const topicIds = topicIdsByMessages.map((t) => t.topicId);
    const topicsByMessages = await this.db.query.topics.findMany({
      orderBy: [desc(topics.favorite), desc(topics.lastActivityAt)],
      where: and(eq(topics.userId, this.userId), inArray(topics.id, topicIds)),
    });

    // 合并结果并去重
    const allTopics = [...topicsByTitle];
    const existingIds = new Set(topicsByTitle.map((t) => t.id));

    for (const topic of topicsByMessages) {
      if (!existingIds.has(topic.id)) {
        allTopics.push(topic);
      }
    }

    return allTopics.sort((firstTopic, secondTopic) => {
      const favoriteDifference =
        Number(secondTopic.favorite) - Number(firstTopic.favorite);
      if (favoriteDifference !== 0) return favoriteDifference;

      return secondTopic.lastActivityAt.getTime() - firstTopic.lastActivityAt.getTime();
    });
  };

  /**
   * Title and user/assistant message search across every topic this user owns.
   * `queryByKeyword` stays scoped to one session or group.
   */
  searchAccountTopics = async (
    keyword: string,
    filters?: {
      /** `null` is the inbox. Omit the field to search every assistant. */
      containerId?: string | null;
      from?: Date;
      to?: Date;
    },
  ): Promise<AccountTopicSearchHit[]> => {
    const trimmed = keyword.trim();
    const hasContainer = !!filters && Object.hasOwn(filters, 'containerId');
    const hasFilter = hasContainer || !!filters?.from || !!filters?.to;
    if (!trimmed && !hasFilter) return [];
    if (filters?.from && filters.to && filters.from > filters.to) return [];

    const pattern = `%${escapeIlike(trimmed)}%`;
    const scope = and(
      eq(topics.userId, this.userId),
      hasContainer ? this.matchContainer(filters?.containerId) : undefined,
      filters?.from ? gte(topics.lastActivityAt, filters.from) : undefined,
      filters?.to ? lte(topics.lastActivityAt, filters.to) : undefined,
    );

    let rankedIds: string[];
    if (!trimmed) {
      const rows = await this.db
        .select({ id: topics.id })
        .from(topics)
        .where(scope)
        .orderBy(desc(topics.lastActivityAt))
        .limit(ACCOUNT_TOPIC_SEARCH_LIMIT);
      rankedIds = rows.map((row) => row.id);
    } else {
      const titleHits = await this.db
        .select({ id: topics.id, lastActivityAt: topics.lastActivityAt })
        .from(topics)
        .where(and(scope, ilike(topics.title, pattern)));

      const contentHits = await this.db
        .select({ id: topics.id, lastActivityAt: topics.lastActivityAt })
        .from(messages)
        .innerJoin(topics, eq(messages.topicId, topics.id))
        .where(
          and(
            eq(messages.userId, this.userId),
            scope,
            inArray(messages.role, ['user', 'assistant']),
            ilike(messages.content, pattern),
          ),
        )
        .groupBy(topics.id, topics.lastActivityAt);

      const lastActivityById = new Map<string, Date>();
      for (const hit of [...titleHits, ...contentHits]) {
        const current = lastActivityById.get(hit.id);
        if (!current || hit.lastActivityAt > current) {
          lastActivityById.set(hit.id, hit.lastActivityAt);
        }
      }

      rankedIds = [...lastActivityById.entries()]
        .sort(([, first], [, second]) => second.getTime() - first.getTime())
        .slice(0, ACCOUNT_TOPIC_SEARCH_LIMIT)
        .map(([id]) => id);
    }

    if (rankedIds.length === 0) return [];

    const ownedTopic = eq(topics.userId, this.userId);

    const details = await this.db
      .select({
        groupId: topics.groupId,
        groupTitle: chatGroups.title,
        id: topics.id,
        lastActivityAt: topics.lastActivityAt,
        sessionId: topics.sessionId,
        sessionTitle: sessions.title,
        title: topics.title,
      })
      .from(topics)
      .leftJoin(sessions, eq(sessions.id, topics.sessionId))
      .leftJoin(chatGroups, eq(chatGroups.id, topics.groupId))
      .where(and(ownedTopic, inArray(topics.id, rankedIds)));

    const detailById = new Map(details.map((row) => [row.id, row]));
    const snippetRows = trimmed
      ? await this.db
          .selectDistinctOn([messages.topicId], {
            content: messages.content,
            topicId: messages.topicId,
          })
          .from(messages)
          .where(
            and(
              eq(messages.userId, this.userId),
              inArray(messages.topicId, rankedIds),
              inArray(messages.role, ['user', 'assistant']),
              ilike(messages.content, pattern),
            ),
          )
          .orderBy(messages.topicId, asc(messages.messageOrder))
      : [];

    const snippetByTopicId = new Map<string, string>();
    for (const row of snippetRows) {
      if (!row.topicId || !row.content || snippetByTopicId.has(row.topicId)) continue;
      snippetByTopicId.set(row.topicId, row.content);
    }

    return rankedIds.flatMap((id) => {
      const row = detailById.get(id);
      if (!row) return [];

      const matchedContent = snippetByTopicId.get(id);
      return [
        {
          containerId: row.sessionId ?? row.groupId,
          containerTitle: row.sessionTitle ?? row.groupTitle,
          id: row.id,
          lastActivityAt: row.lastActivityAt,
          snippet: matchedContent ? buildTopicSearchSnippet(matchedContent, trimmed) : null,
          title: row.title,
        },
      ];
    });
  };

  count = async (params?: {
    endDate?: string;
    range?: [string, string];
    startDate?: string;
  }): Promise<number> => {
    const result = await this.db
      .select({
        count: count(topics.id),
      })
      .from(topics)
      .where(
        genWhere([
          eq(topics.userId, this.userId),
          params?.range
            ? genRangeWhere(params.range, topics.createdAt, (date) => date.toDate())
            : undefined,
          params?.endDate
            ? genEndDateWhere(params.endDate, topics.createdAt, (date) => date.toDate())
            : undefined,
          params?.startDate
            ? genStartDateWhere(params.startDate, topics.createdAt, (date) => date.toDate())
            : undefined,
        ]),
      );

    return result[0].count;
  };

  rank = async (limit: number = 10): Promise<TopicRankItem[]> => {
    return this.db
      .select({
        count: count(messages.id).as('count'),
        id: topics.id,
        sessionId: topics.sessionId,
        title: topics.title,
      })
      .from(topics)
      .where(and(eq(topics.userId, this.userId)))
      .leftJoin(messages, eq(topics.id, messages.topicId))
      .groupBy(topics.id)
      .orderBy(desc(sql`count`))
      .having(({ count }) => gt(count, 0))
      .limit(limit);
  };

  // **************** Create *************** //

  create = async (
    { messages: messageIds, ...params }: CreateTopicParams,
    id: string = params.id ?? this.genId(),
  ): Promise<TopicItem> => {
    const clientId = params.clientId;

    try {
      return await this.db.transaction(async (tx) => {
        // A cold client can create a topic before it loads the assistant or its notebooks.
        const knowledge =
          !params.groupId && !params.metadata?.knowledge
            ? await getAssistantNotebookScope(tx, this.userId, params.sessionId)
            : undefined;
        const insertData = {
          ...params,
          ...(knowledge && { metadata: { ...params.metadata, knowledge } }),
          ...(clientId ? { clientId } : {}),
          groupId: params.groupId || null,
          id,
          sessionId: params.sessionId || null,
          userId: this.userId,
        };

        const [topic] = await tx.insert(topics).values(insertData).returning();
        await reparentTopicMessages(tx, this.userId, topic.id, messageIds, params);

        return topic;
      });
    } catch (error) {
      if (!isPostgresUniqueViolation(error)) throw error;

      const existing =
        (clientId ? await this.findByClientId(clientId) : null) ??
        (params.id ? await this.findById(id) : null);
      if (!existing) throw error;

      if (!topicMatchesContainer(existing, params)) {
        throw new TopicCreateContainerMismatchError();
      }

      if (messageIds?.length) {
        await this.db.transaction(async (tx) => {
          await reparentTopicMessages(tx, this.userId, existing.id, messageIds, params);
        });
      }

      return existing;
    }
  };

  batchCreate = async (topicParams: (CreateTopicParams & { id?: string })[]) => {
    // 开始一个事务
    return this.db.transaction(async (tx) => {
      // 在 topics 表中批量插入新的 topics
      const createdTopics = await tx
        .insert(topics)
        .values(
          topicParams.map((params) => ({
            favorite: params.favorite,
            groupId: params.sessionId ? null : params.groupId,
            id: params.id || this.genId(),
            sessionId: params.groupId ? null : params.sessionId,
            title: params.title,
            userId: this.userId,
          })),
        )
        .returning();

      // 对每个新创建的 topic,更新关联的 messages 的 topicId
      await Promise.all(
        createdTopics.map(async (topic, index) => {
          const messageIds = topicParams[index].messages;
          if (messageIds && messageIds.length > 0) {
            await tx
              .update(messages)
              .set({ topicId: topic.id })
              .where(and(eq(messages.userId, this.userId), inArray(messages.id, messageIds)));
          }
        }),
      );

      return createdTopics;
    });
  };

  duplicate = async (topicId: string, newTitle?: string) => {
    return this.db.transaction(async (tx) => {
      // find original topic
      const originalTopic = await tx.query.topics.findFirst({
        where: and(eq(topics.id, topicId), eq(topics.userId, this.userId)),
      });

      if (!originalTopic) {
        throw new Error(`Topic with id ${topicId} not found`);
      }

      // copy topic
      const [duplicatedTopic] = await tx
        .insert(topics)
        .values({
          ...originalTopic,
          clientId: null,
          id: this.genId(),
          lastActivityAt: new Date(),
          title: newTitle || originalTopic?.title,
        })
        .returning();

      // 查找与原始 topic 关联的 messages
      const originalMessages = await tx
        .select()
        .from(messages)
        .where(and(eq(messages.topicId, topicId), eq(messages.userId, this.userId)))
        .orderBy(asc(messages.createdAt), asc(messages.messageOrder));

      const duplicatedMessageIdByOriginalId = new Map(
        originalMessages.map(({ id }) => [id, idGenerator('messages')] as const),
      );
      const duplicatedMessageValues = sortMessagesParentFirst(originalMessages).map(
        (originalMessage) => {
          const message = removeMessageOrder(originalMessage);

          return {
            ...message,
            clientId: null,
            id: duplicatedMessageIdByOriginalId.get(message.id)!,
            parentId: message.parentId
              ? duplicatedMessageIdByOriginalId.get(message.parentId) || null
              : null,
            quotaId: message.quotaId
              ? duplicatedMessageIdByOriginalId.get(message.quotaId) || null
              : null,
            topicId: duplicatedTopic.id,
          };
        },
      );
      const insertedMessages = (
        duplicatedMessageValues.length > 0
          ? await tx.insert(messages).values(duplicatedMessageValues).returning()
          : []
      ) as (typeof messages.$inferSelect)[];
      const duplicatedMessages = insertedMessages.map(
        (message) => removeMessageOrder(message) as DBMessageItem,
      );

      return {
        messages: duplicatedMessages,
        topic: duplicatedTopic,
      };
    });
  };

  // **************** Delete *************** //

  /**
   * Delete a session, also delete all messages and topics associated with it.
   */
  delete = async (id: string) => {
    return this.db.delete(topics).where(and(eq(topics.id, id), eq(topics.userId, this.userId)));
  };

  /**
   * Deletes multiple topics based on the sessionId.
   */
  batchDeleteBySessionId = async (sessionId?: string | null) => {
    return this.db
      .delete(topics)
      .where(and(this.matchSession(sessionId), eq(topics.userId, this.userId)));
  };

  /**
   * Deletes multiple topics based on the groupId.
   */
  batchDeleteByGroupId = async (groupId?: string | null) => {
    return this.db
      .delete(topics)
      .where(and(this.matchGroup(groupId), eq(topics.userId, this.userId)));
  };

  /**
   * Deletes multiple topics and all messages associated with them in a transaction.
   */
  batchDelete = async (ids: string[]) => {
    return this.db
      .delete(topics)
      .where(and(inArray(topics.id, ids), eq(topics.userId, this.userId)));
  };

  deleteAll = async () => {
    return this.db.delete(topics).where(eq(topics.userId, this.userId));
  };

  // **************** Update *************** //

  update = async (
    id: string,
    data: Partial<TopicItem>,
    options: { touchActivity?: boolean } = {},
  ) => {
    const shouldTouchActivity = options.touchActivity || data.title !== undefined;
    const lastActivityAt = shouldTouchActivity ? new Date() : data.lastActivityAt;

    return this.db
      .update(topics)
      .set({
        ...data,
        // Compaction and summary writes may carry an older picker snapshot.
        ...(data.metadata && {
          metadata: sql`(${JSON.stringify(data.metadata)}::jsonb - 'skillIds' - 'knowledge') || jsonb_strip_nulls(jsonb_build_object('skillIds', ${topics.metadata}->'skillIds', 'knowledge', ${topics.metadata}->'knowledge'))`,
        }),
        lastActivityAt,
        updatedAt: new Date(),
      })
      .where(and(eq(topics.id, id), eq(topics.userId, this.userId)))
      .returning();
  };

  // **************** Helper *************** //

  private genId = () => idGenerator('topics');

  private matchSession = (sessionId?: string | null) =>
    sessionId ? eq(topics.sessionId, sessionId) : isNull(topics.sessionId);

  private matchGroup = (groupId?: string | null) =>
    groupId ? eq(topics.groupId, groupId) : isNull(topics.groupId);

  private matchContainer = (containerId?: string | null) => {
    if (containerId) return or(eq(topics.sessionId, containerId), eq(topics.groupId, containerId));
    // If neither is provided, match topics with no session or group
    return and(isNull(topics.sessionId), isNull(topics.groupId));
  };
}
