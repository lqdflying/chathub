import { REASONING_BUDGET_TOKEN_ADAPTIVE } from '@lobechat/model-runtime';
import { ModelProvider } from 'model-bank';
import { describe, expect, it } from 'vitest';

import { buildModelExtendParams, resolveModelSearchConfig } from './requestShaping';

describe('resolveModelSearchConfig', () => {
  it.each([
    {
      expected: {
        enabledSearch: false,
        isModelHasBuiltinSearch: false,
        isProviderHasBuiltinSearch: false,
        useApplicationBuiltinSearchTool: false,
        useModelSearch: false,
      },
      input: {
        provider: ModelProvider.OpenAI,
        searchMode: 'off' as const,
      },
      name: 'search off',
    },
    {
      expected: {
        enabledSearch: true,
        isModelHasBuiltinSearch: true,
        isProviderHasBuiltinSearch: false,
        useApplicationBuiltinSearchTool: true,
        useModelSearch: false,
      },
      input: {
        modelSearchImpl: 'params' as const,
        provider: ModelProvider.Zhipu,
        searchMode: 'on' as const,
        useModelBuiltinSearch: false,
      },
      name: 'application search selected',
    },
    {
      expected: {
        enabledSearch: true,
        isModelHasBuiltinSearch: true,
        isProviderHasBuiltinSearch: false,
        useApplicationBuiltinSearchTool: false,
        useModelSearch: true,
      },
      input: {
        modelSearchImpl: 'params' as const,
        provider: ModelProvider.DeepSeek,
        searchMode: 'auto' as const,
      },
      name: 'DeepSeek built-in search on by default',
    },
    {
      expected: {
        enabledSearch: true,
        isModelHasBuiltinSearch: true,
        isProviderHasBuiltinSearch: false,
        useApplicationBuiltinSearchTool: true,
        useModelSearch: false,
      },
      input: {
        modelSearchImpl: 'params' as const,
        provider: ModelProvider.DeepSeek,
        searchMode: 'auto' as const,
        useModelBuiltinSearch: false,
      },
      name: 'DeepSeek built-in search turned off',
    },
    {
      expected: {
        enabledSearch: true,
        isModelHasBuiltinSearch: true,
        isProviderHasBuiltinSearch: false,
        useApplicationBuiltinSearchTool: false,
        useModelSearch: true,
      },
      input: {
        modelSearchImpl: 'params' as const,
        provider: ModelProvider.Anthropic,
        searchMode: 'auto' as const,
      },
      name: 'Claude built-in search on by default',
    },
    {
      expected: {
        enabledSearch: true,
        isModelHasBuiltinSearch: true,
        isProviderHasBuiltinSearch: false,
        useApplicationBuiltinSearchTool: true,
        useModelSearch: false,
      },
      input: {
        modelSearchImpl: 'params' as const,
        provider: ModelProvider.Zhipu,
        searchMode: 'auto' as const,
      },
      name: 'other providers keep built-in search off by default',
    },
    {
      expected: {
        enabledSearch: true,
        isModelHasBuiltinSearch: true,
        isProviderHasBuiltinSearch: false,
        useApplicationBuiltinSearchTool: false,
        useModelSearch: true,
      },
      input: {
        modelSearchImpl: 'params' as const,
        provider: ModelProvider.Zhipu,
        searchMode: 'on' as const,
        useModelBuiltinSearch: true,
      },
      name: 'model-native search selected',
    },
    {
      expected: {
        enabledSearch: true,
        isModelHasBuiltinSearch: true,
        isProviderHasBuiltinSearch: false,
        useApplicationBuiltinSearchTool: false,
        useModelSearch: true,
      },
      input: {
        modelSearchImpl: 'internal' as const,
        provider: ModelProvider.Perplexity,
        searchMode: 'auto' as const,
      },
      name: 'internal search selected automatically',
    },
    {
      expected: {
        enabledSearch: true,
        isModelHasBuiltinSearch: true,
        isProviderHasBuiltinSearch: false,
        useApplicationBuiltinSearchTool: true,
        useModelSearch: false,
      },
      input: {
        modelSearchImpl: 'params' as const,
        provider: ModelProvider.Moonshot,
        searchMode: 'on' as const,
        useModelBuiltinSearch: true,
      },
      name: 'provider-level native search guard',
    },
    {
      expected: {
        enabledSearch: true,
        isModelHasBuiltinSearch: true,
        isProviderHasBuiltinSearch: false,
        useApplicationBuiltinSearchTool: true,
        useModelSearch: false,
      },
      input: {
        modelSearchImpl: 'params' as const,
        provider: ModelProvider.Mimo,
        providerBaseURL: 'https://token-plan-cn.xiaomimimo.com/v1',
        searchMode: 'on' as const,
        useModelBuiltinSearch: true,
      },
      name: 'MiMo Token Plan keeps ChatHub search when native toggle is on',
    },
    {
      expected: {
        enabledSearch: true,
        isModelHasBuiltinSearch: true,
        isProviderHasBuiltinSearch: false,
        useApplicationBuiltinSearchTool: false,
        useModelSearch: true,
      },
      input: {
        modelSearchImpl: 'params' as const,
        provider: ModelProvider.Mimo,
        providerBaseURL: 'https://api.xiaomimimo.com/v1',
        searchMode: 'on' as const,
        useModelBuiltinSearch: true,
      },
      name: 'MiMo pay-as-you-go still uses native search when toggle is on',
    },
    {
      expected: {
        enabledSearch: true,
        isModelHasBuiltinSearch: true,
        isProviderHasBuiltinSearch: false,
        useApplicationBuiltinSearchTool: true,
        useModelSearch: false,
      },
      input: {
        mimoTokenPlanEnv: true,
        modelSearchImpl: 'params' as const,
        provider: ModelProvider.Mimo,
        searchMode: 'on' as const,
        useModelBuiltinSearch: true,
      },
      name: 'MiMo env-only Token Plan keeps ChatHub search',
    },
  ])('resolves $name', ({ expected, input }) => {
    expect(resolveModelSearchConfig(input)).toEqual(expected);
  });
});

