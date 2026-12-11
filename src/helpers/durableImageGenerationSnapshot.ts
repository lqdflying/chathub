import type { ConversationImageGenerationSnapshot } from '@lobechat/types';

import { aiProviderSelectors, getAiInfraStoreState } from '@/store/aiInfra';
import { getImageStoreState } from '@/store/image';
import {
  getModelAndDefaults,
  isImageModelConfigUsable,
} from '@/store/image/slices/generationConfig/modelConfig';
import { imageGenerationConfigSelectors } from '@/store/image/slices/generationConfig/selectors';
import { DalleManifest } from '@/tools/dalle';

const chatImageParameters = (parameters: Record<string, unknown>) => {
  const sanitized = { ...parameters };
  delete sanitized.imageUrl;
  delete sanitized.imageUrls;
  delete sanitized.prompt;
  return sanitized;
};

export const getDurableImageGenerationSnapshot = (
  plugins?: string[] | null,
): ConversationImageGenerationSnapshot | undefined => {
  if (!plugins?.includes(DalleManifest.identifier)) return undefined;
  const state = getImageStoreState();
  if (!state.isInit) return undefined;
  const provider = imageGenerationConfigSelectors.provider(state);
  const model = imageGenerationConfigSelectors.model(state);
  if (isImageModelConfigUsable(model, provider)) {
    return {
      model,
      parameters: chatImageParameters(imageGenerationConfigSelectors.parameters(state)),
      provider,
    };
  }

  for (const providerItem of aiProviderSelectors.enabledImageModelList(getAiInfraStoreState())) {
    for (const modelItem of providerItem.children) {
      if (isImageModelConfigUsable(modelItem.id, providerItem.id)) {
        return {
          model: modelItem.id,
          parameters: chatImageParameters(
            getModelAndDefaults(modelItem.id, providerItem.id).defaultValues,
          ),
          provider: providerItem.id,
        };
      }
    }
  }
};
