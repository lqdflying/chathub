/* eslint-disable sort-keys-fix/sort-keys-fix, typescript-sort-keys/interface */
import { z } from 'zod';

import { SearchMode } from '../search';

export type GPT5ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type XaiReasoningEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh';

export interface XaiReasoningEffortResolution {
  effort: XaiReasoningEffort | undefined;
  effortValues: readonly XaiReasoningEffort[];
  sendWhenUnset?: boolean;
}

const GROK46_REASONING_EFFORTS: readonly XaiReasoningEffort[] = ['low', 'medium', 'high', 'xhigh'];
const GROK45_REASONING_EFFORTS: readonly XaiReasoningEffort[] = ['low', 'medium', 'high'];
const GROK43_REASONING_EFFORTS: readonly XaiReasoningEffort[] = ['none', 'low', 'medium', 'high'];

const normalizeXaiModelId = (model: string) => model.trim().toLowerCase();

/**
 * Official Grok reasoning effort by family.
 * 4.7 and 4.7-build-fast: low|medium|high (default)|xhigh — cannot disable.
 * 4.6: low|medium|high (default)|xhigh — cannot disable.
 * 4.5: low|medium|high; leftover xhigh is sent as high.
 * 4.3: none|low (default)|medium|high.
 * @see https://docs.x.ai/developers/grok-4-7
 * @see https://docs.x.ai/developers/model-capabilities/text/reasoning
 */
export const resolveXaiReasoningEffort = (
  model: string,
  requestedEffort: XaiReasoningEffort | undefined,
): XaiReasoningEffortResolution => {
  const id = normalizeXaiModelId(model);
  if (id.includes('non-reasoning')) {
    return { effort: undefined, effortValues: [] };
  }

  // grok-4.7-build-fast contains grok-4.7.
  if (id.includes('grok-4.7') || id.includes('grok-4.6')) {
    return {
      effort: GROK46_REASONING_EFFORTS.includes(requestedEffort as XaiReasoningEffort)
        ? (requestedEffort as XaiReasoningEffort)
        : 'high',
      effortValues: GROK46_REASONING_EFFORTS,
      sendWhenUnset: true,
    };
  }

  if (id.includes('grok-4.5')) {
    const mapped = requestedEffort === 'xhigh' ? 'high' : requestedEffort;
    return {
      effort: GROK45_REASONING_EFFORTS.includes(mapped as XaiReasoningEffort)
        ? (mapped as XaiReasoningEffort)
        : 'high',
      effortValues: GROK45_REASONING_EFFORTS,
      sendWhenUnset: true,
    };
  }

  if (id.includes('grok-4.3')) {
    const mapped = requestedEffort === 'xhigh' ? 'high' : requestedEffort;
    return {
      effort: GROK43_REASONING_EFFORTS.includes(mapped as XaiReasoningEffort)
        ? (mapped as XaiReasoningEffort)
        : 'low',
      effortValues: GROK43_REASONING_EFFORTS,
      sendWhenUnset: true,
    };
  }

  return { effort: undefined, effortValues: [] };
};

export type StepfunReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface StepfunReasoningEffortResolution {
  effort: StepfunReasoningEffort | undefined;
  effortValues: readonly StepfunReasoningEffort[];
  sendWhenUnset?: boolean;
}

const STEP5_REASONING_EFFORTS: readonly StepfunReasoningEffort[] = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

/**
 * StepFun `step-5` reasoning effort: low|medium|high|xhigh|max. Other ids get none.
 * Unset resolves to `xhigh`: ChatHub favors answer quality over StepFun's recommended
 * `medium`. The slider position equals the value sent.
 * @see https://platform.stepfun.ai/docs/en/guides/developer/reasoning
 */
