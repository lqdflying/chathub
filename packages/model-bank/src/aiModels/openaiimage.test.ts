import { describe, expect, it } from 'vitest';

import {
  GPT_IMAGE_2_SIZE_PRESETS,
  LOBE_DEFAULT_MODEL_LIST,
  ModelProvider,
  gptImage1ParamsSchema,
  gptImage2CompatibleParamsSchema,
  isGptImage2SizeSelection,
  isLegacyOpenAIImageSelection,
  normalizeOpenAIImageSelection,
  openaiimage,
} from '../index';
import { openaiImageModels, gptImage2CompatibleParamsSchema as openaiSchema } from './openai';

describe('OpenAI Image model bank', () => {
  it('clones only the native GPT Image 2 card', () => {
    expect(openaiimage).toHaveLength(1);
    expect(openaiimage[0]).toEqual(openaiImageModels[0]);
    expect(openaiimage[0]).not.toBe(openaiImageModels[0]);
    expect(openaiimage[0].pricing).not.toBe(openaiImageModels[0].pricing);
    expect(LOBE_DEFAULT_MODEL_LIST.filter((model) => model.providerId === 'openaiimage')).toEqual([
      expect.objectContaining({
        id: 'gpt-image-2',
        providerId: ModelProvider.OpenAIImage,
        type: 'image',
      }),
    ]);
  });

  it('keeps the shared schema canonical in the native OpenAI module', () => {
    expect(gptImage2CompatibleParamsSchema).toBe(openaiSchema);
    expect(openaiimage[0].parameters).toBe(openaiSchema);
    expect(openaiimage[0].resolutions).toEqual([...GPT_IMAGE_2_SIZE_PRESETS]);
    expect(openaiSchema).not.toBe(gptImage1ParamsSchema);
    expect(openaiimage[0].pricing).toEqual(openaiImageModels[0].pricing);
  });

  it('recognizes only the new and legacy GPT Image 2 selections for shared size validation', () => {
    expect(isGptImage2SizeSelection('openaiimage', 'gpt-image-2')).toBe(true);
    expect(isGptImage2SizeSelection('openaicompatible', 'gpt-image-2')).toBe(true);
    expect(isGptImage2SizeSelection('openai', 'gpt-image-2')).toBe(false);
    expect(isGptImage2SizeSelection('openaiimage', 'gpt-image-1.5')).toBe(false);
    expect(isGptImage2SizeSelection('openaicompatible', 'gpt-6.2-astra')).toBe(false);
  });

  it('normalizes only the legacy compatible image tuple', () => {
    expect(isLegacyOpenAIImageSelection('openaicompatible', 'gpt-image-2')).toBe(true);
    expect(isLegacyOpenAIImageSelection('openaiimage', 'gpt-image-2')).toBe(false);
    expect(isLegacyOpenAIImageSelection('openaicompatible', 'gpt-6.2-astra')).toBe(false);
    expect(normalizeOpenAIImageSelection('openaicompatible', 'gpt-image-2')).toEqual({
      model: 'gpt-image-2',
      provider: 'openaiimage',
    });
    expect(normalizeOpenAIImageSelection('openai', 'gpt-image-1.5')).toEqual({
      model: 'gpt-image-1.5',
      provider: 'openai',
    });
  });
});
