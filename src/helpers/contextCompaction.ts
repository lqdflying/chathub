import {
  applyToolResultWireContent,
  applyUserInputTemplate,
  getSlicedMessages,
} from '@lobechat/context-engine';
import { isAnthropicAlwaysOnThinkingModel } from '@lobechat/model-runtime';
import { chainSummaryHistory } from '@lobechat/prompts';
import {
  type GPT5ReasoningEffort,
  type MemoryCompactionTrigger,
  resolveGPT5ReasoningEffort,
  type UIChatMessage,
} from '@lobechat/types';
import { sha256 } from 'js-sha256';
import { LOBE_DEFAULT_MODEL_LIST, ModelProvider, findRetiredModelCard } from 'model-bank';

import { createCompactionToolDigest } from '@/helpers/compactionToolDigest';
import { countContextTextTokens } from '@/helpers/contextTokenCount';
import { fallbackTokenCount } from '@/utils/tokenizer';

/** Models at or above this window may expand past configured historyCount when budget remains. */
export const LARGE_CONTEXT_WINDOW_TOKENS = 128_000;

/** Keep expanded history under this fraction of the input budget (fixed overhead + chats). */
export const LARGE_CONTEXT_EXPAND_WATERMARK = 0.55;

/** @deprecated Window math uses the shared tokenizer. Kept so older imports still resolve. */
export const CONTEXT_CHARS_PER_TOKEN_ESTIMATE = 2;

/** One message of wire framing, matching the context estimate. */
const HISTORY_WINDOW_FRAMING_TOKENS = 3;

export type MessageLikeForHistoryWindow = Pick<
  UIChatMessage,
  'content' | 'plugin' | 'role' | 'tools' | 'tool_call_id'
>;

/** Synthetic row id for the unsent editor draft in next-request window math. */
export const PENDING_CONTEXT_INPUT_MESSAGE_ID = '__pending_input__';

/** Represent the pending editor input as the next user row, matching the post-send payload. */
export const appendPendingUserInputForContextWindow = (
  messages: UIChatMessage[],
  pendingInput?: string,
  pendingHasFiles?: boolean,
): UIChatMessage[] => {
  if (pendingInput) {
    return [
      ...messages,
      {
        content: pendingInput,
        id: PENDING_CONTEXT_INPUT_MESSAGE_ID,
        role: 'user',
      } as UIChatMessage,
    ];
  }

  if (pendingHasFiles) {
    return [
      ...messages,
      {
        content: '',
        id: PENDING_CONTEXT_INPUT_MESSAGE_ID,
        role: 'user',
      } as UIChatMessage,
    ];
  }

  return messages;
};

const serializeMessageForHistoryWindow = (
  message: MessageLikeForHistoryWindow,
  inputTemplate?: string,
): string => {
  const rawContent =
    message.role === 'user'
      ? applyUserInputTemplate(inputTemplate, message.content ?? '')
      : (message.content ?? '');
  // Match the wire: stored tool bodies are sent in full.
  const content =
    message.role === 'tool' ? applyToolResultWireContent(rawContent, message) : rawContent;
  const parts = [`${message.role ?? ''}:`, content];
  if (message.tool_call_id) parts.push(`tool_call_id:${message.tool_call_id}`);
  if (message.tools?.length) parts.push(JSON.stringify(message.tools));
  return parts.join('\n');
};

const serializeMessagesForHistoryWindow = (
  messages: MessageLikeForHistoryWindow[],
  inputTemplate?: string,
): string =>
  messages.map((message) => serializeMessageForHistoryWindow(message, inputTemplate)).join('\n');

export interface EffectiveHistoryWindow {
  enableHistoryCount: boolean;
  /** True when the large-window path included more than the configured historyCount. */
  expanded: boolean;
  historyCount: number;
}

/**
 * For large context windows, grow (or disable) the message-count truncate while the
 * approximate next-request chat payload still fits under LARGE_CONTEXT_EXPAND_WATERMARK.
 * Small windows keep the configured historyCount unchanged.
 */
