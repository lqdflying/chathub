import { THREAD_DRAFT_ID } from '@lobechat/const';
import { ThreadItem, type ThreadType, UIChatMessage } from '@lobechat/types';

import { useAgentStore } from '@/store/agent';
import { agentChatConfigSelectors } from '@/store/agent/selectors';
import type { ChatStoreState } from '@/store/chat';
import { chatHelpers } from '@/store/chat/helpers';

import { chatSelectors } from '../../message/selectors';
import { genMessage } from './util';

const currentTopicThreads = (s: ChatStoreState) => {
  if (!s.activeTopicId) return [];

  return s.threadMaps[s.activeTopicId] || [];
};

const currentPortalThread = (s: ChatStoreState): ThreadItem | undefined => {
  if (!s.portalThreadId) return undefined;

  const threads = currentTopicThreads(s);

  return threads.find((t) => t.id === s.portalThreadId);
};

const threadStartMessageId = (s: ChatStoreState) => s.threadStartMessageId;

const threadSourceMessageId = (s: ChatStoreState) => {
  if (s.startToForkThread) return threadStartMessageId(s);

  const portalThread = currentPortalThread(s);
  return portalThread?.sourceMessageId;
};

const getTheadParentMessages = (s: ChatStoreState, data: UIChatMessage[]) => {
  if (s.startToForkThread) {
    const startMessageId = threadStartMessageId(s)!;

    // 存在 threadId 的消息是子消息，在创建付消息时需要忽略
    const messages = data.filter((m) => !m.threadId);
    return genMessage(messages, startMessageId, s.newThreadMode);
  }

  const portalThread = currentPortalThread(s);
  return genMessage(data, portalThread?.sourceMessageId, portalThread?.type);
};

const portalDisplayChildChatsByThreadId =
  (id?: string) =>
  (s: ChatStoreState): UIChatMessage[] =>
    chatSelectors.activeBaseChatsWithoutTool(s).filter((m) => !!id && m.threadId === id);

const getPortalDisplayRows = (s: ChatStoreState, messages: UIChatMessage[]) => {
  const visible = messages.filter((m) => m.role !== 'tool');
  const parents = getTheadParentMessages(s, visible);
  const draft = messages.find((m) => m.threadId === THREAD_DRAFT_ID);
  const children = visible.filter((m) => !!s.portalThreadId && m.threadId === s.portalThreadId);

  return draft ? [...parents, draft, ...children] : [...parents, ...children];
};

interface PortalSelection {
  aiChats: UIChatMessage[];
  displayIds: string[];
  forking: boolean;
  mode?: ThreadType;
  sourceId?: string;
  sourceIndex: number;
  threadId?: string;
}

// Keep only the last portal selection for each immutable transcript. A thread
// switch or a change to the fork preview need not replace the transcript.
const portalSelections = new WeakMap<UIChatMessage[], PortalSelection>();

const getPortalSelection = (s: ChatStoreState): PortalSelection => {
  const messages = chatSelectors.activeRawChats(s);
  const thread = currentPortalThread(s);
  const forking = !!s.startToForkThread;
  const sourceId = forking ? s.threadStartMessageId : thread?.sourceMessageId;
  const mode = forking ? s.newThreadMode : thread?.type;
  const threadId = s.portalThreadId;
  const cached = portalSelections.get(messages);
  if (
    cached &&
    cached.threadId === threadId &&
    cached.forking === forking &&
    cached.sourceId === sourceId &&
    cached.mode === mode
  ) {
    return cached;
  }

  const parents = getTheadParentMessages(s, messages);
  const children = messages.filter((m) => !!threadId && m.threadId === threadId);
  const displayIds = getPortalDisplayRows(s, messages).map((m) => m.id);
  const selection = {
    aiChats: [...parents, ...children],
    displayIds,
    forking,
    mode,
    sourceId,
    sourceIndex: sourceId ? displayIds.indexOf(sourceId) : -1,
    threadId,
  };
  portalSelections.set(messages, selection);
  return selection;
};

const portalDisplayChats = (s: ChatStoreState) =>
  getPortalDisplayRows(s, chatSelectors.activeBaseChats(s));

const portalDisplayChatsLength = (s: ChatStoreState) => getPortalSelection(s).displayIds.length;

