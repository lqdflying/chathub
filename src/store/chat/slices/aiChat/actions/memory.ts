import { applyToolResultWireContent } from '@lobechat/context-engine';
import { chainSummaryHistory } from '@lobechat/prompts';
import {
  type ChatTopicMetadata,
  type MemoryCompactionResult,
  type MemoryCompactionTrigger,
  TraceNameMap,
  type UIChatMessage,
} from '@lobechat/types';
import { StateCreator } from 'zustand/vanilla';

import {
  CONTEXT_COMPACTION_MAX_BATCH_MESSAGES,
  MAX_PRE_SEND_BATCHES,
  buildOversizedCompactionTurnStub,
  buildSimpleCompletionSampling,
  countCompactionPromptTokens,
  createCompactionFingerprint,
  getCompactionSummarizerInputBudget,
  getContextCompactionWatermarks,
  getMessagesAfterHistorySummaryCursor,
  getSettledCompactionPrefixes,
  parseCompactionSummarizerContextWindow,
  resolvePendingCompactionHistory,
  selectDefaultCompactionPrefix,
  splitCompactionBatches,
} from '@/helpers/contextCompaction';
import { conversationGenerationIdempotencyKey } from '@/helpers/conversationGenerationIdempotency';
import {
  estimateToolResultTruncationRecoveryTokens,
  getContextCompactionMaxSummaryTokens,
} from '@/helpers/contextUsageEstimate';
import { isClientDurableConversationGenerationEnabled } from '@/helpers/durableConversationGeneration';
import { estimateContextUsageAsync } from '@/helpers/estimateContextUsageAsync';
import { getTokenEstimateMultiplier } from '@/services/tokenEstimation';
import { createCompactionSummarizerTimeoutSignal } from '@/helpers/isContextOverflowError';
import {
  getReportedInputTokenFloorBoundaryId,
  withReportedInputTokenFloorMetadata,
} from '@/helpers/reportedContextTokens';
import { getModelContextWindowTokens } from '@/helpers/modelContextWindowTokens';
import {
  createCompactionDebugSpanId,
  hashCompactionDebugClientValue,
  isCompactionDebugClientEnabled,
  logCompactionDebugClientSafe,
} from '@/libs/logger/compactionDebugClient';
import { chatService } from '@/services/chat';
import {
  asConversationGenerationOperation,
  conversationGenerationService,
  tryEnqueueConversationGeneration,
} from '@/services/conversationGeneration';
import { messageService } from '@/services/message';
import { topicService } from '@/services/topic';
import {
  AccountMutationSnapshot,
  captureAccountMutationSnapshot,
  isAccountMutationCurrent,
} from '@/store/accountMutation';
import { agentChatConfigSelectors, agentSelectors } from '@/store/agent/selectors';
import { getAgentStoreState } from '@/store/agent/store';
import { chatSelectors, topicSelectors } from '@/store/chat/selectors';
import type { ChatStore } from '@/store/chat/store';
import {
  isConversationClearFenceCurrent,
  laneScopedClearKey,
  resolveConversationClearGeneration,
  trackDurableEnqueue,
  untrackDurableEnqueue,
} from '@/store/chat/utils/conversationClearGeneration';
import { globalHelpers } from '@/store/global/helpers';
import { useUserStore } from '@/store/user';
import { systemAgentSelectors } from '@/store/user/selectors';
import { encodeAsync } from '@/utils/tokenizer';

const MAX_MEMORY_DEBUG_LOG = 20;
const MAX_MEMORY_ARCHIVES = 24;
const compactionJobs = new Map<string, Promise<MemoryCompactionResult>>();
const compactionCandidateIds = new Map<string, string[]>();
const topicMetadataWriteLocks = new Map<string, Promise<void>>();

const withTopicMetadataWriteLock = async <T>(key: string, task: () => Promise<T>): Promise<T> => {
  const previous = topicMetadataWriteLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = previous.then(
    () => done,
    () => done,
  );
  topicMetadataWriteLocks.set(key, queued);
  try {
    await previous;
    return await task();
  } finally {
    release();
    void queued.then(() => {
      if (topicMetadataWriteLocks.get(key) === queued) {
        topicMetadataWriteLocks.delete(key);
      }
    });
  }
};

const compactionResult = (
  status: MemoryCompactionResult['status'],
  values: Omit<MemoryCompactionResult, 'status'> = {},
): MemoryCompactionResult => ({ status, ...values });

/** Explicit conversation for pre-send compaction. Navigation must not retarget the run. */
export interface MemoryCompactionConversationScope {
  sessionId: string;
  topicId: string;
}

export interface ChatMemoryAction {
  internal_ensureReportedInputTokenFloorWatermark: () => Promise<void>;
  internal_invalidateMemoryCompaction: (messageIds: string[]) => Promise<void>;
  triggerManualMemoryCompaction: (options?: {
    abortController?: AbortController;
    /**
     * D1: emergency context-overflow recovery deliberately overrides the
     * routine compaction switches in both lanes. The switches govern
     * scheduled/manual compaction, not rescuing a send the provider already
     * rejected for window size.
     */
    allowWhenCompactionDisabled?: boolean;
    conversation?: MemoryCompactionConversationScope;
  }) => Promise<MemoryCompactionResult>;
  triggerMessageCountMemoryCompaction: (
    abortController?: AbortController,
    conversation?: MemoryCompactionConversationScope,
  ) => Promise<MemoryCompactionResult>;
  triggerTokenThresholdMemoryCompaction: (
    abortController?: AbortController,
    conversation?: MemoryCompactionConversationScope,
  ) => Promise<MemoryCompactionResult>;
}

const countTextTokens = async (text: string) => {
  try {
    return await encodeAsync(text);
  } catch {
    return text.length;
  }
};