export const resolveEffectiveHistoryWindow = ({
  enableHistoryCount,
  fixedOverheadTokens = 0,
  historyCount,
  inputTemplate,
  maxTokens,
  messageTokenCount,
  messagesAfterCursor,
}: {
  enableHistoryCount?: boolean;
  fixedOverheadTokens?: number;
  historyCount?: number;
  /** Applied to every included user row; must not be counted again as fixed overhead. */
  inputTemplate?: string;
  /** Input budget (context window minus reserved output), not the raw card window. */
  maxTokens?: number;
  /** Per-message count in the same units as the watermark. Defaults to the tokenizer fallback plus framing. */
  messageTokenCount?: (message: MessageLikeForHistoryWindow) => number;
  messagesAfterCursor: MessageLikeForHistoryWindow[];
}): EffectiveHistoryWindow => {
  if (!enableHistoryCount || historyCount === undefined) {
    return { enableHistoryCount: false, expanded: false, historyCount: historyCount ?? 0 };
  }

  if (historyCount <= 0) {
    return { enableHistoryCount: true, expanded: false, historyCount };
  }

  if (!maxTokens || maxTokens < LARGE_CONTEXT_WINDOW_TOKENS) {
    return { enableHistoryCount: true, expanded: false, historyCount };
  }

  const budgetTokens =
    Math.floor(maxTokens * LARGE_CONTEXT_EXPAND_WATERMARK) - Math.max(0, fixedOverheadTokens);
  if (budgetTokens <= 0) {
    return { enableHistoryCount: true, expanded: false, historyCount };
  }

  const countOne =
    messageTokenCount ??
    ((message: MessageLikeForHistoryWindow) =>
      fallbackTokenCount(serializeMessageForHistoryWindow(message, inputTemplate)) +
      HISTORY_WINDOW_FRAMING_TOKENS);
  // Counting can serialize tools, apply templates and estimate images. Share that
  // work only within this calculation, where the model and template are fixed.
  const costs = new Map<MessageLikeForHistoryWindow, number>();
  let total = 0;
  for (const message of messagesAfterCursor) {
    const tokens = countOne(message);
    costs.set(message, tokens);
    total += tokens;
  }
  if (total <= budgetTokens) {
    return { enableHistoryCount: false, expanded: true, historyCount };
  }

  // A larger historyCount only prepends rows. The slicer keeps the same latest
  // user and continuation tail, so token cost cannot decrease as the window grows.
  let best = historyCount;
  let low = Math.floor(historyCount) + 1;
  let high = messagesAfterCursor.length;
  while (low <= high) {
    const n = Math.floor((low + high) / 2);
    const sliced = getSlicedMessages(messagesAfterCursor, {
      enableHistoryCount: true,
      historyCount: n,
    }) as MessageLikeForHistoryWindow[];
    const tokens = sliced.reduce((sum, message) => sum + costs.get(message)!, 0);
    if (tokens <= budgetTokens) {
      best = n;
      low = n + 1;
    } else {
      high = n - 1;
    }
  }

  return {
    enableHistoryCount: true,
    expanded: best > historyCount,
    historyCount: best,
  };
};

export const CONTEXT_COMPACTION_DEFAULT_HIGH_WATERMARK = 0.8;
export const CONTEXT_COMPACTION_WATERMARK_GAP = 0.2;
export const CONTEXT_COMPACTION_MAX_SUMMARY_TOKENS = 400;
export const CONTEXT_COMPACTION_REASONING_HEADROOM_TOKENS = 2048;
export const CONTEXT_COMPACTION_MAX_BATCH_MESSAGES = 40;
export const MAX_PRE_SEND_BATCHES = 3;
/**
 * History Compress prompt size uses the shared tokenizer. The ASCII / non-ASCII
 * fallback is the failure path when that counter is unavailable.
 * @see https://api-docs.deepseek.com/news/news260424
 */
export const COMPACTION_SUMMARIZER_CHARS_PER_TOKEN = 1;
/** Keep prompt + completion under half the summarizer window after tokenizer slack. */
export const COMPACTION_SUMMARIZER_INPUT_BUDGET_RATIO = 0.45;

