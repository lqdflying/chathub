import { ModelProvider } from 'model-bank';
import { describe, expect, it } from 'vitest';

import { DEFAULT_MODEL_PROVIDER_LIST, OpenAIImageProviderCard } from './index';

const provider = OpenAIImageProviderCard;

describe('OpenAIImage provider card', () => {
  it('registers an image-only provider after OpenAI Compatible', () => {
    const ids = DEFAULT_MODEL_PROVIDER_LIST.map((item) => item.id);
    expect(ids.slice(ids.indexOf('openaicompatible'), ids.indexOf('openaicompatible') + 2)).toEqual(
      [ModelProvider.OpenAICompatible, ModelProvider.OpenAIImage],
    );
    expect(DEFAULT_MODEL_PROVIDER_LIST.find((item) => item.id === 'openaiimage')).toBe(provider);
    expect(provider.chatModels).toEqual([]);
    expect(provider.checkModel).toBeUndefined();
    expect(provider.enabled).not.toBe(true);
  });

  it('hides credential and model editing controls', () => {
    expect(provider).toMatchObject({
      disableBrowserRequest: true,
      modelList: { showModelFetcher: false },
      settings: {
        disableBrowserRequest: true,
        modelEditable: false,
        proxyUrl: false,
        sdkType: 'openai',
        showAddNewModel: false,
        showApiKey: false,
        showChecker: false,
        showModelFetcher: false,
      },
    });
  });
});
