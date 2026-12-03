import {
  REASONING_BUDGET_TOKEN_ADAPTIVE,
  getAnthropicDefaultEffort,
  isAnthropicAdaptiveThinkingOnlyModel,
  isAnthropicAlwaysOnThinkingModel,
  supportsAnthropicAdaptiveThinking,
} from '@lobechat/model-runtime';
import type { LobeAgentChatConfig } from '@lobechat/types';
import {
  resolveGPT5ReasoningEffort,
  resolveStepfunReasoningEffort,
  resolveXaiReasoningEffort,
} from '@lobechat/types';
import type { ExtendParamsType, ModelSearchImplementType } from 'model-bank';
import { ModelProvider } from 'model-bank';

import {
  isModelNativeSearchDisabledProvider,
  resolveUseModelBuiltinSearch,
} from '@/helpers/modelNativeSearch';

const VALID_REASONING_EFFORTS = new Set(['low', 'medium', 'high']);

/**
 * A saved `-1` selects Claude adaptive thinking. It stays in the agent config after
 * a switch to another model, and a manual budget must be a positive token count.
 */
const resolveReasoningBudgetTokens = (budget?: number) =>
  budget && budget !== REASONING_BUDGET_TOKEN_ADAPTIVE ? budget : 1024;

const isZhipuGlm53 = (model: string) => model.toLowerCase().startsWith('glm-5.3');

/** GLM-5.2 skip → API none; GLM-5.3 leftover skip/none/minimal → low. */
const mapZhipuReasoningEffortForApi = (model: string, effort: string) => {
  if (isZhipuGlm53(model)) {
    if (effort === 'skip' || effort === 'none' || effort === 'minimal') return 'low';
    if (effort === 'medium') return 'high';
    if (effort === 'xhigh') return 'max';
    if (effort === 'low' || effort === 'high' || effort === 'max') return effort;
    return 'max';
  }
  return effort === 'skip' ? 'none' : effort;
};

const isAnthropicRuntimeProvider = (provider?: string) =>
  provider === ModelProvider.Anthropic || provider === ModelProvider.AnthropicCompatible;

export interface ModelSearchConfig {
  enabledSearch: boolean;
  isModelHasBuiltinSearch: boolean;
  isProviderHasBuiltinSearch: boolean;
  useApplicationBuiltinSearchTool: boolean;
  useModelSearch: boolean;
}

export const resolveModelSearchConfig = ({
  mimoTokenPlanEnv,
  modelSearchImpl,
  provider,
  providerBaseURL,
  providerHasBuiltinSearch = false,
  searchMode,
  useModelBuiltinSearch,
}: {
  mimoTokenPlanEnv?: boolean;
  modelSearchImpl?: ModelSearchImplementType;
  provider: string;
  providerBaseURL?: string;
  providerHasBuiltinSearch?: boolean;
  searchMode?: LobeAgentChatConfig['searchMode'];
  useModelBuiltinSearch?: boolean;
}): ModelSearchConfig => {
  const enabledSearch = searchMode !== 'off';
  const isModelHasBuiltinSearch = Boolean(modelSearchImpl);
  const modelNativeSearchDisabled = isModelNativeSearchDisabledProvider(provider, providerBaseURL, {
    mimoTokenPlanEnv,
  });
  const useModelSearch = modelNativeSearchDisabled
    ? false
    : ((providerHasBuiltinSearch || isModelHasBuiltinSearch) &&
        resolveUseModelBuiltinSearch(provider, useModelBuiltinSearch)) ||
      modelSearchImpl === 'internal' ||
      false;

  return {
    enabledSearch,
    isModelHasBuiltinSearch,
    isProviderHasBuiltinSearch: providerHasBuiltinSearch,
    useApplicationBuiltinSearchTool: enabledSearch && !useModelSearch,
    useModelSearch,
  };
};

