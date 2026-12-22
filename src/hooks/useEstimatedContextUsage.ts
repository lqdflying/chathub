import { applyUserInputTemplate, formatSkillInstructionsBlock } from '@lobechat/context-engine';
import { agentMemoryPrompt } from '@lobechat/prompts';
import { useEffect, useMemo, useRef, useState } from 'react';
import useSWR from 'swr';

import { normalizeAssistantMemoryText } from '@/helpers/assistantMemory';
import { countMessagesContextTokens, messageTextForTokenCount } from '@/helpers/contextMessageTokens';
import { type WarmedContextTokens, warmContextTokenCache } from '@/helpers/contextTokenCount';
import {
  PENDING_CONTEXT_INPUT_MESSAGE_ID,
  appendPendingUserInputForContextWindow,
  getListedModelMaxOutputTokens,
  selectMessagesForContext,
  type MessageLikeForHistoryWindow,
} from '@/helpers/contextCompaction';
import { createConversationMessageRevision } from '@/helpers/conversationMessageRevision';
import {
  estimateFixedContextOverheadTokens,
  fixedContextOverheadText,
  getHistoryWindowDiagnostics,
  wrapHistorySummaryForTokenEstimate,
} from '@/helpers/contextUsageEstimate';
import { requestedCompletionCap, resolveInputBudgetTokens } from '@/helpers/inputBudget';
import { scaleLocalTokens } from '@/helpers/tokenCalibration';
import type { HistoryWindowDiagnostics } from '@/helpers/contextUsageEstimate';
import { buildHistorySummaryForRequest } from '@/helpers/memoryArchivePrompt';
import {
  applyReportedInputTokenFloor,
  fingerprintAnchorPrefix,
  getEffectiveReportedInputTokenFloorAfterMessageId,
  getLatestReportedInputAnchor,
  getLatestReportedInputTokens,
  reportedUsageRevisionKey,
  resolveAnchorBaseline,
  resolveSelectedPreAnchorIds,
} from '@/helpers/reportedContextTokens';
import { fallbackTokenCount } from '@/utils/tokenizer';
import { createChatToolsEngine } from '@/helpers/toolEngineering';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useModelContextWindowTokens } from '@/hooks/useModelContextWindowTokens';
import {
  getTokenEstimateMultiplier,
  subscribeTokenEstimateMultiplier,
} from '@/services/tokenEstimation';
import { useModelSupportToolUse } from '@/hooks/useModelSupportToolUse';
import { useTokenCount } from '@/hooks/useTokenCount';
import { parseKnowledgeReferences } from '@/helpers/knowledgeReference';
import { knowledgeReferences } from '@/services/knowledgeReferences';
import { selectionKey, useNotebookSelections } from '@/store/knowledgeBase/selection';
import { appendTopicReferenceBlock, parseTopicReferenceIds } from '@/helpers/topicReference';
import { composeSystemRole } from '@/services/chat/composeSystemRole';
import { topicService } from '@/services/topic';
import { selectedSkillMetadata } from '@/services/skill/context';
import { enabledSkillToolIds } from '@/services/skill/tools';
import { useAgentStore } from '@/store/agent';
import { agentChatConfigSelectors, agentSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { chatSelectors, threadSelectors, topicSelectors } from '@/store/chat/selectors';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { getSkillSelectionKey, skillSelectors, useSkillStore } from '@/store/skill';
import { useToolStore } from '@/store/tool';
import { toolSelectors } from '@/store/tool/selectors';
import { fileChatSelectors } from '@/store/file/slices/chat/selectors';
import { useFileStore } from '@/store/file/store';
import { useUserStore } from '@/store/user';
import { authSelectors, userGeneralSettingsSelectors } from '@/store/user/selectors';

export interface EstimatedContextUsage {
  chatInstructionToken: number;
  chatsToken: number;
  historySummaryToken: number;
  historyWindow: HistoryWindowDiagnostics;
  inputTokenCount: number;
  imageTokens: number;
  inputBudget: number;
  knowledgeBaseToken: number;
  lastCompactionStatus?: string;
  maxTokens: number;
  multiplier: number;
  memoryToken: number;
  ratio: number;
  roleSettingsToken: number;
  reservedOutput: number;
  systemRoleToken: number;
  toolsToken: number;
  uncalibratedTokens: number;
  /** Content estimate of all topic messages (growth signal; not on the wire). */
  topicChatsToken: number;
  totalToken: number;
}

export type EstimatedContextConversationSource = 'main' | 'portal';

/** Draft-driven window serialize / tokenizer work waits this long after the last keystroke. */
export const CONTEXT_ESTIMATE_INPUT_DEBOUNCE_MS = 300;

// Both the stored topic and the selected portal rows are stable across draft edits.
const messageRevisions = new WeakMap<ReturnType<typeof chatSelectors.activeRawChats>, string>();

/** Same token accounting as the chat input token popover (debounced via useTokenCount). */
export const useEstimatedContextUsage = (
  conversationSource: EstimatedContextConversationSource = 'main',
): EstimatedContextUsage => {
  const [
    input,
    historySummary,
    memoryArchives,
    historySummaryLastMessageId,
    isRegularTopic,
    lastCompactionStatus,
    reportedInputTokenFloorAfterMessageId,
    skillSelectionKey,
  ] = useChatStore((s) => [
    s.inputMessage,
    topicSelectors.currentActiveTopicSummary(s)?.content,
    topicSelectors.currentActiveTopic(s)?.metadata?.memoryArchives,
    topicSelectors.currentActiveTopic(s)?.metadata?.historySummaryLastMessageId,
    s.activeSessionType !== 'group' && !s.activeThreadId && !s.portalThreadId,
    topicSelectors.currentActiveTopic(s)?.metadata?.memoryDebugLog?.at(-1)?.status,
    topicSelectors.currentActiveTopic(s)?.metadata?.reportedInputTokenFloorAfterMessageId,
    getSkillSelectionKey({
      sessionId: s.activeId,
      threadId: s.activeThreadId,
      topicId: s.activeTopicId,
    }),
  ]);
  const savedIds = useChatStore((s) => topicSelectors.currentActiveTopic(s)?.metadata?.skillIds);
  const selectedSkillIds = useSkillStore(
    skillSelectors.selectedSkillIds(skillSelectionKey, savedIds),
  );
  const installedSkills = useSkillStore((s) => s.installedSkills);
  const hasPendingFiles = useFileStore(fileChatSelectors.chatUploadFileListHasItem);

  const [systemRole, model, provider, assistantMemory, fixedMemory, enableAssistantMemory] =
    useAgentStore((s) => [
      agentSelectors.currentAgentSystemRole(s),
      agentSelectors.currentAgentModel(s) as string,
      agentSelectors.currentAgentModelProvider(s) as string,
      agentSelectors.currentAgentConfig(s).assistantMemory ?? '',
      agentSelectors.currentAgentConfig(s).fixedMemory ?? '',
      agentChatConfigSelectors.enableAssistantMemory(s),
    ]);

  const [
    historyCount,
    enableHistoryCount,
    enableCompressHistory,
    enableUserMemoryArchive,
    inputTemplate,
  ] = useAgentStore((s) => [
    agentChatConfigSelectors.historyCount(s),
    agentChatConfigSelectors.enableHistoryCount(s),
    agentChatConfigSelectors.currentChatConfig(s).enableCompressHistory,
    agentChatConfigSelectors.enableUserMemoryArchive(s),
    agentChatConfigSelectors.currentChatConfig(s).inputTemplate,
  ]);

  const maxTokens = useModelContextWindowTokens(model, provider);
  const requestedMaxTokens = useAgentStore((s) =>
    requestedCompletionCap(
      agentChatConfigSelectors.currentChatConfig(s).enableMaxTokens,
      agentSelectors.currentAgentConfig(s).params?.max_tokens,
    ),
  );
  const inputBudget = resolveInputBudgetTokens({
    contextWindowTokens: maxTokens,
    maxOutput: getListedModelMaxOutputTokens(model, provider),
    maxTokens: requestedMaxTokens,
  });
  const reservedOutput = Math.max(0, (maxTokens || 0) - inputBudget);
  const [multiplier, setMultiplier] = useState(1);
  const [calibrationTick, setCalibrationTick] = useState(0);
  const previousWarm = useRef<WarmedContextTokens | undefined>(undefined);
  const [warmedTokenCounts, setWarmedTokenCounts] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );

  const reportedUsageRevision = useChatStore((state) => {
    const chats =
      conversationSource === 'portal'
        ? threadSelectors.portalAIChatsRaw(state)
        : chatSelectors.mainAIChatsRaw(state);
    return reportedUsageRevisionKey(chats);
  });

  useEffect(
    () => subscribeTokenEstimateMultiplier(() => setCalibrationTick((value) => value + 1)),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    void getTokenEstimateMultiplier(provider, model, {
      fresh: calibrationTick > 0 || reportedUsageRevision !== '',
    }).then((value) => {
      if (!cancelled) setMultiplier(value);
    });
    return () => {
      cancelled = true;
    };
  }, [calibrationTick, model, provider, reportedUsageRevision]);
  const knowledgeBaseToken = useChatStore((state) =>
    state.activeId
      ? (state.knowledgeBaseContextTokens[messageMapKey(state.activeId, state.activeTopicId)] ?? 0)
      : 0,
  );
  const canUseTool = useModelSupportToolUse(model, provider);
  const pluginIds = useAgentStore(agentSelectors.currentAgentPlugins);
  const skillTools = useToolStore((s) => enabledSkillToolIds(pluginIds, s));
  const skillInstructions = formatSkillInstructionsBlock({
    available: selectedSkillMetadata(selectedSkillIds, installedSkills, skillTools),
  });
  const generalInstruction = useUserStore(userGeneralSettingsSelectors.generalInstruction);
  const composedSystemRole = composeSystemRole(generalInstruction, systemRole);

  const isGroupSession = useChatStore((s) => s.activeSessionType === 'group');

  const toolsString = useToolStore((s) => {
    const toolsEngine = createChatToolsEngine(
      { model, provider },
      { enableMemoryTool: enableAssistantMemory && !isGroupSession },
    );
    const { tools, enabledToolIds } = toolsEngine.generateToolsDetailed({
      model,
      provider,
      toolIds: pluginIds,
    });
    const schemaNumber = tools?.map((i) => JSON.stringify(i)).join('') || '';
    const pluginSystemRoles = toolSelectors.enabledSystemRoles(enabledToolIds)(s);
    return pluginSystemRoles + schemaNumber;
  });

  const toolsToken = useTokenCount(canUseTool ? toolsString : '');
  const templatedPendingInput =
    input || hasPendingFiles ? applyUserInputTemplate(inputTemplate, input) : '';
  const inputTokenCount = useTokenCount(templatedPendingInput);
  const estimateInput = useDebouncedValue(input, CONTEXT_ESTIMATE_INPUT_DEBOUNCE_MS);
  const estimateHasPendingFiles = useDebouncedValue(
    hasPendingFiles,
    CONTEXT_ESTIMATE_INPUT_DEBOUNCE_MS,
  );
  const messageRevision = useChatStore((state) => {
    if (!state.activeId && conversationSource === 'main') return '0';
    const raw =
      conversationSource === 'portal'
        ? threadSelectors.portalAIChatsRaw(state)
        : state.messagesMap?.[messageMapKey(state.activeId, state.activeTopicId)];
    if (raw) {
      const cached = messageRevisions.get(raw);
      if (cached !== undefined) return cached;
      const revision = createConversationMessageRevision(raw);
      messageRevisions.set(raw, revision);
      return revision;
    }

    // Test / unloaded-map fallback. Production topics always have a map entry.
    return createConversationMessageRevision(chatSelectors.mainAIChatsRaw(state));
  });
  const activeTopicId = useChatStore((s) => s.activeTopicId);
  const owner = useUserStore(authSelectors.currentUserScope);
  const notebookKey = useChatStore((s) => selectionKey(owner ?? '', s.activeId, s.activeTopicId));
  const selectedNotebooks = useNotebookSelections((s) => s[notebookKey]?.scope.notebooks);
  const { referenceIdKey, knowledgeRefs } = useMemo(() => {
    const state = useChatStore.getState();
    const chats =
      conversationSource === 'portal'
        ? threadSelectors.portalAIChatsRaw(state)
        : chatSelectors.mainAIChatsRaw(state);
    const pending = estimateInput.trim() ? [{ content: estimateInput, role: 'user' }] : [];
    const rows = [...chats, ...pending];
    return {
      referenceIdKey: parseTopicReferenceIds(rows, { excludeTopicId: activeTopicId }).join('\n'),
      knowledgeRefs: parseKnowledgeReferences(rows, globalThis.location?.origin),
    };
  }, [activeTopicId, conversationSource, estimateInput, messageRevision]);
  // Streaming changes message revisions frequently. Reload only when the reference IDs or scope change.
  const { data: knowledgeBlock } = useSWR(
    knowledgeRefs.length && selectedNotebooks?.length
      ? ['notebook-estimate', owner, notebookKey, selectedNotebooks, knowledgeRefs]
      : null,
    () => knowledgeReferences.estimate(selectedNotebooks ?? [], knowledgeRefs),
    { shouldRetryOnError: false },
  );
  const [topicReferenceBlock, setTopicReferenceBlock] = useState('');

  useEffect(() => {
    if (!referenceIdKey) {
      setTopicReferenceBlock('');
      return;
    }

    let cancelled = false;
    void topicService
      .resolveTopicReferences({
        excludeTopicId: activeTopicId,
        ids: referenceIdKey.split('\n'),
      })
      .then((block) => {
        if (!cancelled) setTopicReferenceBlock(block);
      })
      .catch(() => {
        if (!cancelled) setTopicReferenceBlock('');
      });

    return () => {
      cancelled = true;
    };
  }, [activeTopicId, referenceIdKey]);

  const systemRoleWithReferences = appendTopicReferenceBlock(
    composedSystemRole,
    [topicReferenceBlock, knowledgeBlock].filter(Boolean).join('\n\n'),
  );

  const applyHistorySummary =
    conversationSource === 'main' && enableCompressHistory && isRegularTopic;
  const memorySummaryRaw = useMemo(
    () =>
      buildHistorySummaryForRequest({
        archives: memoryArchives,
        enableCompressHistory: applyHistorySummary,
        enableUserMemoryArchive,
        topicSummary: historySummary,
      }) || '',
    [applyHistorySummary, enableUserMemoryArchive, historySummary, memoryArchives],
  );
  const memorySummaryWrapped = useMemo(
    () => wrapHistorySummaryForTokenEstimate(memorySummaryRaw),
    [memorySummaryRaw],
  );

  const agentMemoryBlock = useMemo(
    () =>
      enableAssistantMemory
        ? agentMemoryPrompt({
            dynamicMemory: normalizeAssistantMemoryText(assistantMemory) || undefined,
            fixedMemory: fixedMemory.trim() || undefined,
          })
        : '',
    [assistantMemory, fixedMemory, enableAssistantMemory],
  );
  const memoryToken = useTokenCount(agentMemoryBlock);
  const historySummaryToken = useTokenCount(memorySummaryWrapped);
  const systemRoleToken = useTokenCount(systemRoleWithReferences);
  const skillToken = useTokenCount(skillInstructions);
  const chatInstructionToken = useTokenCount(generalInstruction?.trim());
  const roleSettingsToken = Math.max(0, systemRoleToken - chatInstructionToken);

  const overheadInput = {
    agentMemory: agentMemoryBlock,
    historySummaryRaw: memorySummaryRaw,
    skillInstructions,
    systemRole: systemRoleWithReferences,
    toolsString: canUseTool ? toolsString : '',
  };
  const countWarmedText = (text: string) =>
    warmedTokenCounts.get(text) ?? fallbackTokenCount(text);
  const fixedOverheadTokens =
    estimateFixedContextOverheadTokens(overheadInput, countWarmedText) + knowledgeBaseToken;

  useEffect(() => {
    let cancelled = false;
    const state = useChatStore.getState();
    const chats =
      conversationSource === 'portal'
        ? threadSelectors.portalAIChatsRaw(state)
        : chatSelectors.mainAIChatsRaw(state);
    const withDraft = appendPendingUserInputForContextWindow(
      chats,
      estimateInput,
      estimateHasPendingFiles,
    );
    const texts = withDraft.map((message) => messageTextForTokenCount(message, inputTemplate));
    texts.push(fixedContextOverheadText(overheadInput));
    void warmContextTokenCache(texts, previousWarm.current).then((warmed) => {
      if (cancelled) return;
      previousWarm.current = warmed;
      setWarmedTokenCounts(warmed.counts);
    });
    return () => {
      cancelled = true;
    };
  }, [
    agentMemoryBlock,
    canUseTool,
    systemRoleWithReferences,
    conversationSource,
    estimateHasPendingFiles,
    estimateInput,
    inputTemplate,
    memorySummaryRaw,
    messageRevision,
    skillInstructions,
    toolsString,
  ]);

  const {
    anchorBaseline,
    anchorReportedInputTokens,
    historyWindow,
    imageTokens,
    messageTokens,
    reportedInputTokens,
    tailTokens,
    topicChatsToken,
  } = useMemo(() => {
    const state = useChatStore.getState();
    const chats =
      conversationSource === 'portal'
        ? threadSelectors.portalAIChatsRaw(state)
        : chatSelectors.mainAIChatsRaw(state);

    const cursorId = applyHistorySummary ? historySummaryLastMessageId : undefined;
    const windowTokens = inputBudget || maxTokens;
    const messageTokenCount = (message: MessageLikeForHistoryWindow) =>
      countMessagesContextTokens([message], inputTemplate, model, countWarmedText).totalTokens;
    const sliced = selectMessagesForContext({
      cursorId,
      enableHistoryCount,
      fixedOverheadTokens,
      historyCount,
      inputTemplate,
      maxTokens: windowTokens,
      messageTokenCount,
      messages: chats,
      pendingHasFiles: estimateHasPendingFiles,
      pendingInput: estimateInput,
    });
    const estimateMessages = sliced.filter(({ id }) => id !== PENDING_CONTEXT_INPUT_MESSAGE_ID);
    const floorAfterMessageId = getEffectiveReportedInputTokenFloorAfterMessageId({
      cursorId,
      messages: estimateMessages,
      storedAfterMessageId: reportedInputTokenFloorAfterMessageId,
      topicMessages: chats,
    });
    const usageLookupOptions = floorAfterMessageId
      ? { afterMessageId: floorAfterMessageId, lookupMessages: chats }
      : undefined;
    // C2 usage anchor: with a provider-reported input count, only the tail
    // after that message needs tokenizing (mirrors estimateContextUsageAsync).
    // F5/R3: trust the anchor only against its retained baseline — fixed
    // overhead changes (skills, instructions, memory, tools) are added as a
    // delta, and a changed message prefix falls back to the whole-window
    // estimate permanently. D2/T1: a baseline exists only when a dispatch-time
    // witness recorded by the send path for THIS assistant row still matches —
    // estimators never record witnesses, so a report from a request this
    // process never dispatched (reload, another topic's state) always falls
    // back. Parent and content fingerprint use the FULL conversation prefix
    // so window sliding cannot break the match; newly included older rows
    // still invalidate via selectedPrefixIds (U2). A changed input
    // template invalidates (U3) because the report counted the original
    // expansion on every included user row. The baseline excludes
    // KB tokens: retrieval is re-fetched per request, so the anchor's
    // reported input never covered it.
    const anchor = getLatestReportedInputAnchor(estimateMessages, usageLookupOptions);
    const anchorIndex = anchor ? sliced.findIndex(({ id }) => id === anchor.id) : -1;
    const rawAnchorIndex = anchor ? chats.findIndex(({ id }) => id === anchor.id) : -1;
    const fullPrefix = rawAnchorIndex >= 0 ? chats.slice(0, rawAnchorIndex) : [];
    const anchorBaseline =
      anchor && anchorIndex >= 0 && rawAnchorIndex >= 0
        ? resolveAnchorBaseline({
            anchorId: anchor.id,
            anchorParentId: rawAnchorIndex > 0 ? chats[rawAnchorIndex - 1]?.id : undefined,
            conversationKey: messageMapKey(state.activeId, state.activeTopicId),
            currentFixedOverheadTokens: fixedOverheadTokens - knowledgeBaseToken,
            inputTemplate: inputTemplate?.trim() || '',
            prefixFingerprint: fingerprintAnchorPrefix(fullPrefix),
            reportedInputTokens: anchor.totalInputTokens,
            selectedPrefixIds: resolveSelectedPreAnchorIds({
              prefixMessages: fullPrefix,
              selectedMessages: estimateMessages,
            }),
          })
        : undefined;

    const counted = countMessagesContextTokens(sliced, inputTemplate, model, countWarmedText);
    const tail =
      anchorIndex >= 0
        ? countMessagesContextTokens(
            sliced.slice(anchorIndex),
            inputTemplate,
            model,
            countWarmedText,
          )
        : { totalTokens: 0 };
    const topicCounted = countMessagesContextTokens(chats, inputTemplate, model, countWarmedText);

    return {
      anchorBaseline,
      anchorReportedInputTokens: anchorBaseline ? anchor?.totalInputTokens : undefined,
      historyWindow: getHistoryWindowDiagnostics({
        configuredHistoryCount: historyCount,
        cursorId,
        enableCompressHistory: applyHistorySummary,
        enableHistoryCount,
        fixedOverheadTokens,
        hasTopicSummary: !!memorySummaryRaw.trim(),
        historyCount,
        inputTemplate,
        maxTokens: windowTokens,
        messageTokenCount,
        messages: chats,
        pendingHasFiles: estimateHasPendingFiles,
        pendingInput: estimateInput,
      }),
      imageTokens: counted.visualTokens,
      messageTokens: counted.totalTokens,
      reportedInputTokens: getLatestReportedInputTokens(estimateMessages, usageLookupOptions),
      tailTokens: tail.totalTokens,
      topicChatsToken: topicCounted.totalTokens,
    };
  }, [
    applyHistorySummary,
    conversationSource,
    enableHistoryCount,
    estimateHasPendingFiles,
    estimateInput,
    fixedOverheadTokens,
    historyCount,
    historySummaryLastMessageId,
    inputTemplate,
    inputBudget,
    knowledgeBaseToken,
    maxTokens,
    memorySummaryRaw,
    messageRevision,
    model,
    reportedInputTokenFloorAfterMessageId,
    warmedTokenCounts,
  ]);

  const fixedTokens =
    systemRoleToken + memoryToken + historySummaryToken + toolsToken + knowledgeBaseToken + skillToken;
  const localWhole = fixedTokens + messageTokens;
  const scaledWhole = scaleLocalTokens(localWhole, multiplier);
  const scaledTail = scaleLocalTokens(
    tailTokens + (anchorBaseline?.overheadDelta ?? 0),
    multiplier,
  );
  const uncalibratedTail = tailTokens + (anchorBaseline?.overheadDelta ?? 0);

  let chatsTokenDisplay: number;
  let totalToken: number;
  let uncalibratedTokens: number;
  if (anchorReportedInputTokens !== undefined && anchorBaseline) {
    totalToken = anchorReportedInputTokens + scaledTail + knowledgeBaseToken;
    uncalibratedTokens = anchorReportedInputTokens + uncalibratedTail + knowledgeBaseToken;
    chatsTokenDisplay = Math.max(0, totalToken - fixedTokens);
  } else {
    const floor = applyReportedInputTokenFloor(scaledWhole, reportedInputTokens, scaledTail);
    const uncalibratedFloor = applyReportedInputTokenFloor(
      localWhole,
      reportedInputTokens,
      uncalibratedTail,
    );
    totalToken = floor.totalToken;
    uncalibratedTokens = uncalibratedFloor.totalToken;
    chatsTokenDisplay = messageTokens + floor.chatsTokenDelta;
  }
  const ratioDenominator = inputBudget || maxTokens;
  const ratio = ratioDenominator > 0 ? totalToken / ratioDenominator : 0;

  return {
    chatInstructionToken,
    chatsToken: chatsTokenDisplay,
    historySummaryToken,
    historyWindow,
    imageTokens,
    inputBudget,
    inputTokenCount,
    knowledgeBaseToken,
    lastCompactionStatus,
    maxTokens,
    memoryToken,
    multiplier,
    ratio,
    reservedOutput,
    roleSettingsToken,
    systemRoleToken,
    toolsToken,
    topicChatsToken,
    totalToken,
    uncalibratedTokens,
  };
};