const selectTokenTargetPrefix = async ({
  contextMessages,
  estimatedTokensBefore,
  maxTokens,
  pendingMessages,
  previousSummary,
  targetRatio,
}: {
  contextMessages: UIChatMessage[];
  estimatedTokensBefore: number;
  maxTokens: number;
  pendingMessages: UIChatMessage[];
  previousSummary: string;
  targetRatio: number;
}) => {
  const prefixes = getSettledCompactionPrefixes(pendingMessages);
  if (!prefixes.length) return { messages: [] as UIChatMessage[], targetReachable: false };

  const contextMessageIds = new Set(contextMessages.map(({ id }) => id));
  const previousSummaryTokens = await countTextTokens(previousSummary);
  const summaryMaxTokens = getContextCompactionMaxSummaryTokens(
    agentChatConfigSelectors.assistanceLevel(getAgentStoreState()),
  );
  const summaryGrowthAllowance = Math.max(0, summaryMaxTokens - previousSummaryTokens);
  const targetTokens = maxTokens * targetRatio;

  for (const prefix of prefixes) {
    const removableText = prefix
      .filter(({ id }) => contextMessageIds.has(id))
      // Wire terms: stored tool bodies are sent in full.
      .map((message) =>
        message.role === 'tool' && typeof message.content === 'string'
          ? applyToolResultWireContent(message.content, message)
          : (message.content ?? ''),
      )
      .join('');
    const removableTokens = await countTextTokens(removableText);
    const projectedTokens = estimatedTokensBefore - removableTokens + summaryGrowthAllowance;

    if (projectedTokens <= targetTokens) return { messages: prefix, targetReachable: true };
  }

  return { messages: prefixes.at(-1) ?? [], targetReachable: false };
};

const summarizeBatch = async ({
  abortController,
  messages,
  model,
  previousSummary,
  provider,
  sessionId,
  topicId,
}: {
  abortController?: AbortController;
  messages: UIChatMessage[];
  model: string;
  previousSummary: string;
  provider: string;
  sessionId?: string;
  topicId: string;
}): Promise<string | undefined> => {
  let failed = false;
  let output = '';

  // C4: bound the summarizer call so a hung completion fails the compaction
  // once (empty_or_failed_summary) instead of blocking the send path forever.
  const { signal: summarizerSignal } = createCompactionSummarizerTimeoutSignal(
    abortController?.signal,
  );

  await chatService.fetchPresetTaskResult({
    abortController: { signal: summarizerSignal } as AbortController,
    onError: () => {
      failed = true;
    },
    onFinish: async (text) => {
      output = text;
    },
    params: (() => {
      const summaryMaxTokens = getContextCompactionMaxSummaryTokens(
        agentChatConfigSelectors.assistanceLevel(getAgentStoreState()),
      );
      return {
        ...chainSummaryHistory(messages, previousSummary || undefined, { summaryMaxTokens }),
        ...buildSimpleCompletionSampling({
          model,
          provider,
          summaryMaxTokens,
        }),
        model,
        provider,
        stream: false,
      };
    })(),
    trace: {
      sessionId,
      topicId,
      traceName: TraceNameMap.SummaryHistoryMessages,
    },
  });

  const summary = output.trim();
  return failed || !summary ? undefined : summary;
};

const isRegularTopicCompaction = (state: ChatStore) =>
  state.activeSessionType !== 'group' &&
  !state.activeThreadId &&
  !state.portalThreadId &&
  !chatSelectors.mainTopicAIChats(state).some(({ groupId }) => !!groupId);