export const buildModelExtendParams = ({
  chatConfig,
  model,
  modelExtendParams,
  provider,
}: {
  chatConfig?: Partial<LobeAgentChatConfig>;
  model: string;
  modelExtendParams?: readonly ExtendParamsType[];
  provider: string;
}): Record<string, unknown> => {
  const extendParams: Record<string, unknown> = {};
  if (!chatConfig || !modelExtendParams?.length) return extendParams;

  const anthropicAdaptiveThinking = {
    effort: VALID_REASONING_EFFORTS.has(chatConfig.reasoningEffort || '')
      ? chatConfig.reasoningEffort
      : getAnthropicDefaultEffort(model),
    type: 'adaptive' as const,
  };

  const useAnthropicAdaptiveThinking =
    isAnthropicRuntimeProvider(provider) &&
    supportsAnthropicAdaptiveThinking(model) &&
    (chatConfig.reasoningBudgetToken === REASONING_BUDGET_TOKEN_ADAPTIVE ||
      isAnthropicAdaptiveThinkingOnlyModel(model));

  if (isAnthropicRuntimeProvider(provider) && isAnthropicAlwaysOnThinkingModel(model)) {
    extendParams.thinking = anthropicAdaptiveThinking;
  } else if (modelExtendParams.includes('enableReasoning')) {
    if (chatConfig.enableReasoning) {
      if (useAnthropicAdaptiveThinking) {
        extendParams.thinking = anthropicAdaptiveThinking;
      } else {
        extendParams.thinking = {
          budget_tokens: resolveReasoningBudgetTokens(chatConfig.reasoningBudgetToken),
          type: 'enabled',
          ...(model === 'kimi-k2.6' && chatConfig.moonshotPreservedReasoning
            ? { keep: 'all' as const }
            : {}),
          ...(provider === ModelProvider.Zhipu && chatConfig.zhipuPreservedThinking
            ? { clear_thinking: false as const }
            : {}),
        };
      }
    } else {
      extendParams.thinking = {
        budget_tokens: 0,
        type: 'disabled',
      };
    }
  } else if (
    provider === ModelProvider.Zhipu &&
    modelExtendParams.includes('zhipuPreservedThinking') &&
    chatConfig.zhipuPreservedThinking
  ) {
    extendParams.thinking = {
      budget_tokens: 0,
      clear_thinking: false,
      type: 'enabled',
    };
  } else if (modelExtendParams.includes('reasoningBudgetToken')) {
    if (useAnthropicAdaptiveThinking) {
      extendParams.thinking = anthropicAdaptiveThinking;
    } else {
      extendParams.thinking = {
        budget_tokens: resolveReasoningBudgetTokens(chatConfig.reasoningBudgetToken),
        type: 'enabled',
      };
    }
  }

  if (modelExtendParams.includes('disableContextCaching') && chatConfig.disableContextCaching) {
    extendParams.enabledContextCaching = false;
  }

  if (
    modelExtendParams.includes('reasoningEffort') &&
    (chatConfig.reasoningEffort || chatConfig.enableReasoningEffort)
  ) {
    if (provider === ModelProvider.DeepSeek) {
      if (chatConfig.enableReasoning) extendParams.reasoning_effort = 'max';
    } else {
      extendParams.reasoning_effort = VALID_REASONING_EFFORTS.has(chatConfig.reasoningEffort || '')
        ? chatConfig.reasoningEffort
        : undefined;
    }
  }

  if (modelExtendParams.includes('gpt5ReasoningEffort')) {
    const { effort, sendWhenUnset } = resolveGPT5ReasoningEffort(
      model,
      chatConfig.gpt5ReasoningEffort,
    );
    if (chatConfig.gpt5ReasoningEffort || sendWhenUnset) {
      extendParams.reasoning_effort = effort;
    }
  }

  if (modelExtendParams.includes('textVerbosity') && chatConfig.textVerbosity) {
    extendParams.verbosity = chatConfig.textVerbosity;
  }

  if (modelExtendParams.includes('thinking') && chatConfig.thinking) {
    extendParams.thinking = { type: chatConfig.thinking };
  }

  if (modelExtendParams.includes('thinkingBudget') && chatConfig.thinkingBudget !== undefined) {
    extendParams.thinkingBudget = chatConfig.thinkingBudget;
  }

  if (modelExtendParams.includes('urlContext') && chatConfig.urlContext) {
    extendParams.urlContext = chatConfig.urlContext;
  }

  if (modelExtendParams.includes('minimaxReasoningSplit')) {
    extendParams.reasoning_split = chatConfig.minimaxReasoningSplit !== false;
  }

  if (modelExtendParams.includes('stepfunReasoningEffort')) {
    const { effort, sendWhenUnset } = resolveStepfunReasoningEffort(
      model,
      chatConfig.stepfunReasoningEffort,
    );
    if (chatConfig.stepfunReasoningEffort || sendWhenUnset) {
      extendParams.reasoning_effort = effort;
    }
  }

  if (modelExtendParams.includes('xaiReasoningEffort')) {
    const { effort, sendWhenUnset } = resolveXaiReasoningEffort(
      model,
      chatConfig.xaiReasoningEffort,
    );
    if (chatConfig.xaiReasoningEffort || sendWhenUnset) {
      extendParams.reasoning_effort = effort;
    }
  }

  if (modelExtendParams.includes('zhipuReasoningEffort') && chatConfig.zhipuReasoningEffort) {
    const zhipuThinkingOn = modelExtendParams.includes('enableReasoning')
      ? Boolean(chatConfig.enableReasoning)
      : true;
    if (zhipuThinkingOn) {
      extendParams.reasoning_effort = mapZhipuReasoningEffortForApi(
        model,
        chatConfig.zhipuReasoningEffort,
      );
    }
  }

  return extendParams;
};
