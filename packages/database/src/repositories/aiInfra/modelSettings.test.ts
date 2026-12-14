import { ModelProvider } from 'model-bank';
import { describe, expect, it } from 'vitest';

import { injectModelSettings } from './index';

describe('injectModelSettings', () => {
  it.each([
    'gpt-6.3-astra',
    'gpt-6.3-astra-2026-12-11',
    'gpt-6.2-astra',
    'gpt-6.2-astra-2026-11-17',
    'gpt-6-astra',
    'gpt-6.1-sol',
    'gpt-5.6-terra',
    'gpt-5.6-luna',
    'gpt-5.6-sol',
    'gpt-5.5',
  ])('injects GPT-5.x gear settings for fetched %s', (modelId) => {
    const model = injectModelSettings(ModelProvider.OpenAI, {
      abilities: { functionCall: true, reasoning: true, vision: true },
      id: modelId,
      type: 'chat',
    });

    expect(model.settings).toEqual({
      extendParams: ['gpt5ReasoningEffort', 'textVerbosity'],
    });
  });

  it.each(['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.1-sol'])(
    'uses the built-in OpenAI-compatible context window over a stored value for %s',
    (modelId) => {
      const model = injectModelSettings(ModelProvider.OpenAICompatible, {
        contextWindowTokens: 258_000,
        id: modelId,
        type: 'chat',
      });

      expect(model.contextWindowTokens).toBe(modelId === 'gpt-6.3-astra' ? 872_000 : 1_050_000);
    },
  );

  it('keeps the stored context window of an OpenAI-compatible chat id without a built-in card', () => {
    expect(
      injectModelSettings(ModelProvider.OpenAICompatible, {
        contextWindowTokens: 258_000,
        id: 'gpt-5.5',
        type: 'chat',
      }).contextWindowTokens,
    ).toBe(258_000);
  });

  it('does not change native OpenAI or OpenAI-compatible image context metadata', () => {
    expect(
      injectModelSettings(ModelProvider.OpenAI, {
        contextWindowTokens: 1_050_000,
        id: 'gpt-5.5',
        type: 'chat',
      }).contextWindowTokens,
    ).toBe(1_050_000);
    expect(
      injectModelSettings(ModelProvider.OpenAICompatible, {
        id: 'gpt-image-2',
        type: 'image',
      }).contextWindowTokens,
    ).toBeUndefined();
  });

  it.each(['deepseek-v4-pro', 'deepseek-flash'])(
    'injects DeepSeek reasoning controls for fetched %s',
    (modelId) => {
      const model = injectModelSettings('deepseek', {
        abilities: { functionCall: true, reasoning: true },
        id: modelId,
        type: 'chat',
      });

      expect(model.settings).toEqual({
        extendParams: ['enableReasoning', 'reasoningEffort'],
      });
    },
  );

  it('injects DeepSeek Flash gear even when fetched abilities omit reasoning', () => {
    const model = injectModelSettings('deepseek', {
      id: 'deepseek-flash',
      type: 'chat',
    });

    expect(model.settings).toEqual({
      extendParams: ['enableReasoning', 'reasoningEffort'],
    });
  });

  it.each(['MiniMax-M3', 'MiniMax-M2.7'])(
    'injects MiniMax reasoning_split controls for fetched %s',
    (modelId) => {
      const model = injectModelSettings('minimax', {
        abilities: { functionCall: true, reasoning: true, video: true, vision: true },
        id: modelId,
        type: 'chat',
      });

      expect(model.settings).toEqual({
        extendParams: ['minimaxReasoningSplit'],
      });
    },
  );

  it('does not infer MiniMax reasoning_split for fetched M4', () => {
    const model = injectModelSettings('minimax', {
      abilities: { functionCall: true, reasoning: true, video: true, vision: true },
      id: 'MiniMax-M4',
      type: 'chat',
    });

    expect(model.settings).toBeUndefined();
  });

  it('injects Xiaomi MiMo enableReasoning for fetched V2.5 and V2.6 models', () => {
    expect(
      injectModelSettings('mimo', {
        abilities: { functionCall: true, reasoning: true },
        id: 'mimo-v2.5-pro',
        type: 'chat',
      }).settings,
    ).toEqual({
      extendParams: ['enableReasoning'],
    });
    expect(
      injectModelSettings('mimo', {
        abilities: { functionCall: true, reasoning: true, video: true, vision: true },
        id: 'mimo-v2.5',
        type: 'chat',
      }).settings,
    ).toEqual({
      extendParams: ['enableReasoning'],
    });
    expect(
      injectModelSettings('mimo', {
        abilities: { functionCall: true, reasoning: true, video: true, vision: true },
        id: 'mimo-v2.6-pro',
        type: 'chat',
      }).settings,
    ).toEqual({
      extendParams: ['enableReasoning'],
    });
  });

  it('injects only documented Moonshot K2.5 and K2.6 toggles', () => {
    expect(injectModelSettings('moonshot', { id: 'kimi-k2.5', type: 'chat' }).settings).toEqual({
      extendParams: ['enableReasoning'],
    });
    expect(injectModelSettings('moonshot', { id: 'kimi-k2.6', type: 'chat' }).settings).toEqual({
      extendParams: ['enableReasoning', 'moonshotPreservedReasoning'],
    });
  });

  it.each(['kimi-k2.7-code', 'kimi-k2.7-code-highspeed', 'kimi-k3'])(
    'does not expose a Moonshot forced-thinking toggle for %s',
    (modelId) => {
      const model = injectModelSettings('moonshot', {
        abilities: { functionCall: true, reasoning: true, video: true, vision: true },
        id: modelId,
        type: 'chat',
      });

      expect(model.settings?.extendParams).toBeUndefined();
    },
  );

  it.each(['glm-5.3', 'glm-5.3-flash'])(
    'injects GLM-5.3 forced-thinking controls without enableReasoning for %s',
    (modelId) => {
      const model = injectModelSettings('zhipu', {
        abilities: { functionCall: true, reasoning: true },
        id: modelId,
        type: 'chat',
      });

      expect(model.settings).toEqual({
        extendParams: ['zhipuReasoningEffort', 'zhipuPreservedThinking'],
      });
    },
  );

  it.each(['glm-4.7', 'glm-4.7-20251101'])(
    'injects only Preserved Thinking for fetched %s',
    (modelId) => {
      const model = injectModelSettings('zhipu', {
        abilities: { functionCall: true, reasoning: true },
        id: modelId,
        type: 'chat',
      });

      expect(model.settings).toEqual({
        extendParams: ['zhipuPreservedThinking'],
      });
    },
  );

  it.each(['grok-4.7', 'grok-4.7-build-fast'])(
    'infers xAI reasoning effort for fetched %s',
    (modelId) => {
      expect(
        injectModelSettings('xai', {
          abilities: { functionCall: true, reasoning: true },
          id: modelId,
          type: 'chat',
        }),
      ).toMatchObject({
        settings: { extendParams: ['xaiReasoningEffort'], searchImpl: 'params' },
      });
    },
  );

  it('infers StepFun reasoning effort for fetched step-5 only', () => {
    expect(
      injectModelSettings('stepfun', {
        abilities: { functionCall: true, reasoning: true, video: true, vision: true },
        id: 'step-5',
        type: 'chat',
      }).settings,
    ).toEqual({ extendParams: ['stepfunReasoningEffort'] });
    expect(
      injectModelSettings('stepfun', {
        abilities: { functionCall: true, reasoning: true, video: true, vision: true },
        id: 'step-5-preview',
        type: 'chat',
      }).settings?.extendParams,
    ).toBeUndefined();
  });

  it('keeps xAI native search on fetched Grok cards and honors an explicit search disable', () => {
    expect(
      injectModelSettings('xai', {
        abilities: { functionCall: true, reasoning: true },
        id: 'grok-4.6',
        type: 'chat',
      }),
    ).toMatchObject({
      abilities: { search: true },
      settings: { extendParams: ['xaiReasoningEffort'], searchImpl: 'params' },
    });
    expect(
      injectModelSettings('xai', {
        abilities: { functionCall: true, reasoning: false },
        id: 'grok-4.20-0309-non-reasoning',
        type: 'chat',
      }).settings,
    ).toMatchObject({ searchImpl: 'params' });
    expect(
      injectModelSettings('xai', {
        abilities: { functionCall: true, reasoning: true, search: false },
        id: 'grok-4.6',
        type: 'chat',
      }),
    ).toMatchObject({
      abilities: { search: false },
    });
    expect(
      injectModelSettings('xai', {
        abilities: { functionCall: true, reasoning: true, search: false },
        id: 'grok-4.6',
        type: 'chat',
      }).settings,
    ).not.toHaveProperty('searchImpl');
  });

  it('still injects enableReasoning plus effort for fetched glm-5.2', () => {
    const model = injectModelSettings('zhipu', {
      abilities: { functionCall: true, reasoning: true },
      id: 'glm-5.2',
      type: 'chat',
    });

    expect(model.settings).toEqual({
      extendParams: ['enableReasoning', 'zhipuReasoningEffort', 'zhipuPreservedThinking'],
    });
  });
});