async function runCompactionFromStore(
  set: (partial: (state: ChatStore) => Partial<ChatStore>, replace?: false, name?: string) => void,
  get: () => ChatStore,
  trigger: MemoryCompactionTrigger,
  accountMutationSnapshot: AccountMutationSnapshot,
  abortController?: AbortController,
  conversation?: MemoryCompactionConversationScope,
  allowWhenCompactionDisabled?: boolean,
): Promise<MemoryCompactionResult> {
  const state = get();
  const requestedGeneration = state.conversationClearGeneration;
  const requestedInvalidationGeneration = state.memoryCompactionInvalidationGeneration;
  const requestedSessionId = conversation?.sessionId ?? state.activeId;
  const requestedTopicId = conversation?.topicId ?? state.activeTopicId;
  const pinToActiveConversation = !conversation;
  const scopedState: ChatStore = conversation
    ? {
        ...state,
        activeId: conversation.sessionId,
        activeSessionType: state.activeSessionType === 'group' ? undefined : state.activeSessionType,
        activeThreadId: undefined,
        activeTopicId: conversation.topicId,
        inputMessage: '',
        portalThreadId: undefined,
      }
    : state;
  // Full clear fence (global + topic tombstone): topic deletion never bumps the
  // global epoch, so only the resolved fence detects it before registration.
  const requestedClearFence = resolveConversationClearGeneration(
    state,
    requestedSessionId,
    requestedTopicId,
    null,
    'memory_compaction',
  );
  const isCurrentRequest = () =>
    isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
    get().conversationClearGeneration === requestedGeneration &&
    get().memoryCompactionInvalidationGeneration === requestedInvalidationGeneration &&
    (!pinToActiveConversation ||
      (get().activeId === requestedSessionId && get().activeTopicId === requestedTopicId)) &&
    isConversationClearFenceCurrent(
      get(),
      requestedClearFence,
      requestedSessionId,
      requestedTopicId,
      null,
      'memory_compaction',
    );

  const compactionDebugEnabled = isCompactionDebugClientEnabled();
  const debugSpanId = compactionDebugEnabled ? createCompactionDebugSpanId() : undefined;
  const debug: {
    activeModel?: string;
    activeProvider?: string;
    beforeEstimate?: Awaited<ReturnType<typeof estimateContextUsageAsync>>;
    candidateCount?: number;
    effectiveHistoryCount?: number;
    enableCompressHistory?: boolean;
    enableHistoryCount?: boolean;
    enableTokenThresholdAutoCompact?: boolean;
    enableUserMemoryArchive?: boolean;
    excludedByCursor?: number;
    excludedByHistoryCount?: number;
    highWatermark?: number;
    historyCount?: number;
    lowWatermark?: number;
    maxTokens?: number;
    preSendMessageCountCompact?: boolean;
    slicedMessageCount?: number;
    targetReachable?: boolean;
    topicMessageCount?: number;
    truncatedForPreSend?: boolean;
    truncationRecoveryTokens?: number;
  } = {};
  let gateInputBudget: number | undefined;

  const finish = async (
    status: MemoryCompactionResult['status'],
    values: Omit<MemoryCompactionResult, 'status'> = {},
  ): Promise<MemoryCompactionResult> => {
    const result = compactionResult(status, {
      ...values,
      ...(gateInputBudget ? { inputBudget: gateInputBudget } : {}),
    });
    if (!compactionDebugEnabled) return result;
    try {
      const [sessionHash, topicHash] = await Promise.all([
        requestedSessionId ? hashCompactionDebugClientValue(requestedSessionId) : undefined,
        requestedTopicId ? hashCompactionDebugClientValue(requestedTopicId) : undefined,
      ]);
      const totalToken = debug.beforeEstimate?.totalToken ?? result.estimatedTokensBefore;
      const maxTokens = debug.maxTokens;
      const inputBudget = debug.beforeEstimate?.inputBudget;
      logCompactionDebugClientSafe('planner_settled', {
        candidateCount: debug.candidateCount,
        chatsToken: debug.beforeEstimate?.chatsToken,
        effectiveHistoryCount: debug.effectiveHistoryCount,
        enableCompressHistory: debug.enableCompressHistory,
        enableHistoryCount: debug.enableHistoryCount,
        enableTokenThresholdAutoCompact: debug.enableTokenThresholdAutoCompact,
        enableUserMemoryArchive: debug.enableUserMemoryArchive,
        excludedByCursor: debug.excludedByCursor,
        excludedByHistoryCount: debug.excludedByHistoryCount,
        highWatermark: debug.highWatermark ?? result.highWatermark,
        historyCount: debug.historyCount,
        historySummaryToken: debug.beforeEstimate?.historySummaryToken,
        imageTokens: debug.beforeEstimate?.imageTokens,
        inputBudget,
        inputToken: debug.beforeEstimate?.inputToken,
        lowWatermark: debug.lowWatermark ?? result.lowWatermark,
        maxTokens,
        memoryToken: debug.beforeEstimate?.memoryToken,
        model: debug.activeModel,
        multiplier: debug.beforeEstimate?.multiplier,
        path: abortController
          ? 'pre_send'
          : result.reason === 'durable_enqueued'
            ? 'durable_enqueued'
            : 'client_inline',
        preSendMessageCountCompact: debug.preSendMessageCountCompact,
        provider: debug.activeProvider,
        ratio:
          typeof (inputBudget || maxTokens) === 'number' &&
          (inputBudget || maxTokens)! > 0 &&
          typeof totalToken === 'number'
            ? totalToken / (inputBudget || maxTokens)!
            : undefined,
        reservedOutput: debug.beforeEstimate?.reservedOutput,
        reason: result.reason,
        sessionHash,
        slicedMessageCount: debug.slicedMessageCount,
        spanId: debugSpanId,
        status: result.status,
        systemRoleToken: debug.beforeEstimate?.systemRoleToken,
        targetReachable: debug.targetReachable,
        toolsToken: debug.beforeEstimate?.toolsToken,
        uncalibratedTokens: debug.beforeEstimate?.uncalibratedTokens,
        topicHash,
        topicMessageCount: debug.topicMessageCount,
        totalToken,
        trigger,
        truncatedForPreSend: debug.truncatedForPreSend,
        truncationRecoveryTokens: debug.truncationRecoveryTokens,
      });
    } catch {
      // Diagnostics must never interrupt compaction.
    }
    return result;
  };

  if (!requestedSessionId || !requestedTopicId || !isCurrentRequest()) {
    return finish('ineligible', { reason: 'no_active_topic' });
  }
  if (!isRegularTopicCompaction(scopedState)) {
    return finish('ineligible', { reason: 'threads_and_groups_are_not_supported' });
  }
  if (chatSelectors.isAIGenerating(scopedState)) {
    return finish('ineligible', { reason: 'generation_in_progress' });
  }

  const baseAgentState = getAgentStoreState();
  const agentState = conversation
    ? { ...baseAgentState, activeId: conversation.sessionId }
    : baseAgentState;
  const chatConfig = agentChatConfigSelectors.currentChatConfig(agentState);
  const enableHistoryCount = agentChatConfigSelectors.enableHistoryCount(agentState);
  const historyCount = agentChatConfigSelectors.historyCount(agentState);
  debug.enableCompressHistory = !!chatConfig.enableCompressHistory;
  debug.enableHistoryCount = !!enableHistoryCount;
  debug.enableTokenThresholdAutoCompact = !!chatConfig.enableTokenThresholdAutoCompact;
  debug.enableUserMemoryArchive = !!chatConfig.enableUserMemoryArchive;
  debug.historyCount = historyCount;

  // Only message-count compaction needs a limit. Overflow recovery can bypass summarization settings.
  if (
    (!chatConfig.enableCompressHistory && !allowWhenCompactionDisabled) ||
    (trigger === 'message_count' && !enableHistoryCount)
  ) {
    return finish('ineligible', { reason: 'history_compaction_is_disabled' });
  }
  if (trigger === 'token_threshold' && !chatConfig.enableTokenThresholdAutoCompact) {
    return finish('ineligible', { reason: 'token_auto_compaction_is_disabled' });
  }

  let topic =
    requestedSessionId && requestedTopicId
      ? topicSelectors.getTopicInContainer(requestedSessionId, requestedTopicId)(scopedState)
      : topicSelectors.currentActiveTopic(scopedState);
  if (!topic && conversation && requestedSessionId && requestedTopicId) {
    try {
      await get().refreshTopic({
        accountMutationSnapshot,
        containerId: requestedSessionId,
      });
    } catch {
      // Fall through to topic_not_loaded when the map is still empty.
    }
    const refreshedState = get();
    topic = topicSelectors.getTopicInContainer(
      requestedSessionId,
      requestedTopicId,
    )({
      ...refreshedState,
      activeId: conversation.sessionId,
      activeTopicId: conversation.topicId,
    });
    if (topic) {
      Object.assign(scopedState, {
        ...refreshedState,
        activeId: conversation.sessionId,
        activeTopicId: conversation.topicId,
        inputMessage: '',
      });
    }
  }
  if (!topic) return finish('ineligible', { reason: 'topic_not_loaded' });

  const mainMessages = chatSelectors.mainTopicAIChats(scopedState);
  const pending = resolvePendingCompactionHistory({
    cursorId: topic.metadata?.historySummaryLastMessageId,
    historySummary: topic.historySummary,
    messages: mainMessages,
  });
  const { high, low } = getContextCompactionWatermarks(chatConfig.contextCompactThreshold);
  debug.highWatermark = high;
  debug.lowWatermark = low;
  debug.topicMessageCount = mainMessages.length;
  let candidateMessages: UIChatMessage[] = [];
  let targetReachable = true;

  if (trigger !== 'token_threshold') {
    candidateMessages = selectDefaultCompactionPrefix(
      pending.pendingMessages,
      trigger,
      historyCount,
    );
    if (pending.rebuildingSummary) {
      candidateMessages = getSettledCompactionPrefixes(pending.pendingMessages).at(-1) ?? [];
    }
    if (!candidateMessages.length) {
      debug.candidateCount = 0;
      return finish('not_needed', {
        highWatermark: high,
        lowWatermark: low,
        reason: 'no_settled_turn_available',
      });
    }
  }

  const { model: estimateModel, provider: estimateProvider } =
    agentSelectors.currentAgentConfig(agentState);
  const estimateMultiplier = await getTokenEstimateMultiplier(estimateProvider, estimateModel);
  const beforeEstimate = await estimateContextUsageAsync({
    agentState,
    chatState: scopedState,
    multiplier: estimateMultiplier,
  });
  gateInputBudget = beforeEstimate.inputBudget || undefined;
  debug.beforeEstimate = beforeEstimate;
  debug.slicedMessageCount = beforeEstimate.contextMessages.length;
  debug.effectiveHistoryCount = beforeEstimate.effectiveHistoryCount;
  debug.excludedByHistoryCount = Math.max(
    0,
    pending.pendingMessages.length - beforeEstimate.contextMessages.length,
  );
  debug.preSendMessageCountCompact = trigger === 'message_count' && !!abortController;
  if (trigger === 'message_count') {
    // Re-select against the token-budget-aware window so large-context expands are respected.
    candidateMessages = selectDefaultCompactionPrefix(
      pending.pendingMessages,
      trigger,
      beforeEstimate.effectiveHistoryCount || historyCount,
    );
    if (pending.rebuildingSummary) {
      candidateMessages = getSettledCompactionPrefixes(pending.pendingMessages).at(-1) ?? [];
    }
    if (!candidateMessages.length) {
      debug.candidateCount = 0;
      return finish('not_needed', {
        highWatermark: high,
        lowWatermark: low,
        reason: 'no_settled_turn_available',
      });
    }
  }
  if (abortController?.signal.aborted) {
    return finish('ineligible', { reason: 'aborted' });
  }
  if (!isCurrentRequest())
    return finish('ineligible', { reason: 'conversation_changed' });

  const { model: chatModel, provider: chatProvider } =
    // The history compression model is used only for the summarizer; the active model owns watermarks.
    systemAgentSelectors.historyCompress(useUserStore.getState());
  const { model: activeModel, provider: activeProvider } =
    agentSelectors.currentAgentConfig(agentState);
  const maxTokens = getModelContextWindowTokens(activeModel, activeProvider);
  debug.activeModel = activeModel;
  debug.activeProvider = activeProvider;
  debug.maxTokens = maxTokens || undefined;

  if (trigger === 'token_threshold') {
    if (!maxTokens) {
      return finish('ineligible', { reason: 'unknown_context_window' });
    }
    // Wire tool bodies are sent in full. Recovery is always 0, so
    // `truncation_sufficient` does not fire. The branch stays for callers that
    // still log `truncationRecoveryTokens`.
    const truncationRecoveryTokens = estimateToolResultTruncationRecoveryTokens(
      beforeEstimate.contextMessages,
    );
    debug.truncationRecoveryTokens = truncationRecoveryTokens;
    const budget = beforeEstimate.inputBudget || maxTokens;
    const untruncatedTotal = beforeEstimate.totalToken + truncationRecoveryTokens;
    if (untruncatedTotal / budget < high) {
      return finish('not_needed', {
        estimatedTokensBefore: beforeEstimate.totalToken,
        highWatermark: high,
        lowWatermark: low,
        reason: 'below_high_watermark',
      });
    }
    if (truncationRecoveryTokens > 0 && beforeEstimate.totalToken <= budget * low) {
      return finish('not_needed', {
        estimatedTokensBefore: beforeEstimate.totalToken,
        highWatermark: high,
        lowWatermark: low,
        reason: 'truncation_sufficient',
      });
    }
  }

  if (trigger === 'token_threshold' && maxTokens) {
    const selected = await selectTokenTargetPrefix({
      contextMessages: beforeEstimate.contextMessages,
      estimatedTokensBefore: beforeEstimate.totalToken,
      maxTokens: beforeEstimate.inputBudget || maxTokens,
      pendingMessages: pending.pendingMessages,
      previousSummary: pending.previousSummary,
      targetRatio: low,
    });
    if (abortController?.signal.aborted) {
      return finish('ineligible', { reason: 'aborted' });
    }
    candidateMessages = selected.messages;
    targetReachable = selected.targetReachable;
  }

  if (pending.rebuildingSummary) {
    candidateMessages = getSettledCompactionPrefixes(pending.pendingMessages).at(-1) ?? [];
  }

  debug.candidateCount = candidateMessages.length;
  debug.targetReachable = targetReachable;

  if (!candidateMessages.length) {
    return finish(trigger === 'token_threshold' ? 'target_unreachable' : 'not_needed', {
      estimatedTokensBefore: beforeEstimate.totalToken,
      highWatermark: high,
      lowWatermark: low,
      reason: 'no_settled_turn_available',
    });
  }

  const candidateIdList = candidateMessages.map(({ id }) => id).filter(Boolean);
  const compactionKey = `${accountMutationSnapshot.scope}:${requestedSessionId}:${requestedTopicId}`;
  const expectedFingerprint = createCompactionFingerprint({
    cursorId: topic.metadata?.historySummaryLastMessageId,
    messages: candidateMessages,
    summary: topic.historySummary,
  });
  compactionCandidateIds.set(compactionKey, candidateIdList);
  try {
  let historySummary = pending.previousSummary;
  const assistanceLevel = agentChatConfigSelectors.assistanceLevel(agentState);
  const summaryMaxTokens = getContextCompactionMaxSummaryTokens(assistanceLevel);
  const hasHiddenTools = candidateMessages.some(
    (message) => message.role === 'tool' && message.compactionToolDigest !== undefined,
  );
  if (candidateMessages.some((message) => message.compactionToolDigest === null)) {
    return finish('failed', {
      estimatedTokensBefore: beforeEstimate.totalToken,
      reason: 'compaction_exception',
    });
  }
  const summarizerWindow = parseCompactionSummarizerContextWindow(
    getModelContextWindowTokens(chatModel, chatProvider),
  );
  if (
    isClientDurableConversationGenerationEnabled() &&
    !abortController &&
    chatModel &&
    chatProvider
  ) {
    const expectedConversationVersion = await messageService.getConversationVersion();
    // A destructive clear/delete may have installed its tombstone while the
    // version lookup was pending — bail before registering the in-flight key so
    // the enqueue never happens after the fence snapshot.
    if (!isCurrentRequest()) {
      return finish('ineligible', { reason: 'stale_request' });
    }
    const compactionIdempotencyKey = conversationGenerationIdempotencyKey(
      'compaction',
      requestedTopicId,
      expectedFingerprint,
    );
    const compactionLaneKey = laneScopedClearKey(requestedSessionId, requestedTopicId, null);
    set(
      (state) =>
        trackDurableEnqueue(state, compactionLaneKey, {
          idempotencyKey: compactionIdempotencyKey,
          kind: 'memory_compaction',
        }),
      false,
      'memoryCompaction/trackDurableEnqueue',
    );
    let enqueueResult: Awaited<ReturnType<typeof tryEnqueueConversationGeneration>> | undefined;
    try {
      enqueueResult = await tryEnqueueConversationGeneration({
        config: {
          compaction: {
            candidateMessageIds: candidateMessages.map(({ id }) => id),
            ...(debugSpanId ? { debugSpanId } : {}),
            enableUserMemoryArchive: chatConfig.enableUserMemoryArchive,
            estimatedTokensBefore: beforeEstimate.totalToken,
            expectedCursorId: topic.metadata?.historySummaryLastMessageId,
            expectedFingerprint,
            expectedHistorySummary: topic.historySummary ?? '',
            highWatermark: high,
            lowWatermark: low,
            ...(summarizerWindow ? { summarizerContextWindow: summarizerWindow } : {}),
            targetReachable,
            trigger,
          },
          historySummary: pending.previousSummary,
          locale: globalHelpers.getCurrentLanguage(),
          model: chatModel,
          provider: chatProvider,
        },
        conversationVersion: expectedConversationVersion,
        ...(debugSpanId ? { debugSpanId } : {}),
        expectedConversationVersion,
        idempotencyKey: compactionIdempotencyKey,
        kind: 'memory_compaction',
        replaceActive: true,
        sessionId: requestedSessionId,
        topicId: requestedTopicId,
      });
    } finally {
      set(
        (state) => untrackDurableEnqueue(state, compactionLaneKey, compactionIdempotencyKey),
        false,
        'memoryCompaction/untrackDurableEnqueue',
      );
    }
    const operation = asConversationGenerationOperation(enqueueResult);
    if (!isCurrentRequest()) {
      // A destructive action landed during the enqueue await. Its tombstone
      // collected the tracked key, but cancel the returned operation eagerly as
      // a second guard instead of leaving a live server job behind.
      if (operation) {
        await conversationGenerationService.cancel(operation.id).catch(() => undefined);
      }
      return finish('ineligible', { reason: 'stale_request' });
    }
    if (operation) {
      // Belt-and-suspenders: never treat a terminal failed compact as "enqueued".
      // Server should retire failed compaction keys and return a new pending op;
      // if a terminal failure is still returned, surface it honestly.
      if (
        operation.status === 'failed' ||
        operation.status === 'interrupted' ||
        operation.status === 'cancelled'
      ) {
        return finish('failed', {
          estimatedTokensBefore: debug.beforeEstimate?.totalToken,
          highWatermark: debug.highWatermark,
          lowWatermark: debug.lowWatermark,
          reason: 'durable_enqueue_failed',
        });
      }
      if (operation.status === 'succeeded') {
        return finish('compacted', { reason: 'idempotent_succeeded' });
      }

      get().attachConversationGeneration({
        clearGeneration: requestedClearFence,
        generation: get().conversationNavigationGeneration,
        kind: operation.kind,
        lane: operation.lane,
        laneGeneration: operation.laneGeneration,
        operationId: operation.id,
        revision: operation.revision,
        sessionId: requestedSessionId,
        threadId: operation.threadId || undefined,
        topicId: requestedTopicId,
        userScope: accountMutationSnapshot.scope,
      });
      return finish('enqueued', { reason: 'durable_enqueued' });
    }
  }

  let processedMessages: UIChatMessage[];
  if (hasHiddenTools) {
    // The UI has no tool bodies. Only the server can size and summarize these turns.
    const result = await topicService
      .summarizeMemoryCompaction(
        {
          assistanceLevel,
          expectedFingerprint,
          messageCount: candidateMessages.length,
          preSend: !!abortController,
          topicId: requestedTopicId,
        },
        abortController?.signal,
      )
      .catch(() => null);
    if (abortController?.signal.aborted) return finish('ineligible', { reason: 'aborted' });
    if (!isCurrentRequest()) return finish('ineligible', { reason: 'conversation_changed' });
    if (
      !result?.historySummary.trim() ||
      result.messageCountIncluded < 1 ||
      result.messageCountIncluded > candidateMessages.length
    ) {
      return finish('failed', {
        estimatedTokensBefore: beforeEstimate.totalToken,
        highWatermark: high,
        lowWatermark: low,
        reason: 'empty_or_failed_summary',
      });
    }
    historySummary = result.historySummary;
    processedMessages = candidateMessages.slice(0, result.messageCountIncluded);
  } else {
    const batches = await splitCompactionBatches(
      candidateMessages,
      CONTEXT_COMPACTION_MAX_BATCH_MESSAGES,
      {
        previousSummary: pending.previousSummary,
        summarizerContextWindow: summarizerWindow,
        summaryMaxTokens,
      },
    );
    const processedBatches = abortController ? batches.slice(0, MAX_PRE_SEND_BATCHES) : batches;
    const summarizerBudget = getCompactionSummarizerInputBudget(
      summarizerWindow ?? 0,
      summaryMaxTokens,
    );

    for (const batch of processedBatches) {
      if (abortController?.signal.aborted) {
        return finish('ineligible', { reason: 'aborted' });
      }
      const estimatedTokens = await countCompactionPromptTokens(
        batch,
        historySummary || undefined,
        summaryMaxTokens,
      );
      if (summarizerWindow && estimatedTokens > summarizerBudget) {
        historySummary = buildOversizedCompactionTurnStub(batch, historySummary || undefined);
        continue;
      }
      const nextSummary = await summarizeBatch({
        abortController,
        messages: batch,
        model: chatModel,
        previousSummary: historySummary,
        provider: chatProvider,
        sessionId: requestedSessionId,
        topicId: requestedTopicId,
      });
      if (abortController?.signal.aborted) {
        return finish('ineligible', { reason: 'aborted' });
      }
      if (!isCurrentRequest()) {
        return finish('ineligible', { reason: 'conversation_changed' });
      }
      if (!nextSummary) {
        // fetchPresetTaskResult resolves without onFinish/onError when the request is
        // aborted — a user Stop is not a summarizer failure
        if (abortController?.signal.aborted) {
          return finish('ineligible', { reason: 'aborted' });
        }
        return finish('failed', {
          estimatedTokensBefore: beforeEstimate.totalToken,
          highWatermark: high,
          lowWatermark: low,
          reason: 'empty_or_failed_summary',
        });
      }
      historySummary = nextSummary;
    }

    processedMessages = processedBatches.flat();
  }
  const truncatedForPreSend = processedMessages.length < candidateMessages.length;
  debug.truncatedForPreSend = truncatedForPreSend;
  const compactedThroughMessageId = processedMessages.at(-1)!.id;
  const previousHistorySummary = topic.historySummary ?? '';
  const previousMetadata = topic.metadata ?? {};
  const previousArchives = previousMetadata.memoryArchives ?? [];
  const archiveExcerpt = historySummary.slice(0, 600);
  const shouldArchive =
    !!chatConfig.enableUserMemoryArchive &&
    !!archiveExcerpt &&
    !previousArchives.some(({ summaryExcerpt }) => summaryExcerpt === archiveExcerpt);
  const nextArchives = shouldArchive
    ? [
        ...previousArchives.slice(-(MAX_MEMORY_ARCHIVES - 1)),
        { at: Date.now(), summaryExcerpt: archiveExcerpt, trigger },
      ]
    : previousArchives;
  const latestState = get();
  const afterChatState: ChatStore = conversation
    ? {
        ...latestState,
        activeId: requestedSessionId,
        activeSessionType:
          latestState.activeSessionType === 'group' ? undefined : latestState.activeSessionType,
        activeThreadId: undefined,
        activeTopicId: requestedTopicId,
        inputMessage: '',
        portalThreadId: undefined,
      }
    : latestState;
  const remainingAfterCursor = getMessagesAfterHistorySummaryCursor(
    chatSelectors.mainTopicAIChats(afterChatState),
    compactedThroughMessageId,
  );
  const afterEstimate = await estimateContextUsageAsync({
    agentState,
    chatState: afterChatState,
    multiplier: estimateMultiplier,
    overrides: {
      historySummary,
      historySummaryLastMessageId: compactedThroughMessageId,
      memoryArchives: nextArchives,
      reportedInputTokenFloorAfterMessageId:
        getReportedInputTokenFloorBoundaryId(remainingAfterCursor) ?? null,
    },
  });
  if (abortController?.signal.aborted) {
    return finish('ineligible', { reason: 'aborted' });
  }
  if (!isCurrentRequest())
    return finish('ineligible', { reason: 'conversation_changed' });

  const lastEligibleMessageId = getSettledCompactionPrefixes(pending.pendingMessages)
    .at(-1)
    ?.at(-1)?.id;
  const exhaustedEligibleHistory =
    !truncatedForPreSend &&
    (!targetReachable || compactedThroughMessageId === lastEligibleMessageId);
  const statusBudget = gateInputBudget || maxTokens;
  const status =
    trigger === 'token_threshold' &&
    statusBudget &&
    exhaustedEligibleHistory &&
    afterEstimate.totalToken / statusBudget > low
      ? 'target_unreachable'
      : 'compacted';
  const reason =
    status === 'target_unreachable' ? 'protected_context_exceeds_low_watermark' : undefined;
  const debugEntry = {
    at: Date.now(),
    compactedThroughMessageId,
    estimatedTokensAfter: afterEstimate.totalToken,
    estimatedTokensBefore: beforeEstimate.totalToken,
    highWatermark: high,
    lowWatermark: low,
    messageCountIncluded: processedMessages.length,
    model: chatModel,
    provider: chatProvider,
    reason,
    status,
    trigger,
  } as const;
  // Re-check right before the write to shrink the window where an invalidation
  // (e.g. the user edited/deleted an included message) races this persist.
  const metadataWriteKey = `${accountMutationSnapshot.scope}:${requestedSessionId}:${requestedTopicId}`;
  return await withTopicMetadataWriteLock(metadataWriteKey, async () => {
    if (abortController?.signal.aborted) {
      return finish('ineligible', { reason: 'aborted' });
    }
    if (!isCurrentRequest())
      return finish('ineligible', { reason: 'conversation_changed' });

    const latestTopic = topicSelectors.getTopicInContainer(
      requestedSessionId,
      requestedTopicId,
    )(get());
    const latestMessages = chatSelectors.mainTopicAIChats(afterChatState);
    const latestById = new Map(latestMessages.map((message) => [message.id, message]));
    const latestCandidates = candidateIdList
      .map((id) => latestById.get(id))
      .filter((message): message is UIChatMessage => message !== undefined);
    const latestFingerprint = createCompactionFingerprint({
      cursorId: (latestTopic?.metadata ?? previousMetadata).historySummaryLastMessageId,
      messages: latestCandidates,
      summary: latestTopic?.historySummary ?? previousHistorySummary,
    });
    if (
      latestCandidates.length !== candidateIdList.length ||
      latestFingerprint !== expectedFingerprint
    ) {
      return finish('ineligible', { reason: 'conversation_changed' });
    }

    const baseMetadata = latestTopic?.metadata ?? previousMetadata;
    const persistMetadata: ChatTopicMetadata = withReportedInputTokenFloorMetadata(
      {
        ...baseMetadata,
        historySummaryLastMessageId: compactedThroughMessageId,
        memoryArchives: nextArchives,
        memoryDebugLog: [
          ...(baseMetadata.memoryDebugLog ?? []).slice(-(MAX_MEMORY_DEBUG_LOG - 1)),
          debugEntry,
        ],
        model: chatModel,
        provider: chatProvider,
      },
      remainingAfterCursor,
    );

    const persistResult = await topicService.persistMemoryCompaction(requestedTopicId, {
      candidateMessageIds: candidateIdList,
      compactedThroughMessageId,
      expectedCursorId: (latestTopic?.metadata ?? previousMetadata).historySummaryLastMessageId,
      expectedFingerprint,
      expectedHistorySummary: latestTopic?.historySummary ?? previousHistorySummary,
      historySummary,
      metadata: persistMetadata,
    });
    if (!persistResult?.accepted) {
      return finish('ineligible', { reason: 'conversation_changed' });
    }

    // If an invalidation landed while persist was in flight, our summary is now stale on
    // disk. Undo it with the same cleared state internal_invalidateMemoryCompaction writes,
    // so the next run rebuilds instead of trusting a summary tied to a since-changed message.
    const invalidationRacedWrite =
      get().memoryCompactionInvalidationGeneration !== requestedInvalidationGeneration;
    if (invalidationRacedWrite) {
      if (isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot)) {
        await topicService
          .updateTopic(requestedTopicId, {
            historySummary: '',
            metadata: {
              ...persistResult.metadata,
              historySummaryLastMessageId: undefined,
              memoryArchives: [],
              reportedInputTokenFloorAfterMessageId: undefined,
            },
          })
          .catch(console.error);
      }
      return finish('ineligible', { reason: 'conversation_changed' });
    }

    if (abortController?.signal.aborted) {
      if (isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot)) {
        await topicService
          .updateTopic(requestedTopicId, {
            historySummary: previousHistorySummary,
            metadata: latestTopic?.metadata ?? previousMetadata,
          })
          .catch(console.error);
      }
      return finish('ineligible', { reason: 'aborted' });
    }

    if (isCurrentRequest()) {
      get().internal_dispatchTopic(
        {
          id: requestedTopicId,
          type: 'updateTopic',
          value: { historySummary, metadata: persistResult.metadata },
        },
        'memoryCompaction',
        requestedSessionId,
      );
    }

    return finish(status, {
      estimatedTokensAfter: afterEstimate.totalToken,
      estimatedTokensBefore: beforeEstimate.totalToken,
      highWatermark: high,
      lowWatermark: low,
      messageCountIncluded: processedMessages.length,
      reason,
    });
  });
  } finally {
    if (compactionCandidateIds.get(compactionKey) === candidateIdList) {
      compactionCandidateIds.delete(compactionKey);
    }
  }
}