export const resolveStepfunReasoningEffort = (
  model: string,
  requestedEffort: StepfunReasoningEffort | undefined,
): StepfunReasoningEffortResolution => {
  if (model.trim().toLowerCase() !== 'step-5') {
    return { effort: undefined, effortValues: [] };
  }

  return {
    effort: STEP5_REASONING_EFFORTS.includes(requestedEffort as StepfunReasoningEffort)
      ? (requestedEffort as StepfunReasoningEffort)
      : 'xhigh',
    effortValues: STEP5_REASONING_EFFORTS,
    sendWhenUnset: true,
  };
};

export interface GPT5ReasoningEffortResolution {
  effort: GPT5ReasoningEffort;
  effortValues: readonly GPT5ReasoningEffort[];
  sendWhenUnset?: boolean;
}

const GPT6_ASTRA_REASONING_EFFORTS: readonly GPT5ReasoningEffort[] = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];
const GPT61_SOL_REASONING_EFFORTS: readonly GPT5ReasoningEffort[] = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];
const GPT56_SOL_REASONING_EFFORTS: readonly GPT5ReasoningEffort[] = ['high', 'xhigh', 'max'];
const GPT56_FAMILY_REASONING_EFFORTS: readonly GPT5ReasoningEffort[] = [
  'none',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];
const GPT55_REASONING_EFFORTS: readonly GPT5ReasoningEffort[] = ['high', 'xhigh'];
const LEGACY_GPT5_REASONING_EFFORTS: readonly GPT5ReasoningEffort[] = [
  'minimal',
  'low',
  'medium',
  'high',
];

export const resolveGPT5ReasoningEffort = (
  model: string,
  requestedEffort: GPT5ReasoningEffort | undefined,
): GPT5ReasoningEffortResolution => {
  if (model.startsWith('gpt-6.2-astra') || model.startsWith('gpt-6.3-astra')) {
    return {
      effort: GPT6_ASTRA_REASONING_EFFORTS.includes(requestedEffort as GPT5ReasoningEffort)
        ? (requestedEffort as GPT5ReasoningEffort)
        : 'xhigh',
      effortValues: GPT6_ASTRA_REASONING_EFFORTS,
      sendWhenUnset: true,
    };
  }

  if (model.startsWith('gpt-6-astra')) {
    return {
      effort: GPT6_ASTRA_REASONING_EFFORTS.includes(requestedEffort as GPT5ReasoningEffort)
        ? (requestedEffort as GPT5ReasoningEffort)
        : 'high',
      effortValues: GPT6_ASTRA_REASONING_EFFORTS,
      sendWhenUnset: true,
    };
  }

  if (model.startsWith('gpt-6.1-sol')) {
    return {
      effort: GPT61_SOL_REASONING_EFFORTS.includes(requestedEffort as GPT5ReasoningEffort)
        ? (requestedEffort as GPT5ReasoningEffort)
        : 'xhigh',
      effortValues: GPT61_SOL_REASONING_EFFORTS,
      sendWhenUnset: true,
    };
  }

  if (model === 'gpt-5.6-sol') {
    return {
      effort: GPT56_SOL_REASONING_EFFORTS.includes(requestedEffort as GPT5ReasoningEffort)
        ? (requestedEffort as GPT5ReasoningEffort)
        : 'high',
      effortValues: GPT56_SOL_REASONING_EFFORTS,
      sendWhenUnset: true,
    };
  }

  if (model.startsWith('gpt-5.6')) {
    return {
      effort: GPT56_FAMILY_REASONING_EFFORTS.includes(requestedEffort as GPT5ReasoningEffort)
        ? (requestedEffort as GPT5ReasoningEffort)
        : 'medium',
      effortValues: GPT56_FAMILY_REASONING_EFFORTS,
    };
  }

  if (model.startsWith('gpt-5.5')) {
    return {
      effort: GPT55_REASONING_EFFORTS.includes(requestedEffort as GPT5ReasoningEffort)
        ? (requestedEffort as GPT5ReasoningEffort)
        : 'high',
      effortValues: GPT55_REASONING_EFFORTS,
      sendWhenUnset: true,
    };
  }

  return {
    effort: LEGACY_GPT5_REASONING_EFFORTS.includes(requestedEffort as GPT5ReasoningEffort)
      ? (requestedEffort as GPT5ReasoningEffort)
      : 'medium',
    effortValues: LEGACY_GPT5_REASONING_EFFORTS,
  };
};

