import { ChatFileItem, type ConversationGenerationKind, UIChatMessage } from '@lobechat/types';

import { DEFAULT_USER_AVATAR } from '@/const/meta';
import { INBOX_SESSION_ID } from '@/const/session';
import { selectMessagesForContext } from '@/helpers/contextCompaction';
import { createConversationMessageRevision } from '@/helpers/conversationMessageRevision';
import { getModelContextWindowTokens } from '@/helpers/modelContextWindowTokens';
import { useAgentStore } from '@/store/agent';
import { agentChatConfigSelectors, agentSelectors } from '@/store/agent/selectors';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { useSessionStore } from '@/store/session';
import { sessionMetaSelectors } from '@/store/session/selectors';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import { chatHelpers } from '../../helpers';
import type { ChatStoreState } from '../../initialState';
import { isDeferredBrowserTopicBusy } from '../topic/selectors';

const EMPTY_CHATS: UIChatMessage[] = [];

const getMeta = (message: UIChatMessage) => {
  switch (message.role) {
    case 'user': {
      return {
        avatar: userProfileSelectors.userAvatar(useUserStore.getState()) || DEFAULT_USER_AVATAR,
      };
    }

    case 'system': {
      return message.meta;
    }

    default: {
      // For group chat, get meta from agent session
      if (message.groupId && message.agentId) {
        return sessionMetaSelectors.getAgentMetaByAgentId(message.agentId)(
          useSessionStore.getState(),
        );
      }

      // Otherwise, use the current session's agent meta for single agent chat
      return sessionMetaSelectors.currentAgentMeta(useSessionStore.getState());
    }
  }
};

const getBaseChatsByKey =
  (key: string) =>
  (s: ChatStoreState): UIChatMessage[] => {
    const messages = s.messagesMap[key] || EMPTY_CHATS;

    // The session and user are constant for this read, even in a long transcript.
    let userMeta: UIChatMessage['meta'] | undefined;
    let agentMeta: UIChatMessage['meta'] | undefined;
    return messages.map((message) => {
      if (message.role === 'user') {
        userMeta ??= getMeta(message);
        return { ...message, meta: { ...userMeta } };
      }
      if (message.role === 'system' || (message.groupId && message.agentId)) {
        return { ...message, meta: getMeta(message) };
      }

      agentMeta ??= getMeta(message);
      return { ...message, meta: { ...agentMeta } };
    });
  };

const currentChatKey = (s: ChatStoreState) => messageMapKey(s.activeId, s.activeTopicId);

const activeRawChats = (s: ChatStoreState): UIChatMessage[] => {
  if (!s.activeId) return EMPTY_CHATS;

  return s.messagesMap[currentChatKey(s)] || EMPTY_CHATS;
};

/**
 * Current active raw message list, include thread messages
 */
const activeBaseChats = (s: ChatStoreState): UIChatMessage[] => {
  if (!s.activeId) return [];

  return getBaseChatsByKey(currentChatKey(s))(s);
};

/**
 * 排除掉所有 tool 消息，在展示时需要使用
 */
const activeBaseChatsWithoutTool = (s: ChatStoreState) => {
  const messages = activeBaseChats(s);

  return messages.filter((m) => m.role !== 'tool');
};

const getChatsWithThread = (s: ChatStoreState, messages: UIChatMessage[]) => {
  // 如果没有 activeThreadId，则返回所有的主消息
  if (!s.activeThreadId) return messages.filter((m) => !m.threadId);

  const thread = s.threadMaps[s.activeTopicId!]?.find((t) => t.id === s.activeThreadId);

  if (!thread) return messages.filter((m) => !m.threadId);

  const sourceIndex = messages.findIndex((m) => m.id === thread.sourceMessageId);
  const sliced = messages.slice(0, sourceIndex + 1);

  return [...sliced, ...messages.filter((m) => m.threadId === s.activeThreadId)];
};