describe('buildModelExtendParams', () => {
  it('maps the shared sampling, verbosity, URL, and cache options', () => {
    expect(
      buildModelExtendParams({
        chatConfig: {
          disableContextCaching: true,
          minimaxReasoningSplit: false,
          textVerbosity: 'high',
          thinking: 'enabled',
          thinkingBudget: 0,
          urlContext: true,
        },
        model: 'test-model',
        modelExtendParams: [
          'disableContextCaching',
          'textVerbosity',
          'thinking',
          'thinkingBudget',
          'urlContext',
          'minimaxReasoningSplit',
        ],
        provider: ModelProvider.Minimax,
      }),
    ).toEqual({
      enabledContextCaching: false,
      reasoning_split: false,
      thinking: { type: 'enabled' },
      thinkingBudget: 0,
      urlContext: true,
      verbosity: 'high',
    });
  });

  it('maps Anthropic adaptive thinking identically for browser and worker requests', () => {
    expect(
      buildModelExtendParams({
        chatConfig: {
          enableReasoning: true,
          reasoningBudgetToken: REASONING_BUDGET_TOKEN_ADAPTIVE,
          reasoningEffort: 'medium',
        },
        model: 'claude-sonnet-4-6',
        modelExtendParams: ['enableReasoning'],
        provider: ModelProvider.Anthropic,
      }),
    ).toEqual({
      thinking: { effort: 'medium', type: 'adaptive' },
    });
  });

  it.each(['claude-opus-5', 'claude-sonnet-5', 'claude-opus-4-8'])(
    'maps a leftover fixed budget on %s to adaptive thinking',
    (model) => {
      expect(
        buildModelExtendParams({
          chatConfig: {
            enableReasoning: true,
            reasoningBudgetToken: 1024,
            reasoningEffort: 'high',
          },
          model,
          modelExtendParams: ['enableReasoning', 'reasoningBudgetToken', 'reasoningEffort'],
          provider: ModelProvider.Anthropic,
        }),
      ).toEqual({
        reasoning_effort: 'high',
        thinking: { effort: 'high', type: 'adaptive' },
      });
    },
  );

  it.each(['claude-opus-5', 'claude-sonnet-5'])(
    'forwards thinking disabled when %s reasoning is off',
    (model) => {
      expect(
        buildModelExtendParams({
          chatConfig: { enableReasoning: false },
          model,
          modelExtendParams: ['enableReasoning'],
          provider: ModelProvider.Anthropic,
        }),
      ).toEqual({
        thinking: { budget_tokens: 0, type: 'disabled' },
      });
    },
  );

  it('always sends adaptive thinking for Fable 5.1 and never disabled', () => {
    expect(
      buildModelExtendParams({
        chatConfig: { enableReasoning: false, reasoningEffort: 'medium' },
        model: 'claude-fable-5-1',
        modelExtendParams: ['disableContextCaching', 'reasoningEffort'],
        provider: ModelProvider.Anthropic,
      }),
    ).toEqual({
      reasoning_effort: 'medium',
      thinking: { effort: 'medium', type: 'adaptive' },
    });
  });

  it.each([
    ['claude-opus-5-5', 'medium'],
    ['claude-sonnet-5-5', 'high'],
  ])('sends %s adaptive thinking at its API default effort when unset', (model, effort) => {
    expect(
      buildModelExtendParams({
        chatConfig: { enableReasoning: false },
        model,
        modelExtendParams: ['disableContextCaching', 'reasoningEffort'],
        provider: ModelProvider.Anthropic,
      }),
    ).toEqual({
      thinking: { effort, type: 'adaptive' },
    });
  });

  it.each([ModelProvider.Anthropic, ModelProvider.AnthropicCompatible])(
    'keeps a saved Opus 5.5 effort on %s',
    (provider) => {
      expect(
        buildModelExtendParams({
          chatConfig: { reasoningEffort: 'high' },
          model: 'claude-opus-5-5',
          modelExtendParams: ['disableContextCaching', 'reasoningEffort'],
          provider,
        }),
      ).toEqual({
        reasoning_effort: 'high',
        thinking: { effort: 'high', type: 'adaptive' },
      });
    },
  );

  it('sends Haiku 5.5 adaptive thinking at medium effort when reasoning is on and effort unset', () => {
    expect(
      buildModelExtendParams({
        chatConfig: { enableReasoning: true },
        model: 'claude-haiku-5-5',
        modelExtendParams: [
          'disableContextCaching',
          'enableReasoning',
          'reasoningEffort',
          'reasoningBudgetToken',
        ],
        provider: ModelProvider.Anthropic,
      }),
    ).toEqual({
      thinking: { effort: 'medium', type: 'adaptive' },
    });
  });

  it('forwards thinking disabled when Haiku 5.5 reasoning is off', () => {
    expect(
      buildModelExtendParams({
        chatConfig: { enableReasoning: false },
        model: 'claude-haiku-5-5',
        modelExtendParams: [
          'disableContextCaching',
          'enableReasoning',
          'reasoningEffort',
          'reasoningBudgetToken',
        ],
        provider: ModelProvider.Anthropic,
      }),
    ).toEqual({
      thinking: { budget_tokens: 0, type: 'disabled' },
    });
  });

  it('replaces a saved Claude adaptive budget for models without adaptive thinking', () => {
    expect(
      buildModelExtendParams({
        chatConfig: {
          enableReasoning: true,
          reasoningBudgetToken: REASONING_BUDGET_TOKEN_ADAPTIVE,
        },
        model: 'deepseek-flash',
        modelExtendParams: ['enableReasoning', 'reasoningEffort'],
        provider: ModelProvider.DeepSeek,
      }),
    ).toEqual({ thinking: { budget_tokens: 1024, type: 'enabled' } });

    expect(
      buildModelExtendParams({
        chatConfig: { reasoningBudgetToken: REASONING_BUDGET_TOKEN_ADAPTIVE },
        model: 'claude-sonnet-4-20250514',
        modelExtendParams: ['reasoningBudgetToken'],
        provider: ModelProvider.Anthropic,
      }),
    ).toEqual({ thinking: { budget_tokens: 1024, type: 'enabled' } });
  });

  it('applies provider-specific reasoning mappings', () => {
    expect(
      buildModelExtendParams({
        chatConfig: {
          enableReasoning: true,
          moonshotPreservedReasoning: true,
          reasoningBudgetToken: 4096,
        },
        model: 'kimi-k2.6',
        modelExtendParams: ['enableReasoning', 'moonshotPreservedReasoning'],
        provider: ModelProvider.Moonshot,
      }),
    ).toEqual({
      thinking: { budget_tokens: 4096, keep: 'all', type: 'enabled' },
    });

    expect(
      buildModelExtendParams({
        chatConfig: {
          enableReasoning: true,
          reasoningEffort: 'low',
        },
        model: 'deepseek-v4',
        modelExtendParams: ['enableReasoning', 'reasoningEffort'],
        provider: ModelProvider.DeepSeek,
      }),
    ).toEqual({
      reasoning_effort: 'max',
      thinking: { budget_tokens: 1024, type: 'enabled' },
    });

    expect(
      buildModelExtendParams({
        chatConfig: {
          enableReasoning: true,
          zhipuPreservedThinking: true,
          zhipuReasoningEffort: 'skip',
        },
        model: 'glm-5.2',
        modelExtendParams: ['enableReasoning', 'zhipuPreservedThinking', 'zhipuReasoningEffort'],
        provider: ModelProvider.Zhipu,
      }),
    ).toEqual({
      reasoning_effort: 'none',
      thinking: {
        budget_tokens: 1024,
        clear_thinking: false,
        type: 'enabled',
      },
    });
  });

  it('enforces the GPT-5 quality floor when no saved effort exists', () => {
    expect(
      buildModelExtendParams({
        chatConfig: {},
        model: 'gpt-5.6-sol',
        modelExtendParams: ['gpt5ReasoningEffort'],
        provider: ModelProvider.OpenAI,
      }),
    ).toEqual({ reasoning_effort: 'high' });
  });

  it('sends GPT-6 Astra default high effort when no saved value exists', () => {
    expect(
      buildModelExtendParams({
        chatConfig: {},
        model: 'gpt-6-astra',
        modelExtendParams: ['gpt5ReasoningEffort'],
        provider: ModelProvider.OpenAICompatible,
      }),
    ).toEqual({ reasoning_effort: 'high' });
  });

  it('sends GPT-6.1 Sol default xhigh effort when no saved value exists', () => {
    expect(
      buildModelExtendParams({
        chatConfig: {},
        model: 'gpt-6.1-sol',
        modelExtendParams: ['gpt5ReasoningEffort'],
        provider: ModelProvider.OpenAI,
      }),
    ).toEqual({ reasoning_effort: 'xhigh' });
  });

  it('preserves a documented GPT-6.1 Sol low effort', () => {
    expect(
      buildModelExtendParams({
        chatConfig: { gpt5ReasoningEffort: 'low' },
        model: 'gpt-6.1-sol',
        modelExtendParams: ['gpt5ReasoningEffort'],
        provider: ModelProvider.OpenAICompatible,
      }),
    ).toEqual({ reasoning_effort: 'low' });
  });

  it('preserves a documented GPT-6 Astra low effort', () => {
    expect(
      buildModelExtendParams({
        chatConfig: { gpt5ReasoningEffort: 'low' },
        model: 'gpt-6-astra',
        modelExtendParams: ['gpt5ReasoningEffort'],
        provider: ModelProvider.OpenAICompatible,
      }),
    ).toEqual({ reasoning_effort: 'low' });
  });

  it('supports preserved thinking for forced-thinking Zhipu models', () => {
    expect(
      buildModelExtendParams({
        chatConfig: { zhipuPreservedThinking: true },
        model: 'glm-4.7',
        modelExtendParams: ['zhipuPreservedThinking'],
        provider: ModelProvider.Zhipu,
      }),
    ).toEqual({
      thinking: {
        budget_tokens: 0,
        clear_thinking: false,
        type: 'enabled',
      },
    });
  });

  it('sends glm-5.3 reasoning_effort without enableReasoning', () => {
    expect(
      buildModelExtendParams({
        chatConfig: { zhipuReasoningEffort: 'low' },
        model: 'glm-5.3',
        modelExtendParams: ['zhipuReasoningEffort', 'zhipuPreservedThinking'],
        provider: ModelProvider.Zhipu,
      }),
    ).toEqual({ reasoning_effort: 'low' });
  });

  it('maps leftover glm-5.3 skip to API low, not none', () => {
    expect(
      buildModelExtendParams({
        chatConfig: { zhipuReasoningEffort: 'skip' },
        model: 'glm-5.3-flash',
        modelExtendParams: ['zhipuReasoningEffort', 'zhipuPreservedThinking'],
        provider: ModelProvider.Zhipu,
      }),
    ).toEqual({ reasoning_effort: 'low' });
  });

  it.each(['grok-4.7', 'grok-4.7-build-fast'])(
    'sends default %s high when xaiReasoningEffort is unset',
    (model) => {
      expect(
        buildModelExtendParams({
          chatConfig: {},
          model,
          modelExtendParams: ['xaiReasoningEffort'],
          provider: ModelProvider.Xai,
        }),
      ).toEqual({ reasoning_effort: 'high' });
    },
  );

  it('sends default Grok 4.6 high when xaiReasoningEffort is unset', () => {
    expect(
      buildModelExtendParams({
        chatConfig: {},
        model: 'grok-4.6',
        modelExtendParams: ['xaiReasoningEffort'],
        provider: ModelProvider.Xai,
      }),
    ).toEqual({ reasoning_effort: 'high' });
  });

  it('maps leftover Grok 4.5 xhigh to high', () => {
    expect(
      buildModelExtendParams({
        chatConfig: { xaiReasoningEffort: 'xhigh' },
        model: 'grok-4.5',
        modelExtendParams: ['xaiReasoningEffort'],
        provider: ModelProvider.Xai,
      }),
    ).toEqual({ reasoning_effort: 'high' });
  });

  it('forwards Grok 4.3 none without inventing a default', () => {
    expect(
      buildModelExtendParams({
        chatConfig: { xaiReasoningEffort: 'none' },
        model: 'grok-4.3',
        modelExtendParams: ['xaiReasoningEffort'],
        provider: ModelProvider.Xai,
      }),
    ).toEqual({ reasoning_effort: 'none' });
  });

  it('sends default step-5 medium when stepfunReasoningEffort is unset', () => {
    expect(
      buildModelExtendParams({
        chatConfig: {},
        model: 'step-5',
        modelExtendParams: ['stepfunReasoningEffort'],
        provider: ModelProvider.Stepfun,
      }),
    ).toEqual({ reasoning_effort: 'medium' });
  });

  it('sends the selected step-5 max effort', () => {
    expect(
      buildModelExtendParams({
        chatConfig: { stepfunReasoningEffort: 'max' },
        model: 'step-5',
        modelExtendParams: ['stepfunReasoningEffort'],
        provider: ModelProvider.Stepfun,
      }),
    ).toEqual({ reasoning_effort: 'max' });
  });

  it('sends no StepFun effort when the model lacks stepfunReasoningEffort', () => {
    expect(
      buildModelExtendParams({
        chatConfig: { stepfunReasoningEffort: 'max' },
        model: 'step-5',
        modelExtendParams: ['textVerbosity'],
        provider: ModelProvider.Stepfun,
      }),
    ).toEqual({});
  });
});
