import { INBOX_SESSION_ID } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';
import { and, asc, desc, eq, ilike, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { TopicModel } from '@/database/models/topic';
import { messagePlugins, messages } from '@/database/schemas';

import { listTopicFiles, readTopicFile } from './files';

const id = z.string().trim().min(1).max(255);
const query = z.string().trim().min(1).max(512);
const cursor = z
  .string()
  .regex(/^\d{1,9}$/)
  .optional();
const messageCursor = z
  .string()
  .regex(/^\d{1,9}(:\d{1,9})?$/)
  .optional();
const date = z.string().date().optional();
const topic = z.object({ topicId: id });
const requestSchema = z.discriminatedUnion('apiName', [
  z.object({
    apiName: z.literal('searchTopics'),
    args: z
      .object({ assistantId: id.optional(), from: date, query: query.optional(), to: date })
      .strict(),
  }),
  z.object({ apiName: z.literal('getTopicSummary'), args: topic.strict() }),
  z.object({
    apiName: z.literal('searchTopicMessages'),
    args: topic.extend({ cursor, query }).strict(),
  }),
  z.object({
    apiName: z.literal('readTopic'),
    args: topic.extend({ cursor: messageCursor, messageId: id.optional() }).strict(),
  }),
  z.object({ apiName: z.literal('listTopicFiles'), args: topic.extend({ cursor }).strict() }),
  z.object({
    apiName: z.literal('readTopicFile'),
    args: topic
      .extend({ cursor, encoding: z.enum(['text', 'base64']).default('text'), fileId: id })
      .strict(),
  }),
]);

const PAGE_ROWS = 40;
const TEXT_BUDGET = 12_000;

const readMessages = async (
  db: LobeChatDatabase,
  userId: string,
  args: { cursor?: string; messageId?: string; query?: string; topicId: string },
) => {
  const [start, part = 0] = (args.cursor ?? '0').split(':').map(Number);
  const pattern = args.query?.replace(/[\\%_]/g, (value) => '\\' + value);
  const rows = await db
    .select({
      agentId: messages.agentId,
      // Previous tool outputs can contain hidden data or another history read.
      content: sql<string>`case when ${messages.role} = 'tool' then '' else coalesce(${messages.content}, '') end`,
      createdAt: messages.createdAt,
      id: messages.id,
      model: messages.model,
      parentId: messages.parentId,
      role: messages.role,
      threadId: messages.threadId,
      toolName: messagePlugins.apiName,
    })
    .from(messages)
    .leftJoin(
      messagePlugins,
      and(eq(messagePlugins.id, messages.id), eq(messagePlugins.userId, userId)),
    )
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.topicId, args.topicId),
        inArray(
          messages.role,
          pattern ? ['user', 'assistant'] : ['user', 'assistant', 'tool', 'group', 'supervisor'],
        ),
        args.messageId ? eq(messages.id, args.messageId) : undefined,
        pattern ? ilike(messages.content, `%${pattern}%`) : undefined,
      ),
    )
    .orderBy(asc(messages.createdAt), asc(messages.messageOrder))
    .offset(start)
    .limit(PAGE_ROWS + 1);

  if (args.messageId && !rows.length) return { error: 'Message not found in this topic.' };
  const page = [];
  let remaining = TEXT_BUDGET;
  for (const [index, row] of rows.entries()) {
    if (index === PAGE_ROWS || remaining < 512) {
      return { messages: page, nextCursor: String(start + index) };
    }
    if (args.query) {
      const { content, ...source } = row;
      const match = Math.max(0, content.toLowerCase().indexOf(args.query.toLowerCase()));
      const left = Math.max(0, match - 120);
      const excerpt = content.slice(left, match + args.query.length + 120);
      page.push({ ...source, excerpt });
      remaining -= excerpt.length;
      continue;
    }

    // The cursor includes a character position when a single message spans pages.
    const offset = index === 0 ? part : 0;
    let end = Math.min(row.content.length, offset + remaining);
    if (end < row.content.length && /[\uD800-\uDBFF]/.test(row.content[end - 1])) end--;
    const content = row.content.slice(offset, end);
    page.push({ ...row, content, offset });
    if (end < row.content.length) {
      return { messages: page, nextCursor: `${start + index}:${end}` };
    }
    remaining -= content.length;
  }
  return { messages: page };
};

export const runTopicHistoryTool = async (
  db: LobeChatDatabase,
  userId: string,
  input: { apiName: string; args: unknown; currentTopicId?: string | null },
): Promise<Record<string, unknown>> => {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { error: 'Invalid Topic History action or arguments.' };
  const request = parsed.data;
  const model = new TopicModel(db, userId);
  if (request.apiName === 'searchTopics') {
    const { assistantId, from, query, to } = request.args;
    if (!assistantId && !from && !query && !to)
      return { error: 'Supply a search phrase or filter.' };
    if (from && to && from > to)
      return { error: 'The start date must precede or equal the end date.' };
    const hits = await model.searchAccountTopics(query ?? '', {
      ...(assistantId
        ? { containerId: assistantId === INBOX_SESSION_ID ? null : assistantId }
        : {}),
      from: from ? new Date(from) : undefined,
      to: to ? new Date(to + 'T23:59:59.999Z') : undefined,
    });
    return {
      topics: hits
        .filter((hit) => hit.id !== input.currentTopicId)
        .map((hit) => ({
          assistantId: hit.containerId ?? INBOX_SESSION_ID,
          assistantTitle: hit.containerTitle,
          lastActivityAt: hit.lastActivityAt,
          snippet: hit.snippet,
          title: hit.title,
          topicId: hit.id,
        })),
    };
  }

  const { topicId } = request.args;
  if (topicId === input.currentTopicId) return { error: 'Choose a different topic.' };
  const owned = await model.findById(topicId);
  if (!owned) return { error: 'Topic not found.' };
  const source = { title: owned.title, topicId };
  switch (request.apiName) {
    case 'getTopicSummary': {
      const recent = await db
        .select({
          excerpt: sql<string>`left(${messages.content}, 800)`,
          id: messages.id,
          role: messages.role,
        })
        .from(messages)
        .where(
          and(
            eq(messages.userId, userId),
            eq(messages.topicId, topicId),
            isNull(messages.threadId),
            inArray(messages.role, ['user', 'assistant']),
          ),
        )
        .orderBy(desc(messages.createdAt), desc(messages.messageOrder))
        .limit(5);
      const summary = owned.historySummary ?? '';
      return {
        ...source,
        recent: recent.reverse(),
        summary: summary.slice(0, 8000),
        summaryTruncated: summary.length > 8000,
      };
    }
    case 'readTopic':
    case 'searchTopicMessages':
      return { ...source, ...(await readMessages(db, userId, request.args)) };
    case 'listTopicFiles':
      return { ...source, ...(await listTopicFiles(db, userId, topicId, request.args.cursor)) };
    case 'readTopicFile':
      return { ...source, ...(await readTopicFile(db, userId, request.args)) };
  }
};