// ============= Main Display Chats ========== //
// =========================================== //
const mainDisplayChats = (s: ChatStoreState): UIChatMessage[] => {
  const displayChats = activeBaseChatsWithoutTool(s);

  return getChatsWithThread(s, displayChats);
};

const mainDisplayChatIDs = (s: ChatStoreState) => {
  const displayChats = getChatsWithThread(
    s,
    activeRawChats(s).filter((message) => message.role !== 'tool'),
  );

  return displayChats.map((message) => message.id);
};

const mainAIChats = (s: ChatStoreState): UIChatMessage[] => {
  const messages = activeBaseChats(s);

  return getChatsWithThread(s, messages);
};

/** Same membership as `mainAIChats`, without cloning `meta`. */
const mainAIChatsRaw = (s: ChatStoreState): UIChatMessage[] =>
  getChatsWithThread(s, activeRawChats(s));

const mainTopicAIChats = (s: ChatStoreState): UIChatMessage[] =>
  activeBaseChats(s).filter((message) => !message.threadId);

const conversationAIChats =
  (sessionId: string, topicId?: string | null, threadId?: string | null) =>
  (s: ChatStoreState): UIChatMessage[] => {
    const messages = getBaseChatsByKey(messageMapKey(sessionId, topicId))(s);
    if (threadId) return messages.filter((message) => message.threadId === threadId);
    return messages.filter((message) => !message.threadId);
  };

const mainAIChatsWithHistoryConfig = (s: ChatStoreState): UIChatMessage[] => {
  const chats = mainAIChats(s);
  const agentState = useAgentStore.getState();
  const enableHistoryCount = agentChatConfigSelectors.enableHistoryCount(agentState);
  const enableCompressHistory =
    agentChatConfigSelectors.currentChatConfig(agentState).enableCompressHistory;
  const historyCount = agentChatConfigSelectors.historyCount(agentState);
  const model = agentSelectors.currentAgentModel(agentState) as string;
  const provider = agentSelectors.currentAgentModelProvider(agentState) as string;
  const cursorId =
    s.activeSessionType === 'group' ||
    !!s.activeThreadId ||
    !!s.portalThreadId ||
    !enableCompressHistory
      ? undefined
      : s.topicMaps[s.activeId]?.find(({ id }) => id === s.activeTopicId)?.metadata
          ?.historySummaryLastMessageId;

  return selectMessagesForContext({
    cursorId,
    enableHistoryCount,
    historyCount,
    maxTokens: getModelContextWindowTokens(model, provider),
    messages: chats,
  });
};

const mainAIChatsMessageString = (s: ChatStoreState): string => {
  const chats = mainAIChatsWithHistoryConfig(s);
  return chats.map((m) => m.content).join('');
};

const mainAILatestMessageReasoningContent = (s: ChatStoreState) =>
  mainAIChats(s).at(-1)?.reasoning?.content;

/**
 * Cheap follow-output / group-token fingerprint. Does not clone rows or join
 * bodies — length + updatedAt + last reasoning length is enough to know the
 * tail grew while generating.
 */
const mainAIFollowOutputRevision = (s: ChatStoreState): string => {
  const chats = getChatsWithThread(s, activeRawChats(s));
  const last = chats.at(-1);
  const reasoningLength =
    typeof last?.reasoning?.content === 'string' ? last.reasoning.content.length : 0;

  return `${createConversationMessageRevision(chats)}|r:${reasoningLength}`;
};

const hasLoadingIdOnDisplay = (loadingIds: string[], s: ChatStoreState): boolean => {
  if (loadingIds.length === 0) return false;

  const loading = new Set(loadingIds);
  const displayed = getChatsWithThread(
    s,
    activeRawChats(s).filter((message) => message.role !== 'tool'),
  );

  return displayed.some((message) => loading.has(message.id));
};

const currentToolMessages = (s: ChatStoreState) => {
  const messages = activeBaseChats(s);

  return messages.filter((m) => m.role === 'tool');
};

const currentUserMessages = (s: ChatStoreState) => {
  const messages = activeBaseChats(s);

  return messages.filter((m) => m.role === 'user');
};

