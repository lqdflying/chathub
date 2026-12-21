import type { UIChatMessage } from '@lobechat/types';

import { KnowledgeIdentifier } from '@/tools/knowledge/model';
import { TopicHistoryIdentifier } from '@/tools/topicHistory';

// Local downloads and stored files share the same allowlist of chat-visible fields.
export const buildTopicExport = (id: string | null, title: string, rows: UIChatMessage[]) => {
  const messages = rows.map((row) => ({
    id: row.id,
    role: row.role,
    content:
      row.role === 'tool' &&
      (row.plugin?.identifier === TopicHistoryIdentifier ||
        row.plugin?.identifier === KnowledgeIdentifier)
        ? ''
        : row.content,
    createdAt: row.createdAt,
    parentId: row.parentId,
    threadId: row.threadId,
    agentId: row.agentId,
    model: row.extra?.fromModel,
    provider: row.extra?.fromProvider,
    toolCallId: row.tool_call_id,
    tools: row.tools?.map(({ apiName, id, identifier }) => ({ apiName, id, identifier })),
  }));
  const name = title
    ?.replaceAll(/[^\p{L}\p{N} _-]+/gu, '-')
    .trim()
    .slice(0, 64);
  return {
    data: { topic: { id, title }, messages },
    filename: `chathub-${name || 'topic'}.json`,
  };
};