const triggerCompaction = async (
  set: (partial: (state: ChatStore) => Partial<ChatStore>, replace?: false, name?: string) => void,
  get: () => ChatStore,
  trigger: MemoryCompactionTrigger,
  abortController?: AbortController,
  conversation?: MemoryCompactionConversationScope,
  allowWhenCompactionDisabled?: boolean,
): Promise<MemoryCompactionResult> => {
  const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
  const state = get();
  const sessionId = conversation?.sessionId ?? state.activeId;
  const topicId = conversation?.topicId ?? state.activeTopicId;
  if (!accountMutationSnapshot || !sessionId || !topicId) {
    return compactionResult('ineligible', { reason: 'no_active_topic' });
  }

  const key = `${accountMutationSnapshot.scope}:${sessionId}:${topicId}`;
  const running = compactionJobs.get(key);
  if (running) {
    // An abortable caller (pre-send) may join a job started without a controller (e.g. the
    // auto-compact watcher). Don't make it await the whole uncapped job — let it bail on
    // abort. The background job keeps running; its writes stay guarded by the generation
    // checks in runCompactionFromStore.
    if (!abortController) return running;
    if (abortController.signal.aborted) {
      return compactionResult('ineligible', { reason: 'aborted' });
    }
    return Promise.race([
      running,
      new Promise<MemoryCompactionResult>((resolve) => {
        abortController.signal.addEventListener(
          'abort',
          () => resolve(compactionResult('ineligible', { reason: 'aborted' })),
          { once: true },
        );
      }),
    ]);
  }

  const job = runCompactionFromStore(
    set,
    get,
    trigger,
    accountMutationSnapshot,
    abortController,
    conversation,
    allowWhenCompactionDisabled,
  ).catch(() => compactionResult('failed', { reason: 'compaction_exception' }));
  compactionJobs.set(key, job);
  try {
    return await job;
  } finally {
    if (compactionJobs.get(key) === job) compactionJobs.delete(key);
  }
};