const currentUserFiles = (s: ChatStoreState) => {
  const userMessages = currentUserMessages(s);

  return userMessages
    .filter((m) => m.fileList && m.fileList?.length > 0)
    .flatMap((m) => m.fileList)
    .filter(Boolean) as ChatFileItem[];
};

const showInboxWelcome = (s: ChatStoreState): boolean => {
  const isInbox = s.activeId === INBOX_SESSION_ID;
  if (!isInbox) return false;

  const data = activeBaseChats(s);
  return data.length === 0;
};

const getRawMessageById = (id: string) => (s: ChatStoreState) =>
  chatHelpers.getMessageById(activeRawChats(s), id);

const getMessageById = (id: string) => (s: ChatStoreState) => {
  const raw = getRawMessageById(id)(s);
  if (!raw) return undefined;

  return { ...raw, meta: getMeta(raw) };
};

const countMessagesByThreadId = (id: string) => (s: ChatStoreState) =>
  activeRawChats(s).filter((m) => m.threadId === id).length;

const getMessageByToolCallId = (id: string) => (s: ChatStoreState) =>
  activeRawChats(s).find((m) => m.tool_call_id === id);
const getTraceIdByMessageId = (id: string) => (s: ChatStoreState) => getMessageById(id)(s)?.traceId;

const latestMessage = (s: ChatStoreState) => activeBaseChats(s).at(-1);

const currentChatLoadingState = (s: ChatStoreState) => !s.messagesInit;

const isCurrentChatLoaded = (s: ChatStoreState) => !!s.messagesMap[currentChatKey(s)];

const isMessageEditing = (id: string) => (s: ChatStoreState) => s.messageEditingIds.includes(id);
const isMessageLoading = (id: string) => (s: ChatStoreState) => s.messageLoadingIds.includes(id);

const isMessageGenerating = (id: string) => (s: ChatStoreState) => s.chatLoadingIds.includes(id);
const isMessageAwaitingServerGeneration = (id: string) => (s: ChatStoreState) => {
  if (s.chatLoadingIds.includes(id)) return true;
  return Object.values(s.serverGenerationOperations).some((operations) =>
    Object.values(operations).some((operation) => operation.assistantMessageId === id),
  );
};
const isMessageInRAGFlow = (id: string) => (s: ChatStoreState) =>
  s.messageRAGLoadingIds.includes(id);
const isMessageInChatReasoning = (id: string) => (s: ChatStoreState) =>
  s.reasoningLoadingIds.includes(id);

const isPluginApiInvoking = (id: string) => (s: ChatStoreState) =>
  s.pluginApiLoadingIds.includes(id);

const isToolCallStreaming = (id: string, index: number) => (s: ChatStoreState) => {
  const isLoading = s.toolCallingStreamIds[id];

  if (!isLoading) return false;

  return isLoading[index];
};

const isInToolsCalling = (id: string, index: number) => (s: ChatStoreState) => {
  const isStreamingToolsCalling = isToolCallStreaming(id, index)(s);

  const isInvokingPluginApi = s.messageInToolsCallingIds.includes(id);

  return isStreamingToolsCalling || isInvokingPluginApi;
};

const isToolApiNameShining =
  (messageId: string, index: number, toolCallId: string) => (s: ChatStoreState) => {
    const toolMessageId = getMessageByToolCallId(toolCallId)(s)?.id;
    const isStreaming = isToolCallStreaming(messageId, index)(s);
    const isPluginInvoking = !toolMessageId ? true : isPluginApiInvoking(toolMessageId)(s);

    return isStreaming || isPluginInvoking;
  };

const isAIGenerating = (s: ChatStoreState) => hasLoadingIdOnDisplay(s.chatLoadingIds, s);

/**
 * Durable jobs that belong to the reply itself. Topic title, translation, TTS,
 * and memory compaction keep their own indicators and must not turn Send into Stop.
 */
const SEND_BUTTON_DURABLE_KINDS = new Set<ConversationGenerationKind>([
  'chat',
  'continue',
  'regenerate',
  'group_agent',
  'rag',
]);