export interface SimpleCompletionSampling {
  max_tokens?: number;
  reasoning_effort?: GPT5ReasoningEffort;
  thinking?: { budget_tokens: number; type: 'disabled' } | { effort: 'low'; type: 'adaptive' };
}

/**
 * Retired DeepSeek Flash picker ids that still route upstream to `deepseek-flash`.
 * Keep them out of the built-in picker, but reuse `deepseek-flash` metadata
 * for simple-completion sampling and summarizer window sizing.
 * @see https://api-docs.deepseek.com/quick_start/pricing
 */
const DEEPSEEK_FLASH_SIMPLE_COMPLETION_ALIASES = new Set([
  'deepseek-v4-flash',
  'deepseek-v4-flash-vision-exp',
]);

/**
 * Only the exact provider+id card. A matching id on another provider is not
 * used — custom gateways must not inherit DeepSeek/OpenAI thinking fields.
 * Native DeepSeek Flash aliases resolve to the current Flash card; the
 * request still sends the saved model id.
 */
const findSimpleCompletionModelCard = (model: string, provider?: string) => {
  if (provider) {
    const exact = LOBE_DEFAULT_MODEL_LIST.find(
      (item) => item.id === model && item.providerId === provider,
    );
    if (exact) return exact;

    if (
      provider === ModelProvider.DeepSeek &&
      DEEPSEEK_FLASH_SIMPLE_COMPLETION_ALIASES.has(model)
    ) {
      return LOBE_DEFAULT_MODEL_LIST.find(
        (item) => item.id === 'deepseek-flash' && item.providerId === ModelProvider.DeepSeek,
      );
    }

    return findRetiredModelCard(model, provider);
  }

  return LOBE_DEFAULT_MODEL_LIST.find((item) => item.id === model) ?? findRetiredModelCard(model);
};

export const getListedModelMaxOutputTokens = (model: string, provider?: string): number | undefined => {
  const maxOutput = findSimpleCompletionModelCard(model, provider)?.maxOutput;
  return typeof maxOutput === 'number' && maxOutput > 0 ? maxOutput : undefined;
};

export const getListedModelContextWindowTokens = (
  model: string,
  provider?: string,
): number | undefined => {
  const window = findSimpleCompletionModelCard(model, provider)?.contextWindowTokens;
  return typeof window === 'number' && window > 0 ? window : undefined;
};

export const getCompactionSummarizerContextWindow = (model: string, provider?: string): number =>
  getListedModelContextWindowTokens(model, provider) ?? LARGE_CONTEXT_WINDOW_TOKENS;

/** Upper bound for a snapshot or configured History Compress window. */
export const MAX_COMPACTION_SUMMARIZER_CONTEXT_WINDOW = 16_777_216;

/** Accept a planner/worker snapshot window; reject floats, zero, and absurd sizes. */
export const parseCompactionSummarizerContextWindow = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    return undefined;
  }
  if (value < 1 || value > MAX_COMPACTION_SUMMARIZER_CONTEXT_WINDOW) return undefined;
  return value;
};

export const compactionPromptText = (
  messages: UIChatMessage[],
  previousSummary?: string,
  summaryMaxTokens = CONTEXT_COMPACTION_MAX_SUMMARY_TOKENS,
): string => {
  const payload = chainSummaryHistory(messages, previousSummary, { summaryMaxTokens });
  return JSON.stringify(payload.messages ?? []);
};

export const estimateCompactionPromptTokensFromCount = (
  serialized: string,
  tokenCount: number,
): number => Math.max(1, serialized ? tokenCount : 1);

export const estimateCompactionPromptTokens = (
  messages: UIChatMessage[],
  previousSummary?: string,
  summaryMaxTokens = CONTEXT_COMPACTION_MAX_SUMMARY_TOKENS,
): number => {
  const serialized = compactionPromptText(messages, previousSummary, summaryMaxTokens);
  return estimateCompactionPromptTokensFromCount(serialized, fallbackTokenCount(serialized));
};

