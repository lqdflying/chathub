/* eslint-disable sort-keys-fix/sort-keys-fix, typescript-sort-keys/interface */
// Disable the auto sort key eslint rule to make the code more logic and readable
import { INBOX_SESSION_ID, LOADING_FLAT, MESSAGE_CANCEL_FLAT } from '@lobechat/const';
import { knowledgeBaseQAPrompts } from '@lobechat/prompts';
import {
  ChatImageItem,
  ContextExportRequestContext,
  CreateMessageParams,
  type KnowledgeBaseClientPreparationFailurePhase,
  MessageSemanticSearchChunk,
  SendMessageParams,
  ToolCacheDebugMetadata,
  TraceEventType,
  TraceNameMap,
  UIChatMessage,
} from '@lobechat/types';
import { nanoid } from '@lobechat/utils';
import { produce } from 'immer';
import { StateCreator } from 'zustand/vanilla';

import { normalizeAssistantMemoryText, partitionMemoryByTrust } from '@/helpers/assistantMemory';
import {
  getListedModelContextWindowTokens,
  getMessagesAfterHistorySummaryCursor,
} from '@/helpers/contextCompaction';
import {
  conversationGenerationIdempotencyKey,
  conversationGenerationRequestKey,
} from '@/helpers/conversationGenerationIdempotency';
import { consumeDispatchTokenEstimate } from '@/helpers/dispatchTokenEstimate';
import {
  buildDurableConversationConfig,
  isClientDurableConversationGenerationEnabled,
} from '@/helpers/durableConversationGeneration';
import { getDurableImageGenerationSnapshot } from '@/helpers/durableImageGenerationSnapshot';
import {
  createEmptyCompletionAtContextCeilingError,
  isEmptyCompletionAtContextCeiling,
} from '@/helpers/emptyCompletionAtContextCeiling';
import { isContextOverflowError } from '@/helpers/isContextOverflowError';
import { buildHistorySummaryForRequest } from '@/helpers/memoryArchivePrompt';
import {
  getMimoTokenPlanEnvHint,
  isModelNativeSearchDisabledProvider,
  resolveUseModelBuiltinSearch,
} from '@/helpers/modelNativeSearch';
import {
  createGenerationDebugSpanId,
  hashGenerationDebugClientValue,
  logDeferredGenerationLane,
  logGenerationDebugClientSafe,
} from '@/libs/logger/generationDebugClient';
import { mutateAccountSWR } from '@/libs/swr';
import { chatService } from '@/services/chat';
import {
  type ConversationGenerationDeferred,
  asConversationGenerationOperation,
  conversationGenerationService,
  isConversationGenerationDeferred,
  isManagedOpenAIImageConfigurationError,
  tryEnqueueConversationGeneration,
} from '@/services/conversationGeneration';
import { messageService } from '@/services/message';
import { reportTokenCalibration } from '@/services/tokenEstimation';
import { ragService } from '@/services/rag';
import { captureAccountMutationSnapshot, isAccountMutationCurrent } from '@/store/accountMutation';
import { agentChatConfigSelectors, agentSelectors } from '@/store/agent/selectors';
import { getAgentStoreState } from '@/store/agent/store';
import { aiModelSelectors, aiProviderSelectors } from '@/store/aiInfra';
import { getAiInfraStoreState } from '@/store/aiInfra/store';
import {
  CONTEXT_EXPORT_REDACTIONS,
  addKnowledgeDiagnosticIdToError,
  attachKnowledgeBaseExportSummary,
  countKnowledgeBasePromptTokens,
  createKnowledgeBaseSummary,
  getKnowledgeDiagnosticIdFromError,
} from '@/store/chat/helpers/knowledgeBaseContext';
import {
  captureAnchorDispatchEvidence,
  commitAnchorDispatchWitness,
  recordAnchorDispatchWitness,
} from '@/store/chat/helpers/recordAnchorDispatchWitness';
import { resolveConversationAgentRuntime } from '@/store/chat/helpers/resolveConversationAgentRuntime';
import type { ChatStoreState } from '@/store/chat/initialState';
import { ChatStore } from '@/store/chat/store';
import type { ConversationContext } from '@/store/chat/types';
import { preventLeavingFn, toggleBooleanList } from '@/store/chat/utils';
import {
  abortChatLoadingLane,
  clearChatLoadingLaneEntries,
} from '@/store/chat/utils/chatLoadingLanes';
import {
  bumpLaneScopedClearGeneration,
  isConversationClearFenceCurrent,
  laneScopedClearKey,
  markConversationLaneDurableGenerationStopped,
  resolveConversationClearGeneration,
  trackDurableEnqueue,
  untrackDurableEnqueue,
} from '@/store/chat/utils/conversationClearGeneration';
import {
  deferredBrowserGenerationLaneKey,
  deferredBrowserGenerationLaneKeysForTopic,
  isDeferredBrowserLaneAssistant,
  isDeferredLaneProducerAlive,
} from '@/store/chat/utils/deferredBrowserGeneration';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { messageQueueKey } from '@/store/chat/utils/messageQueue';
import { getFileStoreState } from '@/store/file/store';
import { globalHelpers } from '@/store/global/helpers';
import { useUserStore } from '@/store/user';
import { WebBrowsingManifest } from '@/tools/web-browsing';
import { Action, setNamespace } from '@/utils/storeDebug';

import { chatSelectors, topicSelectors } from '../../../selectors';
import { notifyToolCallPersistenceFailure } from './persistenceNotification';

const hasProtectedChatLoadingWork = (
  state: Pick<
    ChatStore,
    | 'chatLoadingIds'
    | 'messageInToolsCallingIds'
    | 'pluginApiLoadingIds'
    | 'reasoningLoadingIds'
    | 'searchWorkflowLoadingIds'
  >,
) =>
  state.chatLoadingIds.length > 0 ||
  state.messageInToolsCallingIds.length > 0 ||
  state.pluginApiLoadingIds.length > 0 ||
  state.reasoningLoadingIds.length > 0 ||
  state.searchWorkflowLoadingIds.length > 0;

const n = setNamespace('ai');

const RETRY_LOADING_KEYS = [
  'chatLoadingIds',
  'messageLoadingIds',
  'messageEditingIds',
  'reasoningLoadingIds',
  'messageInToolsCallingIds',
  'messageRAGLoadingIds',
  'searchWorkflowLoadingIds',
  'pluginApiLoadingIds',
] as const;

type RetryMessageDraft = Pick<
  ChatStoreState,
  | (typeof RETRY_LOADING_KEYS)[number]
  | 'activeThreadId'
  | 'chatLoadingAbortControllersByLane'
  | 'chatLoadingIdsAbortController'
  | 'chatLoadingLaneByMessageId'
  | 'mainSendMessageOperations'
  | 'messageInToolsCallingIdsAbortController'
  | 'messagesMap'
  | 'pluginApiAbortControllers'
  | 'portalMessageDetail'
  | 'portalThreadId'
  | 'portalToolMessage'
  | 'reasoningLoadingIdsAbortController'
  | 'searchWorkflowLoadingIdsAbortController'
  | 'showPortal'
  | 'supervisorTodos'
  | 'threadLoadingIds'
  | 'threadMaps'
  | 'threadStartMessageId'
  | 'toolCallingStreamIds'
>;

/**
 * Auxiliary loading lists share one bookkeeping-only controller per list (no
 * fetch consumes it). A scoped retry filters the discarded message ids out of
 * each list and only aborts/clears the shared controller when no sibling-lane
 * ids remain, so retrying one lane never wipes another lane's indicators.
 */
const RETRY_AUX_LOADING_STATE = [
  { controllerKey: 'messageInToolsCallingIdsAbortController', idsKey: 'messageInToolsCallingIds' },
  { controllerKey: 'reasoningLoadingIdsAbortController', idsKey: 'reasoningLoadingIds' },
  { controllerKey: 'searchWorkflowLoadingIdsAbortController', idsKey: 'searchWorkflowLoadingIds' },
] as const;

const resolveRetryAnchor = (messages: UIChatMessage[], messageId: string) => {
  const currentIndex = messages.findIndex(({ id }) => id === messageId);
  if (currentIndex < 0) return;

  const currentMessage = messages[currentIndex];
  if (currentMessage.role === 'user') return { index: currentIndex, message: currentMessage };

  if (currentMessage.parentId) {
    const parentIndex = messages.findIndex(
      ({ id, role }) => id === currentMessage.parentId && role === 'user',
    );
    if (parentIndex >= 0) return { index: parentIndex, message: messages[parentIndex] };
  }

  for (let index = currentIndex - 1; index >= 0; index--) {
    if (messages[index].role === 'user') return { index, message: messages[index] };
  }
};

const collectDependentRewindIds = (
  initialMessageIds: string[],
  messages: UIChatMessage[],
  threads: Array<{ id: string; parentThreadId?: string | null; sourceMessageId: string }>,
) => {
  const messageIds = new Set(initialMessageIds);
  const threadIds = new Set<string>();

  let changed = true;
  while (changed) {
    changed = false;

    for (const thread of threads) {
      if (threadIds.has(thread.id)) continue;
      if (
        messageIds.has(thread.sourceMessageId) ||
        (thread.parentThreadId && threadIds.has(thread.parentThreadId))
      ) {
        threadIds.add(thread.id);
        changed = true;
      }
    }

    for (const message of messages) {
      if (message.threadId && threadIds.has(message.threadId) && !messageIds.has(message.id)) {
        messageIds.add(message.id);
        changed = true;
      }
    }
  }

  return { messageIds, threadIds };
};

interface ProcessMessageParams {
  activatedSkillIds?: string[];
  conversationContext?: ConversationContext;
  contextExportCaptureId?: string;
  contextExportRequest?: ContextExportRequestContext;
  /** Internal: set when this send already self-healed one context overflow. */
  contextOverflowRetried?: boolean;
  expectedConversationVersion?: number;
  traceId?: string;
  isWelcomeQuestion?: boolean;
  inSearchWorkflow?: boolean;
  /** Automatic continuation after one or more tool results */
  isToolContinuation?: boolean;
  onContinuationEnqueued?: (operationId: string) => void;
  toolCacheDebug?: ToolCacheDebugMetadata;
  /**
   * the RAG query content, should be embedding and used in the semantic search
   */
  ragQuery?: string;
  threadId?: string;
  inPortalThread?: boolean;

  groupId?: string;
  agentId?: string;
  agentConfig?: any; // Agent configuration for group chat agents
}