const activeConversationMapKey = (s: ChatStoreState) => messageMapKey(s.activeId, s.activeTopicId);

/**
 * Lane owned by the workspace composer. The portal has its own composer and
 * Stop action, so an open portal must not hide or occupy this button.
 */
const workspaceSendThreadId = (s: ChatStoreState): string | null => s.activeThreadId ?? null;

/**
 * Messages whose in-flight work this send button can stop. The main lane is
 * messages with no thread. A selected thread also keeps the main prefix up to
 * its source message, matching the thread transcript.
 */
const visibleSendLaneMessages = (s: ChatStoreState): UIChatMessage[] => {
  const messages = s.messagesMap[activeConversationMapKey(s)] || [];
  const threadId = workspaceSendThreadId(s);
  if (!threadId) return messages.filter((message) => !message.threadId);

  const thread = s.threadMaps[s.activeTopicId!]?.find((item) => item.id === threadId);
  if (!thread) return messages.filter((message) => !message.threadId);

  const sourceIndex = messages.findIndex((message) => message.id === thread.sourceMessageId);
  return [
    ...messages.slice(0, sourceIndex + 1),
    ...messages.filter((message) => message.threadId === threadId),
  ];
};

const visibleLaneHasMessageIn = (s: ChatStoreState, ids: readonly string[]): boolean => {
  if (!s.activeId || ids.length === 0) return false;

  const idSet = new Set(ids);
  return visibleSendLaneMessages(s).some((message) => idSet.has(message.id));
};

const visibleLaneHasToolStream = (s: ChatStoreState): boolean => {
  if (!s.activeId) return false;

  return visibleSendLaneMessages(s).some((message) => {
    const flags = s.toolCallingStreamIds?.[message.id];
    return Array.isArray(flags) && flags.some(Boolean);
  });
};

const hasSendButtonDurableOp = (s: ChatStoreState): boolean => {
  if (!s.activeId) return false;

  const visibleThreadId = workspaceSendThreadId(s);
  return Object.values(s.serverGenerationOperations[activeConversationMapKey(s)] || {}).some(
    (operation) =>
      (operation.threadId ?? null) === visibleThreadId &&
      SEND_BUTTON_DURABLE_KINDS.has(operation.kind),
  );
};

/**
 * True while the visible lane's reply is still in flight, including the gaps
 * where `chatLoadingIds` is empty: tool calls, RAG, reasoning, a deferred
 * browser lane, or a chat-family durable job whose row is not on screen yet.
 * Sibling threads and the portal composer do not count — this Stop only
 * cancels the workspace lane.
 */
const isCurrentChatTurnBusy = (s: ChatStoreState): boolean => {
  if (!s.activeId) return false;

  if (isAIGenerating(s)) return true;

  const mapKey = activeConversationMapKey(s);
  const visibleThreadId = workspaceSendThreadId(s);
  const sendOperation = s.mainSendMessageOperations[mapKey];
  // The create RPC is topic-keyed. Its threadId is the lane that started it,
  // so a selected main thread still shows Stop during that request.
  if (sendOperation?.isLoading && (sendOperation.threadId ?? null) === visibleThreadId) return true;
  const preSend = s.preSendCompactionOperations[mapKey];
  if (preSend && (preSend.threadId ?? null) === visibleThreadId) return true;

  if (
    visibleLaneHasMessageIn(s, [
      ...(s.reasoningLoadingIds || []),
      ...(s.messageRAGLoadingIds || []),
      ...(s.messageInToolsCallingIds || []),
      ...(s.searchWorkflowLoadingIds || []),
      ...(s.pluginApiLoadingIds || []),
    ])
  ) {
    return true;
  }

  if (visibleLaneHasToolStream(s)) return true;
  if (isDeferredBrowserTopicBusy(s, s.activeTopicId ?? null, mapKey, visibleThreadId)) return true;

  return hasSendButtonDurableOp(s);
};