const portalDisplayChatsString = (s: ChatStoreState) =>
  portalDisplayChats(s)
    .map((m) => m.content)
    .join('');

const portalDisplayChatIDs = (s: ChatStoreState) => getPortalSelection(s).displayIds;

const portalAIParentMessages = (s: ChatStoreState): UIChatMessage[] => {
  const data = chatSelectors.activeBaseChats(s);

  return getTheadParentMessages(s, data);
};

const portalAIChildChatsByThreadId =
  (id?: string) =>
  (s: ChatStoreState): UIChatMessage[] => {
    // skip tool message
    const data = chatSelectors.activeBaseChats(s);

    return data.filter((m) => !!id && m.threadId === id);
  };

const portalAIChats = (s: ChatStoreState) => {
  const parentMessages = portalAIParentMessages(s);
  const afterMessages = portalAIChildChatsByThreadId(s.portalThreadId)(s);

  return [...parentMessages, ...afterMessages].filter(Boolean) as UIChatMessage[];
};

/** Same membership as `portalAIChats`, without cloning `meta`. */
const portalAIChatsRaw = (s: ChatStoreState) => getPortalSelection(s).aiChats;

const portalAIChatsWithHistoryConfig = (s: ChatStoreState) => {
  const parentMessages = portalAIParentMessages(s);
  const afterMessages = portalAIChildChatsByThreadId(s.portalThreadId)(s);

  const messages = [...parentMessages, ...afterMessages].filter(Boolean) as UIChatMessage[];

  const enableHistoryCount = agentChatConfigSelectors.enableHistoryCount(useAgentStore.getState());
  const historyCount = agentChatConfigSelectors.historyCount(useAgentStore.getState());

  return chatHelpers.getSlicedMessages(messages, {
    enableHistoryCount,
    historyCount,
  });
};

const threadSourceMessageIndex = (s: ChatStoreState) => getPortalSelection(s).sourceIndex;

const getThreadsByTopic = (topicId?: string) => (s: ChatStoreState) => {
  if (!topicId) return;

  return s.threadMaps[topicId];
};

const getFirstThreadBySourceMsgId = (id: string) => (s: ChatStoreState) => {
  const threads = currentTopicThreads(s);

  return threads.find((t) => t.sourceMessageId === id);
};

const getThreadsBySourceMsgId = (id: string) => (s: ChatStoreState) => {
  const threads = currentTopicThreads(s);

  return threads.filter((t) => t.sourceMessageId === id);
};

const hasThreadBySourceMsgId = (id: string) => (s: ChatStoreState) => {
  const threads = currentTopicThreads(s);

  return threads.some((t) => t.sourceMessageId === id);
};

const isThreadAIGenerating = (s: ChatStoreState) =>
  s.chatLoadingIds.some((id) => portalDisplayChatIDs(s).includes(id));

const isInRAGFlow = (s: ChatStoreState) =>
  s.messageRAGLoadingIds.some((id) => portalDisplayChatIDs(s).includes(id));
const isCreatingMessage = (s: ChatStoreState) => s.isCreatingThreadMessage;
const isHasMessageLoading = (s: ChatStoreState) =>
  s.messageLoadingIds.some((id) => portalDisplayChatIDs(s).includes(id));

/**
 * this function is used to determine whether the send button should be disabled
 */
const isSendButtonDisabledByMessage = (s: ChatStoreState) =>
  // 1. when there is message loading
  isHasMessageLoading(s) ||
  // 2. when is creating the topic
  s.isCreatingThread ||
  // 3. when is creating the message
  isCreatingMessage(s) ||
  // 4. when the message is in RAG flow
  isInRAGFlow(s);

export const threadSelectors = {
  currentPortalThread,
  currentTopicThreads,
  getFirstThreadBySourceMsgId,
  getThreadsBySourceMsgId,
  getThreadsByTopic,
  hasThreadBySourceMsgId,
  isSendButtonDisabledByMessage,
  isThreadAIGenerating,
  portalAIChats,
  portalAIChatsRaw,
  portalAIChatsWithHistoryConfig,
  portalDisplayChatIDs,
  portalDisplayChats,
  portalDisplayChatsLength,
  portalDisplayChatsString,
  portalDisplayChildChatsByThreadId,
  threadSourceMessageId,
  threadSourceMessageIndex,
  threadStartMessageId,
};
