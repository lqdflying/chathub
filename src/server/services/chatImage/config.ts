import type { LobeChatDatabase } from '@lobechat/database';
import type { AiProviderRuntimeState } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import type { EnabledAiModel, RuntimeImageGenParams } from 'model-bank';
import {
  ModelProvider,
  extractDefaultValues,
  normalizeOpenAIImageSelection,
  validateImageSize,
} from 'model-bank';

import { UserModel } from '@/database/models/user';
import { AiInfraRepos } from '@/database/repositories/aiInfra';
import { getLLMConfig } from '@/envs/llm';
import { getServerGlobalConfig } from '@/server/globalConfig';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import type { ProviderConfig } from '@/types/user/settings';

export interface ChatImageDispatchSnapshot {
  model: string;
  parameters: Record<string, unknown>;
  provider: string;
}

export type ChatImageGenerationConfig = {
  model: string;
  params: Omit<RuntimeImageGenParams, 'imageUrl' | 'imageUrls' | 'prompt'>;
  provider: string;
};

const stripChatInputs = (params: Record<string, unknown>): ChatImageGenerationConfig['params'] => {
  const sanitized = { ...params };
  delete sanitized.imageUrl;
  delete sanitized.imageUrls;
  delete sanitized.prompt;
  return sanitized as ChatImageGenerationConfig['params'];
};

const assertImageModelAvailable = (
  runtimeState: AiProviderRuntimeState,
  provider: string,
  model: string,
) => {
  const enabledProvider = runtimeState.enabledImageAiProviders.some(({ id }) => id === provider);
  const enabledModel = runtimeState.enabledAiModels.some(
    (item) => item.providerId === provider && item.id === model && item.type === 'image',
  );

  if (!enabledProvider || !enabledModel) {
    throw new Error(`Image model "${model}" from provider "${provider}" is unavailable.`);
  }
};

export const assertOpenAIImageConfig = (provider: string, model: string) => {
  const selection = normalizeOpenAIImageSelection(provider, model);
  if (selection.provider !== ModelProvider.OpenAIImage) return selection;

  if (selection.model !== 'gpt-image-2') {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: `Invalid OpenAI Image model: "${selection.model}".`,
    });
  }
  if (!getLLMConfig().OPENAIIMAGE_API_KEY?.trim()) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'OpenAI Image is not configured. Set OPENAIIMAGE_API_KEY to use it.',
    });
  }

  return selection;
};

export const resolveChatImageGenerationConfig = async ({
  db,
  snapshot,
  userId,
}: {
  db: LobeChatDatabase;
  snapshot?: ChatImageDispatchSnapshot;
  userId: string;
}): Promise<ChatImageGenerationConfig> => {
  if (snapshot) {
    const selection = assertOpenAIImageConfig(snapshot.provider, snapshot.model);
    const { aiProvider } = await getServerGlobalConfig();
    const aiInfraRepos = new AiInfraRepos(db, userId, aiProvider as Record<string, ProviderConfig>);
    const runtimeState = await aiInfraRepos.getAiProviderRuntimeState(
      KeyVaultsGateKeeper.getUserKeyVaults,
    );

    assertImageModelAvailable(runtimeState, selection.provider, selection.model);
    return {
      model: selection.model,
      params: stripChatInputs(snapshot.parameters),
      provider: selection.provider,
    };
  }

  const userState = await new UserModel(db, userId).getUserState(
    KeyVaultsGateKeeper.getUserKeyVaults,
  );
  const imageConfig = userState.preference.imageConfig;
  if (!imageConfig?.model || !imageConfig.provider) {
    throw new Error('No image generation model is configured for this user.');
  }

  const { model, provider } = assertOpenAIImageConfig(imageConfig.provider, imageConfig.model);
  const { aiProvider } = await getServerGlobalConfig();
  const aiInfraRepos = new AiInfraRepos(db, userId, aiProvider as Record<string, ProviderConfig>);
  const runtimeState = await aiInfraRepos.getAiProviderRuntimeState(
    KeyVaultsGateKeeper.getUserKeyVaults,
  );
  assertImageModelAvailable(runtimeState, provider, model);
  const modelCard = runtimeState.enabledAiModels.find(
    (item) => item.providerId === provider && item.id === model && item.type === 'image',
  ) as EnabledAiModel | undefined;
  if (!modelCard?.parameters) {
    throw new Error(`Image model "${model}" from provider "${provider}" has no parameter schema.`);
  }

  const parameters: Record<string, unknown> = extractDefaultValues(modelCard.parameters);
  if (validateImageSize(modelCard.parameters.size, imageConfig.size).valid) {
    parameters.size = imageConfig.size;
  }

  return { model, params: stripChatInputs(parameters), provider };
};