const persistReportedInputTokenFloorWatermark = async (get: () => ChatStore) => {
  const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
  const state = get();
  const topicId = state.activeTopicId;
  const sessionId = state.activeId;
  if (!accountMutationSnapshot || !topicId || !sessionId || state.activeSessionType === 'group') {
    return;
  }

  const topic = topicSelectors.currentActiveTopic(state);
  if (!topic) return;

  const cursorId = topic.metadata?.historySummaryLastMessageId;
  const storedAfterMessageId = topic.metadata?.reportedInputTokenFloorAfterMessageId;
  if (!cursorId && !storedAfterMessageId) return;

  const metadataWriteKey = `${accountMutationSnapshot.scope}:${sessionId}:${topicId}`;
  await withTopicMetadataWriteLock(metadataWriteKey, async () => {
    const latestState = get();
    if (latestState.activeId !== sessionId || latestState.activeTopicId !== topicId) return;

    const requestedWatermark = storedAfterMessageId;
    const result = await topicService.mergeReportedInputTokenFloorWatermark(topicId);
    const latestTopic = topicSelectors.currentActiveTopic(get());
    if (
      !result?.updated ||
      !latestTopic ||
      !isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) ||
      get().activeId !== sessionId ||
      get().activeTopicId !== topicId ||
      (latestTopic.historySummary || '') !== (result.historySummary || '') ||
      (latestTopic.metadata?.historySummaryLastMessageId || undefined) !==
        (result.historySummaryLastMessageId || undefined) ||
      (latestTopic.metadata?.reportedInputTokenFloorAfterMessageId || undefined) !==
        (requestedWatermark || undefined)
    ) {
      return;
    }

    const nextMetadata: ChatTopicMetadata = { ...latestTopic.metadata };
    if (result.reportedInputTokenFloorAfterMessageId) {
      nextMetadata.reportedInputTokenFloorAfterMessageId =
        result.reportedInputTokenFloorAfterMessageId;
    } else {
      delete nextMetadata.reportedInputTokenFloorAfterMessageId;
    }

    get().internal_dispatchTopic(
      { id: topicId, type: 'updateTopic', value: { metadata: nextMetadata } },
      'reportedInputTokenFloorWatermark',
    );
  });
};