/**
 * Bounded placeholder when a complete turn exceeds the History Compress budget.
 * Advances the compaction cursor without sending tool/code dumps to the summarizer.
 * Does not include message content.
 */
export const buildOversizedCompactionTurnStub = (
  messages: UIChatMessage[],
  previousSummary?: string,
): string => {
  const roleCounts = messages.reduce<Record<string, number>>((acc, message) => {
    acc[message.role] = (acc[message.role] ?? 0) + 1;
    return acc;
  }, {});
  const roleSummary = Object.entries(roleCounts)
    .map(([role, count]) => `${count} ${role}`)
    .join(', ');
  const stub = `[Compaction omitted ${messages.length} oversized message(s) (${roleSummary || 'unknown'}); content exceeded the History Compress input budget.]`;
  const prior = previousSummary?.trim();
  if (!prior) return stub;
  const merged = `${prior}\n\n${stub}`;
  const summaryCharLimit = 12_000;
  if (merged.length <= summaryCharLimit) return merged;
  const truncationMarker = '[Earlier topic summary truncated to keep recent facts.]';
  const separator = '\n\n';
  const reserved = truncationMarker.length + separator.length + stub.length + separator.length;
  const maxPrior = Math.max(0, summaryCharLimit - reserved);
  const newestTail = maxPrior > 0 ? prior.slice(-maxPrior) : '';
  return `${truncationMarker}${separator}${newestTail}${separator}${stub}`;
};

export const getCompactionSummarizerInputBudget = (
  summarizerContextWindow: number,
  summaryMaxTokens = CONTEXT_COMPACTION_MAX_SUMMARY_TOKENS,
): number => {
  const completion = summaryMaxTokens + CONTEXT_COMPACTION_REASONING_HEADROOM_TOKENS;
  return Math.max(
    2048,
    Math.floor(summarizerContextWindow * COMPACTION_SUMMARIZER_INPUT_BUDGET_RATIO) - completion,
  );
};

export interface SplitCompactionBatchesTokenOptions {
  previousSummary?: string;
  summarizerContextWindow?: number;
  summaryMaxTokens?: number;
}

const isGpt5ReasoningModelId = (model: string) =>
  model.startsWith('gpt-5') && !model.includes('chat');

const usesDocumentedThinkingTypeOff = ({
  cardUsesThinkingType,
  provider,
}: {
  cardUsesThinkingType: boolean;
  provider?: string;
}) => {
  if (provider === ModelProvider.Anthropic || provider === ModelProvider.AnthropicCompatible) {
    return true;
  }

  // Only listed cards: unknown DeepSeek/MiMo/Moonshot/Zhipu IDs must not invent `thinking`.
  return (
    cardUsesThinkingType &&
    (provider === ModelProvider.DeepSeek ||
      provider === ModelProvider.Mimo ||
      provider === ModelProvider.Moonshot ||
      provider === ModelProvider.Zhipu)
  );
};

/**
 * GLM-5.3 / Flash force thinking and expose `reasoning_effort`.
 * `thinking.type: "disabled"` is an API error; omitting effort defaults to `max`,
 * which can exhaust the bounded History Compress completion before any summary text.
 * https://docs.z.ai/guides/capabilities/thinking
 */
const cardForcesZhipuThinkingWithEffort = (extendParams: string[], provider?: string) =>
  provider === ModelProvider.Zhipu &&
  extendParams.includes('zhipuReasoningEffort') &&
  !extendParams.includes('enableReasoning');

/**
 * Sampling for title / translation / history-summary completions.
 * Pass `summaryMaxTokens` only when the caller wants an output cap
 * (compaction). Translation must omit it so long messages are not truncated.
 * The prompt uses the same Assist-preset cap (400/600/800); the API budget must
 * also cover thinking tokens that share the completion cap on reasoning models.
 */
