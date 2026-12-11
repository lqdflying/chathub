import { ModelProvider } from '../const/modelProvider';
import { AIImageModelCard } from '../types/aiModel';
import {
  GPT_IMAGE_2_SIZE_PRESETS,
  gptImage2CompatibleParamsSchema,
  openaiImageModels,
} from './openai';

const sourceGptImage2 = openaiImageModels[0];

export const openaiImageProviderModels: AIImageModelCard[] = [
  {
    ...sourceGptImage2,
    parameters: gptImage2CompatibleParamsSchema,
    pricing: {
      ...sourceGptImage2.pricing,
      units: sourceGptImage2.pricing!.units.map((unit) => ({ ...unit })),
    },
    resolutions: [...GPT_IMAGE_2_SIZE_PRESETS],
  },
];

export const isLegacyOpenAIImageSelection = (provider: string, model: string) =>
  provider === ModelProvider.OpenAICompatible && model === 'gpt-image-2';

export const normalizeOpenAIImageSelection = (provider: string, model: string) =>
  isLegacyOpenAIImageSelection(provider, model)
    ? { model: 'gpt-image-2', provider: ModelProvider.OpenAIImage }
    : { model, provider };

export const isGptImage2SizeSelection = (provider: string, model: string) =>
  model === 'gpt-image-2' &&
  (provider === ModelProvider.OpenAIImage || isLegacyOpenAIImageSelection(provider, model));

export default openaiImageProviderModels;