export interface AIGenerateAction {
  /**
   * Sends a new message to the AI chat system
   */
  sendMessage: (params: SendMessageParams) => Promise<void>;
  /**
   * Regenerates a specific message in the chat
   */
  regenerateMessage: (id: string) => Promise<void>;
  /**
   * Deletes an existing message and generates a new one in its place
   */
  delAndRegenerateMessage: (id: string) => Promise<void>;
  /**
   * Interrupts the ongoing ai message generation process
   */
  stopGenerateMessage: (options?: { threadId?: string | null }) => Promise<void>;

  // =========  ↓ Internal Method ↓  ========== //
  // ========================================== //
  // ========================================== //

  /**
   * Returns true only after the assistant reply has been finalized successfully.
   */
  internal_coreProcessMessage: (
    messages: UIChatMessage[],
    parentId: string,
    params?: ProcessMessageParams,
  ) => Promise<boolean | void>;
  /**
   * Retrieves an AI-generated chat message from the backend service
   */
  internal_fetchAIChatMessage: (input: {
    conversationContext?: ConversationContext;
    messages: UIChatMessage[];
    messageId: string;
    params?: ProcessMessageParams;
    model: string;
    provider: string;
  }) => Promise<{
    isFunctionCall: boolean;
    content: string;
    finalized?: boolean;
    /** True when the stream failed with a context-overflow signature. */
    contextOverflow?: boolean;
    persistenceAmbiguous?: boolean;
    persistenceFailure?: { bodyKind: string; httpStatus?: number };
    traceId?: string;
  }>;
  /**
   * Resends a specific message, optionally using a trace ID for tracking
   */
  internal_resendMessage: (
    id: string,
    params?: {
      traceId?: string;
      messages?: UIChatMessage[];
      threadId?: string;
      inPortalThread?: boolean;
    },
  ) => Promise<void>;
  /**
   * Toggles the loading state for AI message generation, managing the UI feedback
   */
  internal_toggleChatLoading: (
    loading: boolean,
    id?: string,
    action?: Action,
    scopeThreadId?: string | null,
    laneContext?: { sessionId?: string; topicId?: string | null },
  ) => AbortController | undefined;
  internal_toggleMessageInToolsCalling: (
    loading: boolean,
    id?: string,
    action?: Action,
  ) => AbortController | undefined;
  /**
   * Controls the streaming state of tool calling processes, updating the UI accordingly
   */
  internal_toggleToolCallingStreaming: (id: string, streaming: boolean[] | undefined) => void;
  /**
   * Toggles the loading state for AI message reasoning, managing the UI feedback
   */
  internal_toggleChatReasoning: (
    loading: boolean,
    id?: string,
    action?: string,
  ) => AbortController | undefined;

  internal_toggleSearchWorkflow: (loading: boolean, id?: string) => void;
}

export const generateAIChat: StateCreator<
  ChatStore,
  [['zustand/devtools', never]],
  [],
  AIGenerateAction