export const buildSimpleCompletionSampling = ({
  model,
  provider,
  summaryMaxTokens,
}: {
  model: string;
  provider?: string;
  summaryMaxTokens?: number;
}): SimpleCompletionSampling => {
  const card = findSimpleCompletionModelCard(model, provider);
  const extendParams = card?.settings?.extendParams ?? [];
  const cardUsesThinkingType =
    Boolean(card?.abilities?.reasoning) ||
    extendParams.includes('thinking') ||
    extendParams.includes('enableReasoning');
  const sendGpt5Effort =
    extendParams.includes('gpt5ReasoningEffort') || (!card && isGpt5ReasoningModelId(model));
  const sendZhipuLowEffort = cardForcesZhipuThinkingWithEffort(extendParams, provider);
  const sendThinkingDisabled =
    usesDocumentedThinkingTypeOff({ cardUsesThinkingType, provider }) && !sendZhipuLowEffort;
  const needsReasoningBudget =
    cardUsesThinkingType ||
    sendGpt5Effort ||
    sendZhipuLowEffort ||
    sendThinkingDisabled ||
    extendParams.includes('reasoningEffort') ||
    !card;

  const sampling: SimpleCompletionSampling = {};

  if (typeof summaryMaxTokens === 'number') {
    sampling.max_tokens = needsReasoningBudget
      ? summaryMaxTokens + CONTEXT_COMPACTION_REASONING_HEADROOM_TOKENS
      : summaryMaxTokens;
  }

  if (sendGpt5Effort) {
    sampling.reasoning_effort = resolveGPT5ReasoningEffort(model, 'minimal').effort;
  }

  if (sendZhipuLowEffort) {
    sampling.reasoning_effort = 'low';
  }

  if (sendThinkingDisabled) {
    // Always-on Claude models reject `disabled`; the runtime would send their
    // default effort instead, and that thinking can use the whole summary budget.
    sampling.thinking = isAnthropicAlwaysOnThinkingModel(model)
      ? { effort: 'low', type: 'adaptive' }
      : { budget_tokens: 0, type: 'disabled' };
  }

  return sampling;
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const getContextCompactionWatermarks = (configuredHigh?: number) => {
  const high = clamp(configuredHigh ?? CONTEXT_COMPACTION_DEFAULT_HIGH_WATERMARK, 0.5, 0.99);

  return {
    high,
    low: Math.max(0.1, Number((high - CONTEXT_COMPACTION_WATERMARK_GAP).toFixed(2))),
  };
};

export const getMainTopicMessages = (messages: UIChatMessage[]) =>
  messages.filter((message) => !message.threadId);

export const getMessagesAfterHistorySummaryCursor = (
  messages: UIChatMessage[],
  cursorId?: string,
): UIChatMessage[] => {
  if (!cursorId) return messages;

  const cursorIndex = messages.findIndex(({ id }) => id === cursorId);
  return cursorIndex < 0 ? messages : messages.slice(cursorIndex + 1);
};

export const selectMessagesForContext = ({
  cursorId,
  enableHistoryCount,
  fixedOverheadTokens,
  historyCount,
  inputTemplate,
  maxTokens,
  messageTokenCount,
  messages,
  pendingHasFiles,
  pendingInput,
}: {
  cursorId?: string;
  enableHistoryCount?: boolean;
  fixedOverheadTokens?: number;
  historyCount?: number;
  inputTemplate?: string;
  maxTokens?: number;
  messageTokenCount?: (message: MessageLikeForHistoryWindow) => number;
  messages: UIChatMessage[];
  pendingHasFiles?: boolean;
  pendingInput?: string;
}) => {
  const nextRequestMessages = appendPendingUserInputForContextWindow(
    messages,
    pendingInput,
    pendingHasFiles,
  );
  const afterCursor = getMessagesAfterHistorySummaryCursor(nextRequestMessages, cursorId);
  const effective = resolveEffectiveHistoryWindow({
    enableHistoryCount,
    fixedOverheadTokens,
    historyCount,
    inputTemplate,
    maxTokens,
    messageTokenCount,
    messagesAfterCursor: afterCursor,
  });

  return getSlicedMessages(afterCursor, {
    enableHistoryCount: effective.enableHistoryCount,
    historyCount: effective.historyCount,
  }) as UIChatMessage[];
};

export interface PendingCompactionHistory {
  pendingMessages: UIChatMessage[];
  previousSummary: string;
  rebuildingSummary: boolean;
}

export const resolvePendingCompactionHistory = ({
  cursorId,
  historySummary,
  messages,
}: {
  cursorId?: string;
  historySummary?: string;
  messages: UIChatMessage[];
}): PendingCompactionHistory => {
  const cursorIndex = cursorId ? messages.findIndex(({ id }) => id === cursorId) : -1;
  const hasSummary = !!historySummary?.trim();

  if (cursorIndex >= 0) {
    return {
      pendingMessages: messages.slice(cursorIndex + 1),
      previousSummary: historySummary?.trim() ?? '',
      rebuildingSummary: false,
    };
  }

  return {
    pendingMessages: messages,
    previousSummary: '',
    rebuildingSummary: hasSummary,
  };
};

/** Prefixes always end immediately before a later user turn, so active tool tails stay intact. */
export const getSettledCompactionPrefixes = (messages: UIChatMessage[]): UIChatMessage[][] => {
  const latestUserIndex = messages.findLastIndex(({ role }) => role === 'user');
  if (latestUserIndex <= 0) return [];

  const eligibleMessages = messages.slice(0, latestUserIndex);
  const prefixes: UIChatMessage[][] = [];
  let hasUserMessage = false;

  for (let index = 0; index < eligibleMessages.length; index += 1) {
    if (eligibleMessages[index].role === 'user') hasUserMessage = true;
    if (hasUserMessage && messages[index + 1]?.role === 'user') {
      prefixes.push(eligibleMessages.slice(0, index + 1));
    }
  }

  return prefixes;
};

export const selectMessageCountCompactionPrefix = (
  pendingMessages: UIChatMessage[],
  historyCount: number,
): UIChatMessage[] => {
  const prefixes = getSettledCompactionPrefixes(pendingMessages);
  if (!prefixes.length) return [];

  const keptMessages = getSlicedMessages(pendingMessages, {
    enableHistoryCount: true,
    historyCount,
  });
  const firstKeptId = keptMessages[0]?.id;
  const firstKeptIndex = firstKeptId
    ? pendingMessages.findIndex(({ id }) => id === firstKeptId)
    : pendingMessages.length;

  if (firstKeptIndex <= 0) return [];

  return prefixes.find((prefix) => prefix.length >= firstKeptIndex) ?? prefixes.at(-1) ?? [];
};

export const selectDefaultCompactionPrefix = (
  pendingMessages: UIChatMessage[],
  trigger: MemoryCompactionTrigger,
  historyCount: number,
) => {
  if (trigger === 'message_count') {
    return selectMessageCountCompactionPrefix(pendingMessages, historyCount);
  }

  return getSettledCompactionPrefixes(pendingMessages).at(-1) ?? [];
};

const splitCompactionBatchesByMessageCount = (
  messages: UIChatMessage[],
  maxMessages: number,
): UIChatMessage[][] => {
  if (!messages.length) return [];

  const batches: UIChatMessage[][] = [];
  let remaining = messages;

  while (remaining.length > 0) {
    if (remaining.length <= maxMessages) {
      batches.push(remaining);
      break;
    }

    let batchEnd = -1;
    for (let index = 0; index < Math.min(maxMessages, remaining.length); index += 1) {
      if (remaining[index + 1]?.role === 'user') batchEnd = index + 1;
    }

    if (batchEnd < 0) {
      const nextTurnIndex = remaining.findIndex(
        ({ role }, index) => index >= maxMessages && role === 'user',
      );
      batchEnd = nextTurnIndex > 0 ? nextTurnIndex : remaining.length;
    }

    batches.push(remaining.slice(0, batchEnd));
    remaining = remaining.slice(batchEnd);
  }

  return batches;
};

/** Exclusive index of the next complete turn (ends before the following `user`, or at EOF). */
const nextCompleteTurnEnd = (messages: UIChatMessage[], from = 0): number => {
  if (from >= messages.length) return messages.length;
  for (let index = from; index < messages.length; index += 1) {
    if (index + 1 === messages.length || messages[index + 1]?.role === 'user') {
      return index + 1;
    }
  }
  return messages.length;
};

const splitCompactionBatchesByTokens = async (
  messages: UIChatMessage[],
  maxMessages: number,
  options: SplitCompactionBatchesTokenOptions & { summarizerContextWindow: number },
): Promise<UIChatMessage[][]> => {
  if (!messages.length) return [];

  const budget = getCompactionSummarizerInputBudget(
    options.summarizerContextWindow,
    options.summaryMaxTokens,
  );
  const batches: UIChatMessage[][] = [];
  let remaining = messages;

  while (remaining.length > 0) {
    const firstTurnEnd = nextCompleteTurnEnd(remaining, 0);
    if (firstTurnEnd <= 0) break;
    if (firstTurnEnd === remaining.length && remaining[firstTurnEnd - 1]?.role === 'user') {
      // Trailing user-only remainder is not a settled turn; never persist a user cursor.
      break;
    }

    const firstTurnTokens = await countCompactionPromptTokens(
      remaining.slice(0, firstTurnEnd),
      options.previousSummary,
      options.summaryMaxTokens,
    );
    // Keep an oversized complete turn as its own batch; the worker/client soft-stubs
    // it (advances the cursor) instead of failing the whole compaction job.
    if (firstTurnTokens > budget) {
      batches.push(remaining.slice(0, firstTurnEnd));
      remaining = remaining.slice(firstTurnEnd);
      continue;
    }

    let batchEnd = firstTurnEnd;
    while (batchEnd < remaining.length) {
      const nextTurnEnd = nextCompleteTurnEnd(remaining, batchEnd);
      if (nextTurnEnd <= batchEnd) break;
      if (nextTurnEnd > maxMessages && batchEnd > 0) break;
      const estimated = await countCompactionPromptTokens(
        remaining.slice(0, nextTurnEnd),
        options.previousSummary,
        options.summaryMaxTokens,
      );
      if (estimated > budget) break;
      batchEnd = nextTurnEnd;
    }

    batches.push(remaining.slice(0, batchEnd));
    remaining = remaining.slice(batchEnd);
  }

  return batches;
};

export const countCompactionPromptTokens = async (
  messages: UIChatMessage[],
  previousSummary?: string,
  summaryMaxTokens = CONTEXT_COMPACTION_MAX_SUMMARY_TOKENS,
): Promise<number> => {
  const serialized = compactionPromptText(messages, previousSummary, summaryMaxTokens);
  const counted = await countContextTextTokens(serialized);
  return estimateCompactionPromptTokensFromCount(serialized, counted.count);
};

export const splitCompactionBatches = async (
  messages: UIChatMessage[],
  maxMessages = CONTEXT_COMPACTION_MAX_BATCH_MESSAGES,
  tokenOptions?: SplitCompactionBatchesTokenOptions,
): Promise<UIChatMessage[][]> => {
  const window = tokenOptions?.summarizerContextWindow;
  if (window && window > 0) {
    return splitCompactionBatchesByTokens(messages, maxMessages, {
      ...tokenOptions,
      summarizerContextWindow: window,
    });
  }

  return splitCompactionBatchesByMessageCount(messages, maxMessages);
};

export const COMPACTION_FINGERPRINT_HEX_PATTERN = /^[\da-f]{64}$/;

export const createCompactionFingerprint = ({
  cursorId,
  messages,
  summary,
}: {
  cursorId?: string;
  messages: Array<{
    compactionToolDigest?: string | null;
    content: string | null;
    id: string;
    role: string;
  }>;
  summary?: string;
}) =>
  sha256(
    JSON.stringify([
      cursorId || null,
      summary || null,
      messages.map(({ compactionToolDigest, content, id, role }) => {
        if (role !== 'tool') return [id, role, content ?? null];
        // Only browser-visible tool bodies can be hashed without a server key.
        const digest =
          compactionToolDigest === undefined
            ? createCompactionToolDigest(id, content)
            : compactionToolDigest;
        return [id, role, digest];
      }),
    ]),
  );