export interface WorkingModel {
  model: string;
  provider: string;
}

export interface LobeAgentChatConfig {
  displayMode?: 'chat' | 'docs';

  /** Automatic retrieval for the assistant's Default Topic. Saved topics keep their own choice. */
  defaultAutomaticRag?: boolean;
  enableAutoCreateTopic?: boolean;
  autoCreateTopicThreshold: number;

  enableMaxTokens?: boolean;

  /**
   * 是否开启流式输出
   */
  enableStreaming?: boolean;

  /**
   * 是否开启推理
   */
  enableReasoning?: boolean;
  /**
   * Moonshot kimi-k2.6 only: Preserved Thinking (`thinking.keep: "all"` in API).
   */
  moonshotPreservedReasoning?: boolean;
  /**
   * MiniMax OpenAI-compatible: when false, sets `reasoning_split: false` so thinking
   * stays in `content` (`<think>` tags) instead of `reasoning_content` /
   * `reasoning_details`. Does **not** turn thinking off. Default on.
   */
  minimaxReasoningSplit?: boolean;
  /**
   * Zhipu GLM reasoning effort. GLM-5.2: 'max' | 'high' | 'skip' ('skip' → API `none`).
   * GLM-5.3 / GLM-5.3-Flash: 'low' | 'high' | 'max' (thinking cannot be disabled;
   * leftover 'skip' maps to API `low`). Only sent when thinking is on.
   */
  zhipuReasoningEffort?: 'high' | 'low' | 'max' | 'skip';
  /**
   * Zhipu GLM: when true, enables Preserved Thinking (`thinking.clear_thinking: false`),
   * replaying historical `reasoning_content` unmodified for multi-turn reasoning
   * continuity. Default false (Zhipu server default strips prior thinking from
   * context to reduce cost).
   */
  zhipuPreservedThinking?: boolean;
  /**
   * 自定义推理强度
   */
  enableReasoningEffort?: boolean;
  reasoningBudgetToken?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  gpt5ReasoningEffort?: GPT5ReasoningEffort;
  /**
   * xAI Grok reasoning effort. Family-specific:
   * grok-4.7 and grok-4.7-build-fast low|medium|high|xhigh;
   * grok-4.6 low|medium|high|xhigh; grok-4.5 low|medium|high;
   * grok-4.3 none|low|medium|high.
   */
  xaiReasoningEffort?: XaiReasoningEffort;
  /**
   * StepFun reasoning effort, `step-5` only: low|medium|high|xhigh|max.
   */
  stepfunReasoningEffort?: StepfunReasoningEffort;
  /**
   * 输出文本详细程度控制
   */
  textVerbosity?: 'low' | 'medium' | 'high';
  thinking?: 'disabled' | 'auto' | 'enabled';
  thinkingBudget?: number;
  /**
   * 禁用上下文缓存
   */
  disableContextCaching?: boolean;
  /**
   * 历史消息条数
   */
  historyCount?: number;
  /**
   * 开启历史记录条数
   */
  enableHistoryCount?: boolean;
  /**
   * 历史消息长度压缩阈值
   */
  enableCompressHistory?: boolean;

  /**
   * Preset: minimal | balanced | rich — maps to historyCount, compression, token auto-compact
   */
  assistanceLevel?: 'balanced' | 'minimal' | 'rich';

  /**
   * When estimated context usage exceeds contextCompactThreshold, run compaction (best-effort)
   */
  enableTokenThresholdAutoCompact?: boolean;

  /** Fraction of model context window (0.5–0.99) before token-based auto compact */
  contextCompactThreshold?: number;

  /**
   * Master switch for assistant memory (fixed + dynamic): injection, rollup, and the
   * save-memory tool. Default true; turn off for stateless assistants.
   */
  enableAssistantMemory?: boolean;