export const chatMemory: StateCreator<
  ChatStore,
  [['zustand/devtools', never]],
  [],
  ChatMemoryAction
> = (set, get) => ({
  internal_ensureReportedInputTokenFloorWatermark: () => persistReportedInputTokenFloorWatermark(get),

  internal_invalidateMemoryCompaction: async (messageIds) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    const state = get();
    const topicId = state.activeTopicId;
    const sessionId = state.activeId;
    if (!accountMutationSnapshot || !topicId || !sessionId || state.activeSessionType === 'group') {
      return;
    }

    const topic = topicSelectors.currentActiveTopic(state);
    if (!topic) return;

    const cursorId = topic.metadata?.historySummaryLastMessageId;
    const storedAfterMessageId = topic.metadata?.reportedInputTokenFloorAfterMessageId;
    const inFlightCandidateIds =
      compactionCandidateIds.get(`${accountMutationSnapshot.scope}:${sessionId}:${topicId}`) ?? [];
    const affectsInFlightCandidates = messageIds.some((id) => inFlightCandidateIds.includes(id));
    if (!topic.historySummary && !cursorId && !storedAfterMessageId && !affectsInFlightCandidates) {
      return;
    }

    const mainMessages = chatSelectors.mainTopicAIChats(state);
    const cursorIndex = cursorId ? mainMessages.findIndex(({ id }) => id === cursorId) : -1;
    const affectsSummary = messageIds.some((id) => {
      const index = mainMessages.findIndex((message) => message.id === id);
      return index >= 0 && (cursorIndex < 0 || index <= cursorIndex);
    });
    if (!affectsSummary && !affectsInFlightCandidates) return;

    set(
      (s) => ({
        memoryCompactionInvalidationGeneration: s.memoryCompactionInvalidationGeneration + 1,
      }),
      false,
      'invalidateMemoryCompaction/bumpGeneration',
    );

    if (!affectsSummary) return;

    const metadata: ChatTopicMetadata = {
      ...topic.metadata,
      historySummaryLastMessageId: undefined,
      memoryArchives: [],
      reportedInputTokenFloorAfterMessageId: undefined,
    };
    const metadataWriteKey = `${accountMutationSnapshot.scope}:${sessionId}:${topicId}`;
    await withTopicMetadataWriteLock(metadataWriteKey, async () => {
      await topicService.updateTopic(topicId, { historySummary: '', metadata });

      if (
        isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
        get().activeId === sessionId &&
        get().activeTopicId === topicId
      ) {
        get().internal_dispatchTopic(
          { id: topicId, type: 'updateTopic', value: { historySummary: '', metadata } },
          'invalidateMemoryCompaction',
        );
      }
    });
  },

  triggerManualMemoryCompaction: (options) =>
    triggerCompaction(
      set,
      get,
      'manual',
      options?.abortController,
      options?.conversation,
      options?.allowWhenCompactionDisabled,
    ),
  triggerMessageCountMemoryCompaction: (abortController, conversation) =>
    triggerCompaction(set, get, 'message_count', abortController, conversation),
  triggerTokenThresholdMemoryCompaction: (abortController, conversation) =>
    triggerCompaction(set, get, 'token_threshold', abortController, conversation),
});