const isInRAGFlow = (s: ChatStoreState) => hasLoadingIdOnDisplay(s.messageRAGLoadingIds, s);

const isCreatingMessage = (s: ChatStoreState) => s.isCreatingMessage;

const isHasMessageLoading = (s: ChatStoreState) => hasLoadingIdOnDisplay(s.messageLoadingIds, s);

/**
 * this function is used to determine whether the send button should be disabled
 */
const isSendButtonDisabledByMessage = (s: ChatStoreState) =>
  // 1. when there is message loading
  isHasMessageLoading(s) ||
  // 2. when is creating the topic
  s.creatingTopic ||
  // 3. when is creating the message
  isCreatingMessage(s) ||
  // 4. when the message is in RAG flow
  isInRAGFlow(s);

const inboxActiveTopicMessages = (state: ChatStoreState) => {
  const activeTopicId = state.activeTopicId;
  return state.messagesMap[messageMapKey(INBOX_SESSION_ID, activeTopicId)] || [];
};

/**
 * Gets messages between the current user and a specific agent (thread messages)
 * This is like a DM (Direct Message) view between user and agent
 */
const getThreadMessages =
  (agentId: string) =>
  (s: ChatStoreState): UIChatMessage[] => {
    if (!agentId) return [];

    const allMessages = activeBaseChats(s);

    // Filter messages to only include:
    // 1. User messages sent TO the specific agent (role: 'user' && targetId matches agentId)
    // 2. Assistant messages FROM the specific agent sent TO user (role: 'assistant' && agentId matches && targetId is 'user')
    return allMessages.filter((message) => {
      if (message.role === 'user' && message.targetId === agentId) {
        return true; // Include user messages sent to the specific agent
      }

      if (
        message.role === 'assistant' &&
        message.agentId === agentId &&
        message.targetId === 'user'
      ) {
        return true; // Include messages from the specific agent sent to user
      }

      return false; // Exclude all other messages
    });
  };

/**
 * Gets thread message IDs for a specific agent
 */
const getThreadMessageIDs =
  (agentId: string) =>
  (s: ChatStoreState): string[] => {
    return getThreadMessages(agentId)(s).map((message) => message.id);
  };

const isSupervisorLoading = (groupId: string) => (s: ChatStoreState) =>
  s.supervisorDecisionLoading.includes(groupId);

const getSupervisorTodos = (groupId?: string, topicId?: string | null) => (s: ChatStoreState) => {
  if (!groupId) return [];
  return s.supervisorTodos[messageMapKey(groupId, topicId)] || [];
};

export const chatSelectors = {
  activeBaseChats,
  activeBaseChatsWithoutTool,
  activeRawChats,
  conversationAIChats,
  countMessagesByThreadId,
  currentChatKey,
  currentChatLoadingState,
  currentToolMessages,
  currentUserFiles,
  getBaseChatsByKey,
  getMessageById,
  getMessageByToolCallId,
  getMessageMeta: getMeta,
  getRawMessageById,
  getSupervisorTodos,
  getThreadMessageIDs,
  getThreadMessages,
  getTraceIdByMessageId,
  inboxActiveTopicMessages,
  isAIGenerating,
  isCreatingMessage,
  isCurrentChatLoaded,
  isCurrentChatTurnBusy,
  isHasMessageLoading,
  isInToolsCalling,
  isMessageAwaitingServerGeneration,
  isMessageEditing,
  isMessageGenerating,
  isMessageInChatReasoning,
  isMessageInRAGFlow,
  isMessageLoading,
  isPluginApiInvoking,
  isSendButtonDisabledByMessage,
  isSupervisorLoading,
  isToolApiNameShining,
  isToolCallStreaming,
  latestMessage,
  mainAIChats,
  mainAIChatsMessageString,
  mainAIChatsRaw,
  mainAIChatsWithHistoryConfig,
  mainAIFollowOutputRevision,
  mainAILatestMessageReasoningContent,
  mainDisplayChatIDs,
  mainDisplayChats,
  mainTopicAIChats,
  showInboxWelcome,
};