> = (set, get) => ({
  delAndRegenerateMessage: async (id) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const traceId = chatSelectors.getTraceIdByMessageId(id)(get());
    // trace the delete and regenerate message
    get().internal_traceMessage(id, { eventType: TraceEventType.DeleteAndRegenerateMessage });
    await get().internal_resendMessage(id, { traceId });
  },
  regenerateMessage: async (id) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const traceId = chatSelectors.getTraceIdByMessageId(id)(get());
    // trace the delete and regenerate message
    get().internal_traceMessage(id, { eventType: TraceEventType.RegenerateMessage });
    await get().internal_resendMessage(id, { traceId });
  },

  sendMessage: async ({
    activatedSkillIds,
    message,
    metadata,
    files,
    onlyAddUserMessage,
    isWelcomeQuestion,
  }) => {
    const { activeId, mainInputEditor, sendMessageInServer } = get();
    const hasFile = !!files?.length;
    if (!activeId || (!message && !hasFile)) return;

    const inputEditorTempState = mainInputEditor?.getJSONState();

    return sendMessageInServer({
      activatedSkillIds,
      files,
      inputEditorTempState,
      isWelcomeQuestion,
      message,
      metadata,
      onlyAddUserMessage,
    });
  },
  stopGenerateMessage: async (options) => {
    // abort only a pre-send compaction registered for the CURRENT conversation AND the same
    // thread context that started it. A Stop from another session/topic uses a different key;
    // a Stop from a thread portal (threadId set) shares the conversation key but must not kill
    // the main send's compaction — pre-send compaction only ever runs for the main
    // conversation (threadId null), so it matches a main Stop and never a thread Stop.
    const { activeId, activeTopicId, mainSendMessageOperations, preSendCompactionOperations } =
      get();
    const threadId = options?.threadId ?? null;
    const hasExplicitThreadId = Boolean(options && Object.hasOwn(options, 'threadId'));
    const isThreadScopedStop = threadId !== null;
    const preSendCompaction = preSendCompactionOperations[messageMapKey(activeId, activeTopicId)];
    if (preSendCompaction && (preSendCompaction.threadId ?? null) === threadId) {
      preSendCompaction.abortController.abort(MESSAGE_CANCEL_FLAT);
    }

    set(
      (state) => ({
        ...bumpLaneScopedClearGeneration(state, activeId, activeTopicId, threadId),
        ...markConversationLaneDurableGenerationStopped(state, activeId, activeTopicId, threadId),
      }),
      false,
      n('stopGenerateMessage/bumpLaneScopedClearGeneration'),
    );

    // Record unpaid chat-image ids before any network await so a stalled
    // durable-cancel lookup cannot leave reload unprotected.
    get().rememberPreparedChatImageStopIds(activeId, activeTopicId, threadId);

    const operationKey = messageMapKey(activeId, activeTopicId);
    const sendOperation = mainSendMessageOperations[operationKey];
    if (sendOperation?.abortController) {
      const sendLane = sendOperation.threadId ?? null;
      // An explicit lane, including null for the main workspace, only aborts
      // the create request that started on that lane. An omitted thread id
      // keeps the older unscoped abort.
      const abortSend = hasExplicitThreadId ? sendLane === threadId : !isThreadScopedStop;
      if (abortSend) sendOperation.abortController.abort(MESSAGE_CANCEL_FLAT);
    }

    const deferredKeys =
      hasExplicitThreadId || isThreadScopedStop
        ? [laneScopedClearKey(activeId, activeTopicId, threadId)].filter(
            (key) => get().deferredBrowserGenerationLanes[key],
          )
        : deferredBrowserGenerationLaneKeysForTopic(
            get().deferredBrowserGenerationLanes,
            activeId,
            activeTopicId,
          );
    for (const key of deferredKeys) {
      const lane = get().deferredBrowserGenerationLanes[key];
      if (!lane) continue;
      void logDeferredGenerationLane('deferred_lane_aborted', {
        assistantMessageId: lane.assistantMessageId,
        producerAlive: isDeferredLaneProducerAlive(get(), lane.assistantMessageId),
        reason: lane.reason,
        sessionId: activeId,
        spanId: lane.spanId,
        threadId: lane.threadId,
        toolName: lane.toolName,
        topicId: activeTopicId,
        type: 'stop',
      });
    }

    const laneKey = laneScopedClearKey(activeId, activeTopicId, threadId);
    const laneController = get().chatLoadingAbortControllersByLane[laneKey];
    if (laneController) {
      laneController.abort(MESSAGE_CANCEL_FLAT);
    }

    const laneMessageIds = get().chatLoadingIds.filter(
      (messageId) => get().chatLoadingLaneByMessageId[messageId] === laneKey,
    );
    for (const messageId of laneMessageIds) {
      get().internal_toggleChatLoading(
        false,
        messageId,
        n('stopGenerateMessage/clearLaneLoading') as string,
        threadId,
      );
    }

    await Promise.allSettled([
      get().tombstonePreparedChatImageTasks(activeId, activeTopicId, threadId),
      get().stopDurableConversationGeneration(options),
    ]);

    try {
      await get().cancelPreparedChatImageTasks(activeId, activeTopicId, threadId);
    } catch {
      // Per-message persist_failed events are emitted inside cancelPrepared.
    }
  },

  // the internal process method of the AI message
  internal_coreProcessMessage: async (originalMessages, userMessageId, params) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const { internal_fetchAIChatMessage, triggerToolCalls, refreshMessages } = get();
    const conversationContext = params?.conversationContext ?? {
      clearGeneration: resolveConversationClearGeneration(
        get(),
        get().activeId,
        get().activeTopicId,
        params?.threadId ?? get().activeThreadId ?? null,
      ),
      generation: get().conversationNavigationGeneration,
      sessionId: get().activeId,
      threadId: params?.threadId ?? get().activeThreadId ?? null,
      topicId: get().activeTopicId,
    };
    const dispatchContext = {
      sessionId: conversationContext.sessionId,
      topicId: conversationContext.topicId,
    };
    const isCurrentConversation = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      resolveConversationClearGeneration(
        get(),
        conversationContext.sessionId,
        conversationContext.topicId,
        conversationContext.threadId ?? null,
      ) === conversationContext.clearGeneration &&
      get().activeId === conversationContext.sessionId &&
      (get().activeTopicId ?? null) === (conversationContext.topicId ?? null);
    const isPersistenceCurrent = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      isConversationClearFenceCurrent(
        get(),
        conversationContext.clearGeneration,
        conversationContext.sessionId,
        conversationContext.topicId,
        conversationContext.threadId ?? null,
      );
    const isDeferredLaneAssistant = (assistantMessageId: string) =>
      isDeferredBrowserLaneAssistant(
        get().deferredBrowserGenerationLanes,
        conversationContext.sessionId,
        conversationContext.topicId,
        conversationContext.threadId,
        assistantMessageId,
      );
    const shouldRunToolLoop = (assistantMessageId: string) =>
      isCurrentConversation() || isDeferredLaneAssistant(assistantMessageId);
    const expectedConversationVersion =
      params?.expectedConversationVersion ?? (await messageService.getConversationVersion());
    if (!isPersistenceCurrent()) return;
    if (!isCurrentConversation() && !isClientDurableConversationGenerationEnabled()) return;

    // create a new array to avoid the original messages array change
    const messages = [...originalMessages];

    // Always bind config to the conversation session — not the visible activeId —
    // so deferred tool → model continue after session leave keeps the original
    // model/provider/system/memory/chat settings (privacy + correctness).
    const agentRuntime = resolveConversationAgentRuntime(conversationContext.sessionId);
    const agentConfig = agentRuntime.agentConfig;
    const chatConfig = agentRuntime.chatConfig;
    const { model, provider } = agentConfig;
    // Topic maps are per session container — never search activeId's map for an
    // off-screen conversation's historySummary / archives / cursor.
    const activeTopic = conversationContext.topicId
      ? topicSelectors.getTopicInContainer(
          conversationContext.sessionId,
          conversationContext.topicId,
        )(get())
      : undefined;
    const isRegularTopicRequest =
      !!conversationContext.topicId &&
      !agentRuntime.isGroupSession &&
      !params?.threadId &&
      !params?.inPortalThread &&
      !params?.groupId &&
      !params?.agentId &&
      !messages.some(({ groupId }) => !!groupId);
    const enableHistoryCompaction = isRegularTopicRequest && !!chatConfig.enableCompressHistory;
    const historySummary = buildHistorySummaryForRequest({
      archives: activeTopic?.metadata?.memoryArchives,
      enableCompressHistory: enableHistoryCompaction,
      enableUserMemoryArchive: chatConfig.enableUserMemoryArchive,
      topicSummary: activeTopic?.historySummary,
    });

    let pendingDeferral: ConversationGenerationDeferred | undefined;
    const debugSpanId = createGenerationDebugSpanId();

    if (isClientDurableConversationGenerationEnabled() && model && provider) {
      const enqueueIdempotencyKey = conversationGenerationIdempotencyKey(
        params?.isToolContinuation ? 'continue' : 'chat',
        userMessageId,
      );
      const enqueueLaneKey = laneScopedClearKey(
        conversationContext.sessionId,
        conversationContext.topicId ?? null,
        params?.threadId ?? null,
      );
      const sentAgentConfig = {
        ...agentConfig,
        model,
        provider,
        systemRole: agentRuntime.systemRole,
      };
      // T1: freeze sent overhead/window before the enqueue RPC.
      const durableDispatchEvidence = await captureAnchorDispatchEvidence({
        agentConfig: sentAgentConfig,
        chatState: get(),
        conversation: {
          sessionId: conversationContext.sessionId,
          threadId: conversationContext.threadId ?? params?.threadId,
          topicId: conversationContext.topicId,
        },
        isGroupSession: agentRuntime.isGroupSession,
      });
      set(
        (state) =>
          trackDurableEnqueue(state, enqueueLaneKey, {
            idempotencyKey: enqueueIdempotencyKey,
            kind: params?.isToolContinuation ? 'continue' : 'chat',
          }),
        false,
        n('coreProcessMessage/trackDurableEnqueue'),
      );
      let enqueueResult: Awaited<ReturnType<typeof tryEnqueueConversationGeneration>> | undefined;
      try {
        enqueueResult = await tryEnqueueConversationGeneration({
          config: buildDurableConversationConfig({
            activatedSkillIds: params?.activatedSkillIds,
            agentConfig: sentAgentConfig,
            chatConfig,
            enableMemoryTool:
              chatConfig.enableAssistantMemory !== false &&
              !agentRuntime.isGroupSession &&
              !params?.groupId &&
              !params?.agentId &&
              !messages.some(({ groupId }) => !!groupId),
            fetchOnClient:
              aiProviderSelectors.isProviderFetchOnClient(provider)(getAiInfraStoreState()),
            historySummary,
            historySummaryLastMessageId: enableHistoryCompaction
              ? activeTopic?.metadata?.historySummaryLastMessageId
              : undefined,
            imageGeneration: getDurableImageGenerationSnapshot(sentAgentConfig.plugins),
            isWelcomeQuestion: params?.isWelcomeQuestion,
            locale: globalHelpers.getCurrentLanguage(),
            ragQuery: params?.ragQuery,
            systemRole: agentRuntime.systemRole,
          }),
          conversationVersion: expectedConversationVersion,
          expectedConversationVersion,
          debugSpanId,
          idempotencyKey: enqueueIdempotencyKey,
          kind: params?.isToolContinuation ? 'continue' : 'chat',
          parentMessageId: userMessageId,
          replaceActive: true,
          sessionId:
            conversationContext.sessionId === INBOX_SESSION_ID
              ? undefined
              : conversationContext.sessionId,
          threadId: params?.threadId ?? undefined,
          topicId: conversationContext.topicId ?? undefined,
          userMessageId,
        });
        if (isConversationGenerationDeferred(enqueueResult)) {
          pendingDeferral = enqueueResult;
        }
        const operation = asConversationGenerationOperation(enqueueResult);
        if (
          operation &&
          isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot)
        ) {
          // D2/T1: associate the pre-RPC captured sent settings. Do not
          // re-read live agent config after the await (mid-wait edits
          // would undercount). Missing evidence or parent → fallback.
          if (operation.assistantMessageId) {
            commitAnchorDispatchWitness({
              assistantMessageId: operation.assistantMessageId,
              chatState: get(),
              conversation: {
                sessionId: conversationContext.sessionId,
                threadId: conversationContext.threadId,
                topicId: conversationContext.topicId,
              },
              evidence: durableDispatchEvidence,
              parentMessageId: userMessageId,
            });
          }
          params?.onContinuationEnqueued?.(operation.id);
          get().attachConversationGeneration({
            assistantMessageId: operation.assistantMessageId || undefined,
            clearGeneration: conversationContext.clearGeneration,
            generation: conversationContext.generation,
            kind: operation.kind,
            lane: operation.lane,
            laneGeneration: operation.laneGeneration,
            operationId: operation.id,
            revision: operation.revision,
            sessionId: conversationContext.sessionId,
            threadId: operation.threadId || undefined,
            topicId: conversationContext.topicId ?? undefined,
            userScope: accountMutationSnapshot.scope,
          });
        }
      } finally {
        set(
          (state) => untrackDurableEnqueue(state, enqueueLaneKey, enqueueIdempotencyKey),
          false,
          n('coreProcessMessage/untrackDurableEnqueue'),
        );
      }
      const operation = asConversationGenerationOperation(enqueueResult);
      if (operation && isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot)) {
        if (isCurrentConversation()) await refreshMessages();
        return operation.status === 'succeeded';
      }
    }

    if (!isPersistenceCurrent()) return;
    if (!isCurrentConversation() && !pendingDeferral) return;

    let fileChunks: MessageSemanticSearchChunk[] | undefined;
    let ragQueryId;
    let knowledgeBasePromptTokens = 0;
    let contextExportRequest =
      params?.contextExportCaptureId && params.ragQuery
        ? get().createContextExportRequest(
            params.contextExportCaptureId,
            params.agentId ? 'member' : 'assistant',
            params.isToolContinuation ? 'tool' : 'initial',
          )
        : params?.contextExportRequest;
    let runtimeParams = contextExportRequest ? { ...params, contextExportRequest } : params;

    // go into RAG flow if there is ragQuery flag
    if (params?.ragQuery) {
      let diagnosticId: string | undefined;
      let failurePhase: KnowledgeBaseClientPreparationFailurePhase = 'retrieval';
      try {
        // 1. get the relative chunks from semantic search
        const {
          chunks,
          diagnosticId: retrievalDiagnosticId,
          queryId,
          retrieval,
          rewriteQuery,
          scope,
        } = await get().internal_retrieveChunks(
          userMessageId,
          params?.ragQuery,
          // should skip the last content
          messages.map((m) => m.content).slice(0, messages.length - 1),
        );
        if (!isPersistenceCurrent()) return;
        if (!isCurrentConversation() && !pendingDeferral) return;

        diagnosticId = retrievalDiagnosticId;

        ragQueryId = queryId;

        const lastMsg = messages.pop() as UIChatMessage;

        // 2. build the retrieve context messages
        failurePhase = 'prompt_assembly';
        const knowledgeBaseQAContext = knowledgeBaseQAPrompts({
          chunks,
          userQuery: lastMsg.content,
          rewriteQuery,
        });

        // 3. add the retrieve context messages to the messages history
        messages.push({
          ...lastMsg,
          content: (lastMsg.content + '\n\n' + knowledgeBaseQAContext).trim(),
        });

        failurePhase = 'token_accounting';
        const { countMode, promptTokens } =
          await countKnowledgeBasePromptTokens(knowledgeBaseQAContext);
        knowledgeBasePromptTokens = promptTokens;
        if (!isPersistenceCurrent()) return;
        if (!isCurrentConversation() && !pendingDeferral) return;
        failurePhase = 'message_metadata';
        const summary = createKnowledgeBaseSummary({
          countMode,
          diagnosticId,
          promptTokens: knowledgeBasePromptTokens,
          queryRewritten: !!rewriteQuery && rewriteQuery !== params.ragQuery,
          retrieval,
          scope,
        });
        contextExportRequest = attachKnowledgeBaseExportSummary(contextExportRequest, summary);
        runtimeParams = contextExportRequest ? { ...params, contextExportRequest } : params;

        if (diagnosticId) {
          void ragService
            .reportKnowledgeClientEvent({
              chunkCount: chunks.length,
              countMode,
              diagnosticId,
              event: 'prompt_injection_reported',
              promptTokens: knowledgeBasePromptTokens,
              queryRewritten: summary.queryRewritten,
            })
            .catch(() => {});
        }

        fileChunks = chunks.map((c) => ({ id: c.id, similarity: c.similarity }));
      } catch (error) {
        diagnosticId = diagnosticId || getKnowledgeDiagnosticIdFromError(error);
        if (!diagnosticId) {
          try {
            const report = await ragService.reportKnowledgeClientEvent({
              event: 'client_preparation_failed',
              failurePhase,
            });
            diagnosticId = report.diagnosticId;
          } catch {
            // Diagnostics are best effort and must not mask the RAG failure.
          }
        } else {
          void ragService
            .reportKnowledgeClientEvent({
              diagnosticId,
              event: 'client_preparation_failed',
              failurePhase,
            })
            .catch(() => {});
        }

        if (contextExportRequest) {
          get().appendContextExportSnapshot({
            ...contextExportRequest,
            error: diagnosticId
              ? `Knowledge Base preparation failed (Diagnostic ID: ${diagnosticId})`
              : 'Knowledge Base preparation failed',
            redactions: CONTEXT_EXPORT_REDACTIONS,
            status: 'error',
          });
        }
        throw addKnowledgeDiagnosticIdToError(error, diagnosticId);
      }
    }

    // 2. Add an empty message to place the AI response
    const assistantMessage: CreateMessageParams = {
      role: 'assistant',
      content: LOADING_FLAT,
      fromModel: model,
      fromProvider: provider,

      parentId: userMessageId,
      sessionId: conversationContext.sessionId,
      topicId: conversationContext.topicId ?? undefined,
      threadId: params?.threadId,
      fileChunks,
      ragQueryId,
    };

    const assistantId = await get().internal_createMessage(assistantMessage, {
      conversationContext,
      expectedConversationVersion,
    });

    if (!assistantId) return;

    // D2/T1: dispatch-time anchor witness for the browser lane (initial send,
    // overflow retry, tool continuation). Re-dispatches replace the witness
    // with the request actually being sent now.
    await recordAnchorDispatchWitness({
      assistantMessageId: assistantId,
      chatState: get(),
      conversation: {
        sessionId: conversationContext.sessionId,
        threadId: conversationContext.threadId,
        topicId: conversationContext.topicId,
      },
      parentMessageId: userMessageId,
    });
    if (pendingDeferral) {
      get().internal_markDurableLaneDeferred({
        assistantMessageId: assistantId,
        reason: pendingDeferral.reason,
        sessionId: conversationContext.sessionId,
        spanId: debugSpanId,
        threadId: conversationContext.threadId,
        toolName: pendingDeferral.toolName,
        topicId: conversationContext.topicId,
      });
    }
    if (!isCurrentConversation() && !pendingDeferral) return;

    // 3. place a search with the search working model if this model is not support tool use
    const aiInfraStoreState = getAiInfraStoreState();
    const isModelSupportToolUse = aiModelSelectors.isModelSupportToolUse(
      model,
      provider!,
    )(aiInfraStoreState);
    const isProviderHasBuiltinSearch = aiProviderSelectors.isProviderHasBuiltinSearch(provider!)(
      aiInfraStoreState,
    );
    const isModelHasBuiltinSearch = aiModelSelectors.isModelHasBuiltinSearch(
      model,
      provider!,
    )(aiInfraStoreState);
    const isModelBuiltinSearchInternal = aiModelSelectors.isModelBuiltinSearchInternal(
      model,
      provider!,
    )(aiInfraStoreState);
    const useModelBuiltinSearch = resolveUseModelBuiltinSearch(
      provider,
      chatConfig.useModelBuiltinSearch,
    );
    const providerBaseURL = aiProviderSelectors.providerKeyVaults(provider!)(
      aiInfraStoreState,
    )?.baseURL;
    const modelNativeSearchDisabled = isModelNativeSearchDisabledProvider(
      provider,
      providerBaseURL,
      {
        mimoTokenPlanEnv: getMimoTokenPlanEnvHint(),
      },
    );
    const useModelSearch = modelNativeSearchDisabled
      ? false
      : ((isProviderHasBuiltinSearch || isModelHasBuiltinSearch) && useModelBuiltinSearch) ||
        isModelBuiltinSearchInternal;
    const isAgentEnableSearch = (chatConfig.searchMode || 'off') !== 'off';

    if (isAgentEnableSearch && !useModelSearch && !isModelSupportToolUse) {
      const { model, provider } = chatConfig.searchFCModel ||
        agentChatConfigSelectors.searchFCModel(getAgentStoreState());

      let isToolsCalling = false;
      let isError = false;

      const abortController = get().internal_toggleChatLoading(
        true,
        assistantId,
        n('generateMessage(start)', { messageId: assistantId, messages }),
        conversationContext.threadId ?? null,
        conversationContext,
      );

      get().internal_toggleSearchWorkflow(true, assistantId);
      if (knowledgeBasePromptTokens > 0) {
        get().internal_setKnowledgeBaseContextTokens(
          conversationContext,
          knowledgeBasePromptTokens,
        );
      }
      try {
        await chatService.fetchPresetTaskResult({
          params: { messages, model, provider, plugins: [WebBrowsingManifest.identifier] },
          onFinish: async (_, { toolCalls, usage }) => {
            if (!isPersistenceCurrent()) return;
            if (toolCalls && toolCalls.length > 0) {
              get().internal_toggleToolCallingStreaming(assistantId, undefined);
              // update tools calling
              await get().internal_updateMessageContent(assistantId, '', {
                toolCalls,
                metadata: usage,
                model,
                provider,
                conversationContext,
              });
            }
          },
          trace: {
            traceId: params?.traceId,
            sessionId: conversationContext.sessionId,
            topicId: conversationContext.topicId ?? undefined,
            traceName: TraceNameMap.SearchIntentRecognition,
          },
          abortController,
          onMessageHandle: async (chunk) => {
            if (!isPersistenceCurrent()) return;
            if (chunk.type === 'tool_calls') {
              get().internal_toggleSearchWorkflow(false, assistantId);
              get().internal_toggleToolCallingStreaming(assistantId, chunk.isAnimationActives);
              get().internal_dispatchMessage(
                {
                  id: assistantId,
                  type: 'updateMessage',
                  value: { tools: get().internal_transformToolCalls(chunk.tool_calls) },
                },
                dispatchContext,
              );
              isToolsCalling = true;
            }

            if (chunk.type === 'text') {
              abortController!.abort('not fc');
            }
          },
          onErrorHandle: async (error) => {
            if (!isPersistenceCurrent()) return;
            isError = true;
            await messageService.updateMessageError(assistantId, error);
            if (isCurrentConversation()) await refreshMessages(conversationContext);
          },
        });
      } finally {
        if (knowledgeBasePromptTokens > 0) {
          get().internal_setKnowledgeBaseContextTokens(conversationContext, 0);
        }
        get().internal_toggleChatLoading(
          false,
          assistantId,
          n('generateMessage(start)', { messageId: assistantId, messages }),
          conversationContext.threadId ?? null,
          conversationContext,
        );
        get().internal_toggleSearchWorkflow(false, assistantId);
      }

      if (!isCurrentConversation() && !pendingDeferral) return;

      // if there is error, then stop
      if (isError) return;

      // if it's the function call message, trigger the function method
      if (isToolsCalling) {
        get().internal_toggleMessageInToolsCalling(true, assistantId);
        await refreshMessages(conversationContext);
        if (!shouldRunToolLoop(assistantId)) return;
        await triggerToolCalls(assistantId, {
          contextExportCaptureId: params?.contextExportCaptureId,
          expectedConversationVersion,
          threadId: params?.threadId,
          inPortalThread: params?.inPortalThread,
        });

        // then story the workflow
        return;
      }
    }

    // 4. fetch the AI response
    if (knowledgeBasePromptTokens > 0) {
      get().internal_setKnowledgeBaseContextTokens(conversationContext, knowledgeBasePromptTokens);
    }
    let fetchResult: Awaited<ReturnType<typeof internal_fetchAIChatMessage>>;
    try {
      fetchResult = await internal_fetchAIChatMessage({
        conversationContext,
        messages,
        messageId: assistantId,
        params: runtimeParams,
        model,
        provider: provider!,
      });
    } finally {
      if (knowledgeBasePromptTokens > 0) {
        get().internal_setKnowledgeBaseContextTokens(conversationContext, 0);
      }
    }
    const { isFunctionCall, persistenceAmbiguous, persistenceFailure } = fetchResult;

    // C1 context overflow self-healing (browser lane): the provider rejected
    // the request for window size even after the pre-send gate — compact the
    // settled history once and re-dispatch the send with a fresh assistant row.
    // One retry per send; tool continuations are excluded because their tool
    // result messages belong to the in-flight turn the compaction must not
    // fold away.
    if (
      fetchResult.contextOverflow &&
      !params?.contextOverflowRetried &&
      !params?.isToolContinuation &&
      isRegularTopicRequest &&
      isPersistenceCurrent()
    ) {
      const compaction = await get()
        .triggerManualMemoryCompaction({
          // A dedicated controller selects the bounded inline path (vs durable
          // enqueue) so the retry can resume immediately after the summary lands.
          abortController: new AbortController(),
          // D1: emergency recovery overrides the routine compaction switches.
          allowWhenCompactionDisabled: true,
          conversation: {
            sessionId: conversationContext.sessionId,
            topicId: conversationContext.topicId!,
          },
        })
        .catch(() => undefined);
      if (compaction?.status === 'compacted' && isPersistenceCurrent()) {
        logGenerationDebugClientSafe('context_overflow_retry', {
          lane: 'browser',
          spanId: debugSpanId,
          stillCurrent: isCurrentConversation(),
        });
        await get()
          .internal_deleteMessage(assistantId)
          .catch(() => undefined);
        if (isCurrentConversation()) await refreshMessages(conversationContext).catch(() => undefined);
        return get().internal_coreProcessMessage(originalMessages, userMessageId, {
          ...params,
          contextOverflowRetried: true,
        });
      }
    }

    if (!shouldRunToolLoop(assistantId)) return fetchResult.finalized;

    // 5. if it's the function call message, trigger the function method
    if (isFunctionCall) {
      if (persistenceAmbiguous) {
        await notifyToolCallPersistenceFailure(persistenceFailure);
        return;
      }

      get().internal_toggleMessageInToolsCalling(true, assistantId);
      try {
        await refreshMessages(conversationContext);
      } catch {
        // Persistence is confirmed; revalidation must not block execution.
      }
      if (!shouldRunToolLoop(assistantId)) return fetchResult.finalized;
      await triggerToolCalls(assistantId, {
        contextExportCaptureId: params?.contextExportCaptureId,
        expectedConversationVersion,
        threadId: params?.threadId,
        inPortalThread: params?.inPortalThread,
      });
    }

    if (!params?.isToolContinuation && !params?.threadId && !params?.inPortalThread) {
      void Promise.resolve(get().triggerMessageCountMemoryCompaction()).catch(console.error);
    }
    return fetchResult.finalized;
  },
  internal_fetchAIChatMessage: async ({
    conversationContext: requestedConversationContext,
    messages,
    messageId,
    params,
    provider,
    model,
  }) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return { content: '', isFunctionCall: false };

    const {
      internal_toggleChatLoading,
      refreshMessages,
      internal_updateMessageContent,
      internal_dispatchMessage,
      internal_toggleToolCallingStreaming,
      internal_toggleChatReasoning,
    } = get();
    const conversationContext = requestedConversationContext ??
      params?.conversationContext ?? {
        clearGeneration: resolveConversationClearGeneration(
          get(),
          get().activeId,
          get().activeTopicId,
          params?.threadId ?? get().activeThreadId ?? null,
        ),
        generation: get().conversationNavigationGeneration,
        sessionId: get().activeId,
        threadId: params?.threadId ?? get().activeThreadId ?? null,
        topicId: get().activeTopicId,
      };
    const dispatchContext = {
      sessionId: conversationContext.sessionId,
      topicId: conversationContext.topicId,
    };
    const isCurrentConversation = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      resolveConversationClearGeneration(
        get(),
        conversationContext.sessionId,
        conversationContext.topicId,
        conversationContext.threadId ?? null,
      ) === conversationContext.clearGeneration &&
      get().activeId === conversationContext.sessionId &&
      (get().activeTopicId ?? null) === (conversationContext.topicId ?? null);
    // Finalization must survive the user looking elsewhere: switching topics
    // destroys nothing, so only account switches and destructive/cancel fences
    // (Stop, clear, topic delete) may block persisting the finished reply.
    const isPersistenceCurrent = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      isConversationClearFenceCurrent(
        get(),
        conversationContext.clearGeneration,
        conversationContext.sessionId,
        conversationContext.topicId,
        conversationContext.threadId ?? null,
      );
    const isDeferredBrowserLane = () => {
      const conversationKey = deferredBrowserGenerationLaneKey(
        conversationContext.sessionId,
        conversationContext.topicId,
        conversationContext.threadId,
      );
      return (
        get().deferredBrowserGenerationLanes[conversationKey]?.assistantMessageId === messageId
      );
    };
    // With durable generation disabled a group retrieval still owns the original
    // assistant row, even if the user is now reading a different conversation.
    const groupRetrieval =
      params?.groupId &&
      requestedConversationContext &&
      get().chatLoadingIds.includes(messageId) &&
      isPersistenceCurrent();
    if (!isCurrentConversation() && !isDeferredBrowserLane() && !groupRetrieval) {
      return { content: '', isFunctionCall: false };
    }

    const abortController = internal_toggleChatLoading(
      true,
      messageId,
      n('generateMessage(start)', { messageId, messages }),
      conversationContext.threadId ?? null,
      conversationContext,
    );

    const agentRuntime = resolveConversationAgentRuntime(conversationContext.sessionId);
    // Member/agent-scoped requests pass their own config; otherwise use the
    // conversation session (not the visible activeId).
    const agentConfig = params?.agentConfig || agentRuntime.agentConfig;
    const chatConfig = params?.agentConfig
      ? params.agentConfig.chatConfig || {}
      : agentRuntime.chatConfig;
    const isGroupSession = params?.agentConfig
      ? !!params.groupId || get().activeSessionType === 'group'
      : agentRuntime.isGroupSession;

    // ================================== //
    //   messages uniformly preprocess    //
    // ================================== //
    // 4. handle max_tokens
    agentConfig.params.max_tokens = chatConfig.enableMaxTokens
      ? agentConfig.params.max_tokens
      : undefined;

    // 5. handle reasoning_effort
    agentConfig.params.reasoning_effort = chatConfig.enableReasoningEffort
      ? agentConfig.params.reasoning_effort
      : undefined;

    let isFunctionCall = false;
    let persistenceAmbiguous = false;
    let persistenceFailure: { bodyKind: string; httpStatus?: number } | undefined;
    let msgTraceId: string | undefined;
    let output = '';
    let thinking = '';
    let thinkingStartAt: number;
    let duration: number;
    let streamOutcome: 'abort' | 'error' | 'ok' = 'ok';
    let finalized = false;
    // C1: set when the stream failed with a context-overflow signature so the
    // caller can compact once and re-dispatch instead of leaving an error bubble.
    let contextOverflow = false;
    // to upload image
    const uploadTasks: Map<string, Promise<{ id?: string; url?: string }>> = new Map();

    const activeTopic = conversationContext.topicId
      ? topicSelectors.getTopicInContainer(
          conversationContext.sessionId,
          conversationContext.topicId,
        )(get())
      : undefined;
    const isRegularTopicRequest =
      !!conversationContext.topicId &&
      !isGroupSession &&
      !params?.threadId &&
      !params?.inPortalThread &&
      !params?.groupId &&
      !params?.agentId &&
      !messages.some(({ groupId }) => !!groupId);
    const enableHistoryCompaction =
      isRegularTopicRequest &&
      // Overflow recovery must use its new summary even when routine summarization is off.
      (!!chatConfig.enableCompressHistory || !!params?.contextOverflowRetried);
    const historySummaryForRequest = buildHistorySummaryForRequest({
      archives: activeTopic?.metadata?.memoryArchives,
      enableCompressHistory: enableHistoryCompaction,
      enableUserMemoryArchive: chatConfig.enableUserMemoryArchive,
      topicSummary: activeTopic?.historySummary,
    });
    // Two-tier assistant memory for the target agent (member requests carry their own
    // config via params.agentConfig); injected by AgentMemoryProvider, separate from
    // the topic history summary. Absent flag means enabled (default true).
    // Provenance: entries tagged `untrusted` are partitioned into a separate
    // marked section (M2); with none, the docs pass through byte-identical.
    const agentMemoryForRequest =
      chatConfig.enableAssistantMemory === false
        ? {}
        : partitionMemoryByTrust({
            dynamicMemory: normalizeAssistantMemoryText(agentConfig.assistantMemory) || undefined,
            entryOrigins: agentConfig.assistantMemoryMeta?.entryOrigins,
            fixedMemory: (agentConfig.fixedMemory ?? '').trim() || undefined,
          });
    const requestMessages = enableHistoryCompaction
      ? getMessagesAfterHistorySummaryCursor(
          messages,
          activeTopic?.metadata?.historySummaryLastMessageId,
        )
      : messages;
    // the implicit save-memory tool writes to the conversation session's agent;
    // never offer it for group/member requests
    const enableMemoryTool =
      chatConfig.enableAssistantMemory !== false &&
      !isGroupSession &&
      !params?.groupId &&
      !params?.agentId &&
      !messages.some(({ groupId }) => !!groupId);
    const contextExportRequest =
      params?.contextExportRequest ??
      (params?.contextExportCaptureId
        ? get().createContextExportRequest(
            params.contextExportCaptureId,
            params.agentId ? 'member' : 'assistant',
            params.isToolContinuation ? 'tool' : 'initial',
          )
        : undefined);
    try {
      await chatService.createAssistantMessageStream({
        abortController,
        agentMemory: agentMemoryForRequest,
        contextExportRequest,
        enableMemoryTool,
        groupMemberId: isGroupSession ? agentConfig.id : undefined,
        activatedSkillIds: params?.activatedSkillIds,
        params: {
          messages: requestMessages,
          model,
          provider,
          ...agentConfig.params,
          plugins: agentConfig.plugins,
        },
        historySummary: historySummaryForRequest,
        onContextEngineered: ({ engineeredInput, metadata, request }) => {
          if (!isCurrentConversation()) return;
          get().appendContextExportSnapshot({
            ...request,
            engineeredInput,
            metadata,
            redactions: [
              'credentials',
              'transportHeaders',
              'transportOptions',
              'baseUrls',
              'signalsAndCallbacks',
              'storedIdentifiers',
              'traceAndDiagnostics',
              'cacheRouting',
              'inlineMediaData',
            ],
            status: 'capturing',
          });
        },
        onContextSnapshot: (snapshot) => {
          if (!isCurrentConversation()) return;
          get().appendContextExportSnapshot(snapshot);
        },
        onAbort: async (text, interrupt) => {
          // An interrupted browser turn (Stop, lane rewind, lost tab) must not
          // leave a permanent `...` placeholder row: persist whatever streamed
          // so far, or drop the empty row so history never shows a dead bubble.
          // Topic switch no longer aborts deferred lanes, so this path is Stop
          // or a WebKit/Chromium fetch interrupt (`Load failed` / `Failed to fetch`).
          streamOutcome = 'abort';
          const conversationKey = deferredBrowserGenerationLaneKey(
            conversationContext.sessionId,
            conversationContext.topicId,
            conversationContext.threadId,
          );
          logGenerationDebugClientSafe('fetch_stream_interrupted', {
            classifiedAs: 'abort',
            errorClass: interrupt?.errorClass,
            errorKind: interrupt?.errorKind ?? 'abort',
            hasOutput: Boolean(text),
            outputChars: text.length,
            signalAborted: abortController?.signal.aborted === true,
            spanId: get().deferredBrowserGenerationLanes[conversationKey]?.spanId,
            stillCurrent: isCurrentConversation(),
            visible:
              typeof document === 'undefined' ? true : document.visibilityState === 'visible',
          });
          if (!isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot)) return;
          if (text) {
            await internal_updateMessageContent(messageId, text, {
              conversationContext,
              model,
              provider,
              reasoning: !!thinking ? { content: thinking, duration } : undefined,
            }).catch(() => undefined);
          } else {
            await get()
              .internal_deleteMessage(messageId)
              .catch(() => undefined);
          }
        },
        toolCacheDebug: params?.toolCacheDebug,
        trace: {
          traceId: params?.traceId,
          sessionId: conversationContext.sessionId,
          topicId: conversationContext.topicId ?? undefined,
          traceName: TraceNameMap.Conversation,
        },
        isWelcomeQuestion: params?.isWelcomeQuestion,
        onErrorHandle: async (error) => {
          // Persist the failure even if the user navigated away, so the row does
          // not stay a `...` placeholder; only the in-app surface (context
          // snapshot + refresh) requires the conversation to still be active.
          streamOutcome = 'error';
          if (isContextOverflowError(error)) contextOverflow = true;
          const conversationKey = deferredBrowserGenerationLaneKey(
            conversationContext.sessionId,
            conversationContext.topicId,
            conversationContext.threadId,
          );
          logGenerationDebugClientSafe('fetch_stream_error', {
            classifiedAs: 'error',
            contextOverflow: contextOverflow || undefined,
            errorClass:
              error.body && typeof error.body === 'object'
                ? (error.body as { name?: string }).name
                : undefined,
            errorKind: 'other',
            hasOutput: Boolean(output),
            outputChars: output.length,
            spanId: get().deferredBrowserGenerationLanes[conversationKey]?.spanId,
            stillCurrent: isCurrentConversation(),
            visible:
              typeof document === 'undefined' ? true : document.visibilityState === 'visible',
          });
          if (!isPersistenceCurrent()) return;
          if (contextExportRequest && isCurrentConversation()) {
            get().appendContextExportSnapshot({
              ...contextExportRequest,
              error: `Provider request failed: ${String(error.type)}`,
              redactions: [
                'credentials',
                'transportHeaders',
                'transportOptions',
                'baseUrls',
                'signalsAndCallbacks',
                'storedIdentifiers',
                'traceAndDiagnostics',
                'cacheRouting',
                'inlineMediaData',
              ],
              status: 'error',
            });
          }
          await messageService.updateMessageError(messageId, error);
          if (isCurrentConversation()) await refreshMessages(conversationContext);
        },
        onFinish: async (
          content,
          { traceId, observationId, toolCalls, reasoning, grounding, usage, speed, type },
        ) => {
          if (!isPersistenceCurrent()) return;
          msgTraceId = traceId ?? undefined;

          // 等待所有图片上传完成
          let finalImages: ChatImageItem[] = [];

          if (uploadTasks.size > 0) {
            try {
              // 等待所有上传任务完成
              const uploadResults = await Promise.all(uploadTasks.values());

              // 使用上传后的 S3 URL 替换原始图像数据
              finalImages = uploadResults.filter((i) => !!i.url) as ChatImageItem[];
            } catch (error) {
              console.error('Error waiting for image uploads:', error);
            }
          }
          if (!isPersistenceCurrent()) return;

          let parsedToolCalls = toolCalls;
          if (parsedToolCalls && parsedToolCalls.length > 0) {
            internal_toggleToolCallingStreaming(messageId, undefined);
            parsedToolCalls = parsedToolCalls.map((item) => ({
              ...item,
              function: {
                ...item.function,
                arguments: !!item.function.arguments ? item.function.arguments : '{}',
              },
            }));
            isFunctionCall = true;
          }

          const rememberedEstimate = consumeDispatchTokenEstimate(messageId);
          if (rememberedEstimate) {
            void reportTokenCalibration({
              actualInputTokens: usage?.totalInputTokens,
              eligible: rememberedEstimate.eligible,
              model: rememberedEstimate.model,
              provider: rememberedEstimate.provider,
              uncalibratedInputTokens: rememberedEstimate.uncalibratedInputTokens,
            });
          }

          if (
            isEmptyCompletionAtContextCeiling({
              content,
              contextWindowTokens: getListedModelContextWindowTokens(model, provider),
              reasoning,
              toolCalls: parsedToolCalls,
              usage,
            })
          ) {
            streamOutcome = 'error';
            contextOverflow = true;
            const error = createEmptyCompletionAtContextCeilingError({
              contextWindowTokens: getListedModelContextWindowTokens(model, provider),
              totalInputTokens: usage?.totalInputTokens,
              totalOutputTokens: usage?.totalOutputTokens ?? 0,
            });
            if (contextExportRequest && isCurrentConversation()) {
              get().appendContextExportSnapshot({
                ...contextExportRequest,
                error: `Provider request failed: ${String(error.type)}`,
                redactions: [
                  'credentials',
                  'transportHeaders',
                  'transportOptions',
                  'baseUrls',
                  'signalsAndCallbacks',
                  'storedIdentifiers',
                  'traceAndDiagnostics',
                  'cacheRouting',
                  'inlineMediaData',
                ],
                status: 'error',
              });
            }
            await internal_updateMessageContent(messageId, content, {
              reasoning: !!reasoning ? { ...reasoning, duration } : undefined,
              search: !!grounding?.citations ? grounding : undefined,
              imageList: finalImages.length > 0 ? finalImages : undefined,
              metadata: speed ? { ...usage, ...speed } : usage,
              model,
              observationId: observationId ?? undefined,
              provider,
              persistenceRecovery: 'assistant_finalization',
              traceId: traceId ?? undefined,
              conversationContext,
            });
            await messageService.updateMessageError(messageId, error);
            if (isCurrentConversation()) await refreshMessages(conversationContext);
            // Force another compact attempt after a ceiling miss (failed idempotency
            // keys are now retired so this can create a new Graphile job).
            void get().triggerTokenThresholdMemoryCompaction().catch(console.error);
            return;
          }

          // update the content after fetch result
          const finalization = await internal_updateMessageContent(messageId, content, {
            toolCalls: parsedToolCalls,
            reasoning: !!reasoning ? { ...reasoning, duration } : undefined,
            search: !!grounding?.citations ? grounding : undefined,
            imageList: finalImages.length > 0 ? finalImages : undefined,
            metadata: speed ? { ...usage, ...speed } : usage,
            model,
            observationId: observationId ?? undefined,
            provider,
            persistenceRecovery: 'assistant_finalization',
            traceId: traceId ?? undefined,
            conversationContext,
          });
          persistenceAmbiguous = finalization.persistenceAmbiguous;
          persistenceFailure = finalization.failure;
          // fetchSSE can also call onFinish after an error or interruption.
          finalized =
            type === 'done' &&
            !persistenceAmbiguous &&
            (!!content.trim() || !!parsedToolCalls?.length || finalImages.length > 0);
        },
        onMessageHandle: async (chunk) => {
          if (!isPersistenceCurrent()) return;
          switch (chunk.type) {
            case 'grounding': {
              // if there is no citations, then stop
              if (
                !chunk.grounding ||
                !chunk.grounding.citations ||
                chunk.grounding.citations.length <= 0
              )
                return;

              internal_dispatchMessage(
                {
                  id: messageId,
                  type: 'updateMessage',
                  value: {
                    search: {
                      citations: chunk.grounding.citations,
                      searchQueries: chunk.grounding.searchQueries,
                    },
                  },
                },
                dispatchContext,
              );
              break;
            }

            case 'base64_image': {
              internal_dispatchMessage(
                {
                  id: messageId,
                  type: 'updateMessage',
                  value: {
                    imageList: chunk.images.map((i) => ({ id: i.id, url: i.data, alt: i.id })),
                  },
                },
                dispatchContext,
              );
              const image = chunk.image;

              const task = getFileStoreState()
                .uploadBase64FileWithProgress(image.data)
                .then((value) => ({
                  id: value?.id,
                  url: value?.url,
                  alt: value?.filename || value?.id,
                }));

              uploadTasks.set(image.id, task);

              break;
            }

            case 'text': {
              output += chunk.text;

              // if there is no duration, it means the end of reasoning
              if (!duration) {
                duration = Date.now() - thinkingStartAt;

                const isInChatReasoning = chatSelectors.isMessageInChatReasoning(messageId)(get());
                if (isInChatReasoning) {
                  internal_toggleChatReasoning(
                    false,
                    messageId,
                    n('toggleChatReasoning/false') as string,
                  );
                }
              }

              internal_dispatchMessage(
                {
                  id: messageId,
                  type: 'updateMessage',
                  value: {
                    content: output,
                    reasoning: !!thinking ? { content: thinking, duration } : undefined,
                  },
                },
                dispatchContext,
              );
              break;
            }

            case 'reasoning': {
              // if there is no thinkingStartAt, it means the start of reasoning
              if (!thinkingStartAt) {
                thinkingStartAt = Date.now();
                internal_toggleChatReasoning(
                  true,
                  messageId,
                  n('toggleChatReasoning/true') as string,
                );
              }

              thinking += chunk.text;

              internal_dispatchMessage(
                {
                  id: messageId,
                  type: 'updateMessage',
                  value: { reasoning: { content: thinking } },
                },
                dispatchContext,
              );
              break;
            }

            // is this message is just a tool call
            case 'tool_calls': {
              internal_toggleToolCallingStreaming(messageId, chunk.isAnimationActives);
              internal_dispatchMessage(
                {
                  id: messageId,
                  type: 'updateMessage',
                  value: { tools: get().internal_transformToolCalls(chunk.tool_calls) },
                },
                dispatchContext,
              );
              isFunctionCall = true;
            }
          }
        },
      });
    } finally {
      if (params?.isToolContinuation) {
        const conversationKey = deferredBrowserGenerationLaneKey(
          conversationContext.sessionId,
          conversationContext.topicId,
          conversationContext.threadId,
        );
        logGenerationDebugClientSafe('exec_runtime_settled', {
          kind: 'continue',
          outcome: streamOutcome,
          spanId: get().deferredBrowserGenerationLanes[conversationKey]?.spanId,
          stillCurrent: isCurrentConversation(),
        });
      }
      if (isPersistenceCurrent()) {
        internal_toggleToolCallingStreaming(messageId, undefined);
        internal_toggleChatReasoning(
          false,
          messageId,
          n('generateMessage(reasoningEnd)') as string,
        );
        internal_toggleChatLoading(
          false,
          messageId,
          n('generateMessage(end)') as string,
          conversationContext.threadId ?? null,
          conversationContext,
        );
      }
    }

    return {
      isFunctionCall,
      finalized:
        finalized &&
        streamOutcome === 'ok' &&
        !abortController?.signal.aborted &&
        isPersistenceCurrent(),
      contextOverflow,
      persistenceAmbiguous,
      persistenceFailure,
      traceId: msgTraceId,
      content: output,
    };
  },

  internal_resendMessage: async (
    messageId,
    { traceId, messages: outChats, threadId: outThreadId, inPortalThread } = {},
  ) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const debugSpanId = createGenerationDebugSpanId();
    const chats = outChats ?? chatSelectors.mainAIChats(get());
    const anchor = resolveRetryAnchor(chats, messageId);
    if (!anchor || get().messageRetryingIds.length > 0) {
      logGenerationDebugClientSafe('regenerate_early_return', {
        reason: !anchor ? 'noAnchor' : 'retrying',
        spanId: debugSpanId,
      });
      return;
    }
    logGenerationDebugClientSafe('regenerate_started', {
      messageIdHash: await hashGenerationDebugClientValue(anchor.message.id),
      spanId: debugSpanId,
    });

    const state = get();
    const activeId = state.activeId;
    const activeTopicId = state.activeTopicId;
    const requestedGeneration = state.conversationClearGeneration;
    // Full clear fence (global + topic tombstone + lane epoch): topic deletion
    // never bumps the global epoch, so only the resolved fence detects it
    // before the late in-flight registration or attach below.
    const requestedFenceThreadId = outThreadId ?? state.activeThreadId ?? null;
    const requestedClearFence = resolveConversationClearGeneration(
      state,
      activeId,
      activeTopicId,
      requestedFenceThreadId,
      'regenerate',
    );
    const isCurrentConversation = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      get().conversationClearGeneration === requestedGeneration &&
      get().activeId === activeId &&
      get().activeTopicId === activeTopicId &&
      isConversationClearFenceCurrent(
        get(),
        requestedClearFence,
        activeId,
        activeTopicId,
        requestedFenceThreadId,
        'regenerate',
      );
    const expectedConversationVersion = await messageService.getConversationVersion();
    if (!isCurrentConversation()) {
      logGenerationDebugClientSafe('regenerate_early_return', {
        reason: 'notCurrent',
        spanId: debugSpanId,
      });
      return;
    }
    const contextMessages = chats.slice(0, anchor.index + 1);
    const tailMessages = chats.slice(anchor.index + 1);
    const chatKey = messageMapKey(activeId, activeTopicId);
    const currentMessages = state.messagesMap[chatKey] || [];
    const currentThreads = activeTopicId ? state.threadMaps[activeTopicId] || [] : [];
    const optimisticRewind = collectDependentRewindIds(
      tailMessages.map(({ id }) => id),
      currentMessages,
      currentThreads,
    );
    const originalMessages = currentMessages;
    const originalThreads = currentThreads;
    const originalActiveThreadId = state.activeThreadId;
    const originalPortalThreadId = state.portalThreadId;
    const originalThreadStartMessageId = state.threadStartMessageId;
    const originalShowPortal = state.showPortal;
    const originalPortalMessageDetail = state.portalMessageDetail;
    const originalPortalToolMessage = state.portalToolMessage;
    const originalSendMessageOperation = state.mainSendMessageOperations[chatKey];
    const isGroupChat = state.activeSessionType === 'group' || !!anchor.message.groupId;
    const groupId = anchor.message.groupId || activeId;
    const supervisorTodoKey = messageMapKey(groupId, activeTopicId);
    const originalSupervisorTodos = state.supervisorTodos[supervisorTodoKey];
    const requestedThreadId = outThreadId ?? state.activeThreadId;
    const retryLaneKey = laneScopedClearKey(activeId, activeTopicId, requestedThreadId ?? null);
    const discardedIds = optimisticRewind.messageIds;
    const discardedThreadIds = optimisticRewind.threadIds;
    let rewindPersisted = false;

    set(
      { messageRetryingIds: [...state.messageRetryingIds, anchor.message.id] },
      false,
      n('retryMessage/start'),
    );

    try {
      // Cancel every producer that could append diagnostics or tool output to the discarded tail.
      abortChatLoadingLane(state, retryLaneKey, MESSAGE_CANCEL_FLAT);
      // Plugin API controllers are per-message: abort only the discarded tail so a
      // scoped retry never cancels a sibling lane's tool work.
      for (const id of discardedIds) {
        state.pluginApiAbortControllers[id]?.abort(MESSAGE_CANCEL_FLAT);
      }
      for (const { controllerKey, idsKey } of RETRY_AUX_LOADING_STATE) {
        const ids = state[idsKey];
        if (ids.length > 0 && ids.every((id) => discardedIds.has(id))) {
          state[controllerKey]?.abort(MESSAGE_CANCEL_FLAT);
        }
      }
      await get().cancelAndDetachDurableOps({
        groupId: isGroupChat ? groupId : undefined,
        sessionId: activeId,
        threadId: requestedThreadId,
        topicId: activeTopicId,
      });
      const laneMessageIds = get().chatLoadingIds.filter(
        (messageId) => get().chatLoadingLaneByMessageId[messageId] === retryLaneKey,
      );
      for (const messageId of laneMessageIds) {
        get().internal_toggleChatLoading(
          false,
          messageId,
          n('retryMessage/cancelChatLoading'),
          requestedThreadId ?? null,
        );
      }
      const operation = state.mainSendMessageOperations[chatKey];
      if (operation?.isLoading) {
        get().internal_toggleSendMessageOperation(chatKey, false, MESSAGE_CANCEL_FLAT);
      }
      if (isGroupChat) {
        get().internal_cancelSupervisorDecision(groupId);
        get().internal_updateSupervisorTodos(groupId, activeTopicId, []);
      }

      const activeTopic = topicSelectors.currentActiveTopic(get());
      if (activeTopic?.historySummary || activeTopic?.metadata?.historySummaryLastMessageId) {
        await get()
          .internal_invalidateMemoryCompaction([...discardedIds])
          .catch(console.error);
      }
      set(
        produce((draft: RetryMessageDraft) => {
          draft.messagesMap[chatKey] = (draft.messagesMap[chatKey] || []).filter(
            ({ id }) => !discardedIds.has(id),
          );
          if (activeTopicId) {
            draft.threadMaps[activeTopicId] = (draft.threadMaps[activeTopicId] || []).filter(
              ({ id }) => !discardedThreadIds.has(id),
            );
          }

          for (const key of RETRY_LOADING_KEYS) {
            draft[key] = draft[key].filter((id) => !discardedIds.has(id)) as never;
          }
          for (const id of discardedIds) {
            delete draft.toolCallingStreamIds[id];
            delete draft.pluginApiAbortControllers[id];
          }
          const laneCleanup = clearChatLoadingLaneEntries(draft, retryLaneKey);
          draft.chatLoadingAbortControllersByLane = laneCleanup.chatLoadingAbortControllersByLane;
          draft.chatLoadingIds = laneCleanup.chatLoadingIds;
          draft.chatLoadingIdsAbortController = laneCleanup.chatLoadingIdsAbortController;
          draft.chatLoadingLaneByMessageId = laneCleanup.chatLoadingLaneByMessageId;
          if (draft.messageInToolsCallingIds.length === 0) {
            draft.messageInToolsCallingIdsAbortController = undefined;
          }
          if (draft.reasoningLoadingIds.length === 0) {
            draft.reasoningLoadingIdsAbortController = undefined;
          }
          if (draft.searchWorkflowLoadingIds.length === 0) {
            draft.searchWorkflowLoadingIdsAbortController = undefined;
          }
          draft.threadLoadingIds = draft.threadLoadingIds.filter(
            (id) => !discardedThreadIds.has(id),
          );
          if (draft.mainSendMessageOperations[chatKey]) {
            draft.mainSendMessageOperations[chatKey].inputSendErrorMsg = undefined;
          }

          if (draft.portalMessageDetail && discardedIds.has(draft.portalMessageDetail)) {
            draft.portalMessageDetail = undefined;
            draft.showPortal = false;
          }
          if (draft.portalToolMessage && discardedIds.has(draft.portalToolMessage.id)) {
            draft.portalToolMessage = undefined;
            draft.showPortal = false;
          }

          if (draft.activeThreadId && discardedThreadIds.has(draft.activeThreadId)) {
            draft.activeThreadId = undefined;
          }
          if (draft.portalThreadId && discardedThreadIds.has(draft.portalThreadId)) {
            draft.portalThreadId = undefined;
            draft.threadStartMessageId = undefined;
            draft.showPortal = false;
          }
        }),
        false,
        n('retryMessage/optimisticRewind'),
      );

      const persistentTailIds = tailMessages
        .map(({ id }) => id)
        .filter((id) => !id.startsWith('tmp_'));
      const persisted =
        persistentTailIds.length > 0
          ? await messageService.rewindMessages(persistentTailIds)
          : { messageIds: [], threadIds: [] };
      rewindPersisted = true;
      if (
        persisted.messageIds.length &&
        !isGroupChat &&
        isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot)
      ) {
        // Removing a later user turn also removes drafts anchored to it.
        void mutateAccountSWR(
          messageQueueKey(accountMutationSnapshot.scope, {
            sessionId: activeId,
            threadId: requestedThreadId,
            topicId: activeTopicId,
          }),
        ).catch(console.error);
      }
      if (!isCurrentConversation()) return;

      await get().internal_ensureReportedInputTokenFloorWatermark().catch(console.error);
      if (!isCurrentConversation()) return;

      // The database is authoritative and may discover dependent threads not present in this tab.
      if (persisted.messageIds.length > 0 || persisted.threadIds.length > 0) {
        const persistedMessageIds = new Set(persisted.messageIds);
        const persistedThreadIds = new Set(persisted.threadIds);
        const isOriginalChatActive =
          get().activeId === activeId && get().activeTopicId === activeTopicId;
        set(
          produce((draft: RetryMessageDraft) => {
            draft.messagesMap[chatKey] = (draft.messagesMap[chatKey] || []).filter(
              ({ id }) => !persistedMessageIds.has(id),
            );
            if (activeTopicId) {
              draft.threadMaps[activeTopicId] = (draft.threadMaps[activeTopicId] || []).filter(
                ({ id }) => !persistedThreadIds.has(id),
              );
            }
            if (isOriginalChatActive) {
              if (draft.activeThreadId && persistedThreadIds.has(draft.activeThreadId)) {
                draft.activeThreadId = undefined;
              }
              if (draft.portalThreadId && persistedThreadIds.has(draft.portalThreadId)) {
                draft.portalThreadId = undefined;
                draft.threadStartMessageId = undefined;
                draft.showPortal = false;
              }
              if (draft.portalMessageDetail && persistedMessageIds.has(draft.portalMessageDetail)) {
                draft.portalMessageDetail = undefined;
                draft.showPortal = false;
              }
              if (draft.portalToolMessage && persistedMessageIds.has(draft.portalToolMessage.id)) {
                draft.portalToolMessage = undefined;
                draft.showPortal = false;
              }
            }
          }),
          false,
          n('retryMessage/reconcile'),
        );
      }

      // Do not refresh or write into whichever chat the user navigated to mid-rewind.
      if (!isCurrentConversation()) return;

      await Promise.all([get().refreshMessages(), get().refreshThreads()]);

      if (!isCurrentConversation()) return;

      if (isGroupChat) {
        await get().internal_routeGroupUserMessage(
          groupId,
          { content: anchor.message.content, targetId: anchor.message.targetId },
          true,
          expectedConversationVersion,
        );
        return;
      }

      const threadId =
        anchor.message.threadId ?? (tailMessages.length === 0 ? requestedThreadId : undefined);

      const agentConfig = agentSelectors.currentAgentConfig(getAgentStoreState());
      const chatConfig = agentChatConfigSelectors.currentChatConfig(getAgentStoreState());
      let durableEnqueueAttempted = false;
      const enableHistoryCompaction =
        !!activeTopicId &&
        get().activeSessionType !== 'group' &&
        !threadId &&
        !!chatConfig.enableCompressHistory;
      if (
        isClientDurableConversationGenerationEnabled() &&
        agentConfig.model &&
        agentConfig.provider
      ) {
        const regenerateIdempotencyKey = conversationGenerationRequestKey(
          'regenerate',
          nanoid(),
          anchor.message.id,
        );
        durableEnqueueAttempted = true;
        const enqueueLaneKey = laneScopedClearKey(activeId, activeTopicId, threadId ?? null);
        set(
          (state) =>
            trackDurableEnqueue(state, enqueueLaneKey, {
              idempotencyKey: regenerateIdempotencyKey,
              kind: 'regenerate',
            }),
          false,
          n('retryMessage/trackDurableEnqueue'),
        );
        let enqueueResult: Awaited<ReturnType<typeof tryEnqueueConversationGeneration>> | undefined;
        try {
          enqueueResult = await tryEnqueueConversationGeneration({
            config: buildDurableConversationConfig({
              agentConfig: {
                ...agentConfig,
                model: agentConfig.model,
                provider: agentConfig.provider,
              },
              chatConfig,
              enableMemoryTool:
                chatConfig.enableAssistantMemory !== false && get().activeSessionType !== 'group',
              fetchOnClient: aiProviderSelectors.isProviderFetchOnClient(agentConfig.provider)(
                getAiInfraStoreState(),
              ),
              historySummary: buildHistorySummaryForRequest({
                archives: activeTopic?.metadata?.memoryArchives,
                enableCompressHistory: enableHistoryCompaction,
                enableUserMemoryArchive: chatConfig.enableUserMemoryArchive,
                topicSummary: activeTopic?.historySummary,
              }),
              historySummaryLastMessageId: enableHistoryCompaction
                ? activeTopic?.metadata?.historySummaryLastMessageId
                : undefined,
              imageGeneration: getDurableImageGenerationSnapshot(agentConfig.plugins),
              locale: globalHelpers.getCurrentLanguage(),
              ragQuery: get().internal_shouldUseRAG() ? anchor.message.content : undefined,
              systemRole: agentSelectors.currentAgentSystemRole(getAgentStoreState()),
            }),
            conversationVersion: expectedConversationVersion,
            debugSpanId,
            expectedConversationVersion,
            idempotencyKey: regenerateIdempotencyKey,
            kind: 'regenerate',
            parentMessageId: anchor.message.id,
            replaceActive: true,
            sessionId: activeId === INBOX_SESSION_ID ? undefined : activeId,
            threadId: threadId ?? undefined,
            topicId: activeTopicId ?? undefined,
            userMessageId: anchor.message.id,
          });
          const operation = asConversationGenerationOperation(enqueueResult);
          if (operation && isCurrentConversation()) {
            logGenerationDebugClientSafe('regenerate_enqueue_settled', {
              fellThroughToBrowser: false,
              outcome: 'attached',
              recovered: Boolean(operation),
              spanId: debugSpanId,
            });
            get().attachConversationGeneration({
              assistantMessageId: operation.assistantMessageId || undefined,
              clearGeneration: requestedClearFence,
              generation: get().conversationNavigationGeneration,
              kind: operation.kind,
              lane: operation.lane,
              laneGeneration: operation.laneGeneration,
              operationId: operation.id,
              revision: operation.revision,
              sessionId: activeId,
              threadId: operation.threadId || undefined,
              topicId: activeTopicId,
              userScope: accountMutationSnapshot.scope,
            });
          }
        } catch (error) {
          if (isManagedOpenAIImageConfigurationError(error)) {
            const { notification } = await import('@/components/AntdStaticMethods');
            notification.error({ message: error.message });
            return;
          }
          throw error;
        } finally {
          set(
            (state) => untrackDurableEnqueue(state, enqueueLaneKey, regenerateIdempotencyKey),
            false,
            n('retryMessage/untrackDurableEnqueue'),
          );
        }
        const operation = asConversationGenerationOperation(enqueueResult);
        if (!isCurrentConversation()) {
          // A destructive action (e.g. topic delete) landed while the enqueue
          // was in flight: cancel the orphaned operation instead of attaching
          // it or falling through to a legacy regeneration.
          if (operation) {
            get().detachConversationGeneration(operation.id);
            await conversationGenerationService.cancel(operation.id).catch(() => undefined);
            logGenerationDebugClientSafe('regenerate_enqueue_settled', {
              fellThroughToBrowser: false,
              outcome: 'fenced_cancel',
              recovered: true,
              spanId: debugSpanId,
            });
            return;
          }
          if (
            !isConversationGenerationDeferred(enqueueResult) ||
            !isConversationClearFenceCurrent(
              get(),
              requestedClearFence,
              activeId,
              activeTopicId,
              requestedFenceThreadId,
              'regenerate',
            )
          ) {
            logGenerationDebugClientSafe('regenerate_enqueue_settled', {
              fellThroughToBrowser: false,
              outcome: 'fenced_cancel',
              recovered: false,
              spanId: debugSpanId,
            });
            return;
          }
        }
        if (operation) {
          await get().refreshMessages();
          return;
        }
      }

      logGenerationDebugClientSafe('regenerate_enqueue_settled', {
        durableEnqueueAttempted,
        fellThroughToBrowser: true,
        outcome: 'browser_fallback',
        spanId: debugSpanId,
      });
      await get().internal_coreProcessMessage(contextMessages, anchor.message.id, {
        conversationContext: {
          clearGeneration: requestedClearFence,
          generation: get().conversationNavigationGeneration,
          sessionId: activeId,
          threadId: threadId ?? null,
          topicId: activeTopicId,
        },
        expectedConversationVersion,
        traceId,
        ragQuery: get().internal_shouldUseRAG() ? anchor.message.content : undefined,
        threadId,
        inPortalThread: inPortalThread && !!threadId,
      });
    } catch (error) {
      if (!isCurrentConversation()) return;

      if (!rewindPersisted) {
        const isOriginalChatActive =
          get().activeId === activeId && get().activeTopicId === activeTopicId;
        set(
          produce((draft: RetryMessageDraft) => {
            draft.messagesMap[chatKey] = originalMessages;
            if (activeTopicId) draft.threadMaps[activeTopicId] = originalThreads;
            if (isOriginalChatActive) {
              draft.activeThreadId = originalActiveThreadId;
              draft.portalThreadId = originalPortalThreadId;
              draft.threadStartMessageId = originalThreadStartMessageId;
              draft.showPortal = originalShowPortal;
              draft.portalMessageDetail = originalPortalMessageDetail;
              draft.portalToolMessage = originalPortalToolMessage;
            }
            if (originalSendMessageOperation) {
              draft.mainSendMessageOperations[chatKey] = originalSendMessageOperation;
            }
            if (isGroupChat) {
              draft.supervisorTodos[supervisorTodoKey] = originalSupervisorTodos || [];
            }
          }),
          false,
          n('retryMessage/rollback'),
        );
      }
      if (isCurrentConversation()) {
        await Promise.allSettled([
          get().refreshMessages(),
          get().refreshThreads(),
          rewindPersisted ? Promise.resolve() : get().refreshTopic(),
        ]);
      }
      console.error(
        rewindPersisted
          ? 'Conversation was rewound, but regeneration failed:'
          : 'Failed to rewind conversation before retrying:',
        error,
      );
    } finally {
      set(
        {
          messageRetryingIds: get().messageRetryingIds.filter((id) => id !== anchor.message.id),
        },
        false,
        n('retryMessage/end'),
      );
    }
  },

  // ----- Loading ------- //
  internal_toggleChatLoading: (loading, id, action, scopeThreadId = null, laneContext) => {
    const { activeId, activeTopicId } = get();
    const computedLaneKey = laneScopedClearKey(
      laneContext?.sessionId ?? activeId,
      laneContext?.topicId ?? activeTopicId,
      scopeThreadId ?? null,
    );
    const storedLaneKey = !loading && id ? get().chatLoadingLaneByMessageId[id] : undefined;
    const laneKey = storedLaneKey ?? computedLaneKey;

    if (loading) {
      window.addEventListener('beforeunload', preventLeavingFn);

      const abortController = new AbortController();
      set(
        (state) => {
          const nextLaneByMessageId = { ...state.chatLoadingLaneByMessageId };
          if (id) nextLaneByMessageId[id] = laneKey;

          return {
            chatLoadingAbortControllersByLane: {
              ...state.chatLoadingAbortControllersByLane,
              [laneKey]: abortController,
            },
            chatLoadingIds: toggleBooleanList(state.chatLoadingIds, id!, loading),
            chatLoadingIdsAbortController: abortController,
            chatLoadingLaneByMessageId: nextLaneByMessageId,
          };
        },
        false,
        action,
      );

      return abortController;
    }

    if (!id) {
      set(
        (state) => {
          const laneMessageIds = state.chatLoadingIds.filter(
            (messageId) => state.chatLoadingLaneByMessageId[messageId] === laneKey,
          );
          const nextLaneByMessageId = { ...state.chatLoadingLaneByMessageId };
          for (const messageId of laneMessageIds) {
            delete nextLaneByMessageId[messageId];
          }
          const nextLaneControllers = { ...state.chatLoadingAbortControllersByLane };
          delete nextLaneControllers[laneKey];

          return {
            chatLoadingAbortControllersByLane: nextLaneControllers,
            chatLoadingIds: state.chatLoadingIds.filter(
              (messageId) => state.chatLoadingLaneByMessageId[messageId] !== laneKey,
            ),
            chatLoadingIdsAbortController: undefined,
            chatLoadingLaneByMessageId: nextLaneByMessageId,
          };
        },
        false,
        action,
      );
    } else {
      set(
        (state) => {
          const nextIds = toggleBooleanList(state.chatLoadingIds, id, loading);
          const nextLaneByMessageId = { ...state.chatLoadingLaneByMessageId };
          if (!loading) delete nextLaneByMessageId[id];

          const laneStillLoading = nextIds.some(
            (messageId) => nextLaneByMessageId[messageId] === laneKey,
          );
          const nextLaneControllers = { ...state.chatLoadingAbortControllersByLane };
          if (!laneStillLoading) delete nextLaneControllers[laneKey];

          const globalStillLoading = nextIds.length > 0;

          return {
            chatLoadingAbortControllersByLane: nextLaneControllers,
            chatLoadingIds: nextIds,
            chatLoadingIdsAbortController: globalStillLoading
              ? state.chatLoadingIdsAbortController
              : undefined,
            chatLoadingLaneByMessageId: nextLaneByMessageId,
          };
        },
        false,
        action,
      );
    }

    const nextState = get();
    if (!hasProtectedChatLoadingWork(nextState)) {
      window.removeEventListener('beforeunload', preventLeavingFn);
    }
  },
  internal_toggleMessageInToolsCalling: (loading, id) => {
    return get().internal_toggleLoadingArrays('messageInToolsCallingIds', loading, id);
  },
  internal_toggleChatReasoning: (loading, id, action) => {
    return get().internal_toggleLoadingArrays('reasoningLoadingIds', loading, id, action);
  },
  internal_toggleToolCallingStreaming: (id, streaming) => {
    set(
      {
        toolCallingStreamIds: produce(get().toolCallingStreamIds, (draft) => {
          if (!!streaming) {
            draft[id] = streaming;
          } else {
            delete draft[id];
          }
        }),
      },

      false,
      `toggleToolCallingStreaming/${!!streaming ? 'start' : 'end'}`,
    );
  },

  internal_toggleSearchWorkflow: (loading, id) => {
    return get().internal_toggleLoadingArrays('searchWorkflowLoadingIds', loading, id);
  },
});