  /**
   * @deprecated Kept for read-time migration into `memoryDreamScheduleFrequency`.
   * Former "Daily topic note" toggle — do not read at runtime.
   */
  enableDailyMemorySummary?: boolean;

  /**
   * @deprecated Kept for read-time migration into `memoryDreamScheduleFrequency`.
   * Former periodic rollup toggle — do not read at runtime.
   */
  enablePeriodicAssistantMemoryRollup?: boolean;

  /**
   * Keep the newest N single-day dream-memory cards; older single-day cards merge
   * into one range-tagged card. Default 14; range 1–90.
   */
  memoryDreamMaxEntries?: number;

  /**
   * Server-side memory dream schedule. Times are UTC.
   * `'off'` (default) / `'daily'` / `'weekly'`.
   */
  memoryDreamScheduleFrequency?: 'daily' | 'off' | 'weekly';

  /** Earliest UTC time (`HH:mm`) the dream may run. Default `'02:00'`. */
  memoryDreamScheduleTime?: string;

  /** UTC weekday (0 = Sunday … 6 = Saturday) when frequency is `'weekly'`. Default 0. */
  memoryDreamScheduleWeekday?: number;

  /** Append snapshot excerpts to topic metadata on compaction; optional prompt injection */
  enableUserMemoryArchive?: boolean;

  inputTemplate?: string;

  searchMode?: SearchMode;
  searchFCModel?: WorkingModel;
  urlContext?: boolean;
  useModelBuiltinSearch?: boolean;
}
/* eslint-enable */

export const AgentChatConfigSchema = z.object({
  assistanceLevel: z.enum(['balanced', 'minimal', 'rich']).optional(),
  autoCreateTopicThreshold: z.number().default(2),
  contextCompactThreshold: z.number().min(0.5).max(0.99).optional(),
  defaultAutomaticRag: z.boolean().optional(),
  displayMode: z.enum(['chat', 'docs']).optional(),
  enableAssistantMemory: z.boolean().optional(),
  enableAutoCreateTopic: z.boolean().optional(),
  enableCompressHistory: z.boolean().optional(),
  enableDailyMemorySummary: z.boolean().optional(),
  enableHistoryCount: z.boolean().optional(),
  enableMaxTokens: z.boolean().optional(),
  enablePeriodicAssistantMemoryRollup: z.boolean().optional(),
  enableReasoning: z.boolean().optional(),
  enableReasoningEffort: z.boolean().optional(),
  enableStreaming: z.boolean().optional(),
  enableTokenThresholdAutoCompact: z.boolean().optional(),
  enableUserMemoryArchive: z.boolean().optional(),
  gpt5ReasoningEffort: z
    .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
    .optional(),
  historyCount: z.number().optional(),
  memoryDreamMaxEntries: z.number().int().min(1).max(90).optional(),
  memoryDreamScheduleFrequency: z.enum(['daily', 'off', 'weekly']).optional(),
  memoryDreamScheduleTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):([0-5]\d)$/)
    .optional(),
  memoryDreamScheduleWeekday: z.number().int().min(0).max(6).optional(),
  minimaxReasoningSplit: z.boolean().optional(),
  moonshotPreservedReasoning: z.boolean().optional(),
  reasoningBudgetToken: z.number().optional(),
  reasoningEffort: z.enum(['low', 'medium', 'high']).optional(),
  searchFCModel: z
    .object({
      model: z.string(),
      provider: z.string(),
    })
    .optional(),
  searchMode: z.enum(['off', 'on', 'auto']).optional(),
  stepfunReasoningEffort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  textVerbosity: z.enum(['low', 'medium', 'high']).optional(),
  xaiReasoningEffort: z.enum(['none', 'low', 'medium', 'high', 'xhigh']).optional(),
  zhipuPreservedThinking: z.boolean().optional(),
  zhipuReasoningEffort: z.enum(['max', 'high', 'low', 'skip']).optional(),
});
