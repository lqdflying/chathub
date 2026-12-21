import type { UIChatMessage } from '@lobechat/types';
import type { StoreApi } from 'zustand/vanilla';

import { type AccountMutationSnapshot, isAccountMutationCurrent } from '@/store/accountMutation';
import type { ChatStore } from '@/store/chat/store';
import { resolveConversationClearGeneration } from '@/store/chat/utils/conversationClearGeneration';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { useUserStore } from '@/store/user';
import { KnowledgeIdentifier } from '@/tools/knowledge/model';
import { TopicHistoryIdentifier } from '@/tools/topicHistory';

type Store = Pick<StoreApi<ChatStore>, 'getState' | 'subscribe'>;

interface PendingResult {
  assistantId: string;
  content: string;
  generation: number;
  groupReplyId?: string;
  mapKey: string;
  operationId?: string;
  sessionId: string;
  threadId?: string | null;
  topicId?: string | null;
}

// Keep raw bodies outside Zustand, devtools and persisted UI state.
export const MAX_PENDING_TOPIC_HISTORY_RESULTS = 64;
// The bound hook and the slice API share getState but are different objects.
const buffers = new WeakMap<
  Store['getState'],
  { dispose: () => void; results: Map<string, PendingResult> }
>();

const matchesTool = (row: UIChatMessage, result: PendingResult) =>
  row.role === 'tool' &&
  (row.plugin?.identifier === TopicHistoryIdentifier ||
    row.plugin?.identifier === KnowledgeIdentifier) &&
  row.parentId === result.assistantId &&
  (row.threadId ?? null) === (result.threadId ?? null);

const watchPending = (store: Store, account: AccountMutationSnapshot) => {
  const results = new Map<string, PendingResult>();
  const subscriptions: (() => void)[] = [];
  const dispose = () => {
    results.clear();
    buffers.delete(store.getState);
    for (const unsubscribe of subscriptions) unsubscribe();
  };
  subscriptions.push(
    useUserStore.subscribe((user) => {
      if (!isAccountMutationCurrent(user, account)) dispose();
    }),
    store.subscribe((state, previous) => {
      if (state.conversationClearGeneration !== previous.conversationClearGeneration) {
        dispose();
        return;
      }
      if (
        state.conversationScopedClearGenerations === previous.conversationScopedClearGenerations &&
        state.messagesMap === previous.messagesMap
      )
        return;
      for (const [id, result] of results) {
        const { generation, mapKey, sessionId, threadId, topicId } = result;
        const rows = state.messagesMap[mapKey];
        if (
          resolveConversationClearGeneration(state, sessionId, topicId, threadId) !== generation ||
          (rows !== previous.messagesMap[mapKey] &&
            !rows?.some((row) => row.id === id && matchesTool(row, result)))
        )
          results.delete(id);
      }
      if (!results.size) dispose();
    }),
  );
  buffers.set(store.getState, { dispose, results });
  return results;
};

export const beginTopicHistoryRead = (
  store: Store,
  account: AccountMutationSnapshot,
  resource?: { message: UIChatMessage; sessionId?: string; topicId?: string | null },
) => {
  if (!resource?.sessionId || !resource.message.parentId) return;
  const { sessionId, topicId } = resource;
  const { id, parentId: assistantId, threadId } = resource.message;
  const mapKey = messageMapKey(sessionId, topicId);
  const generation = resolveConversationClearGeneration(
    store.getState(),
    sessionId,
    topicId,
    threadId,
  );
  const previous = buffers.get(store.getState);
  if (previous?.results.delete(id) && !previous.results.size) previous.dispose();

  return (content: string) => {
    const state = store.getState();
    const result = { assistantId, content, generation, mapKey, sessionId, threadId, topicId };
    if (
      !isAccountMutationCurrent(useUserStore.getState(), account) ||
      resolveConversationClearGeneration(state, sessionId, topicId, threadId) !== generation ||
      !state.messagesMap[mapKey]?.some((row) => row.id === id && matchesTool(row, result))
    )
      return;

    const results = buffers.get(store.getState)?.results ?? watchPending(store, account);
    results.set(id, result);
    if (results.size > MAX_PENDING_TOPIC_HISTORY_RESULTS) {
      results.delete(results.keys().next().value!);
    }
  };
};

export const consumeCompletedTopicHistory = (store: Store, operationId: string) => {
  const buffer = buffers.get(store.getState);
  if (!buffer) return;
  for (const [id, result] of buffer.results) {
    if (result.operationId === operationId) buffer.results.delete(id);
  }
  if (!buffer.results.size) buffer.dispose();
};

export const prepareTopicHistoryContinuation = (
  store: Store,
  chats: UIChatMessage[],
  mapKey: string,
  assistantId?: string | null,
) => {
  const buffer = buffers.get(store.getState);
  if (!buffer || !assistantId) return;
  const { results } = buffer;
  const used = new Map<string, PendingResult>();
  const messages = chats.map((row) => {
    const result = results.get(row.id);
    if (
      !result ||
      result.mapKey !== mapKey ||
      (result.assistantId !== assistantId && result.groupReplyId !== assistantId) ||
      !matchesTool(row, result)
    )
      return row;
    used.set(row.id, result);
    return { ...row, content: result.content };
  });
  if (!used.size) return;
  return {
    consume() {
      for (const [id, result] of used) {
        if (results.get(id) === result) results.delete(id);
      }
      if (!results.size && buffers.get(store.getState) === buffer) buffer.dispose();
    },
    messages,
    trackGroupReply(id: string) {
      // A failed or partial group reply becomes the last turn seen on retry.
      for (const result of used.values()) result.groupReplyId = id;
    },
    trackOperation(id: string) {
      for (const result of used.values()) result.operationId = id;
    },
  };
};
