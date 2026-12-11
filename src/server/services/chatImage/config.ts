import type { LobeChatDatabase } from '@lobechat/database';
import type { AiProviderRuntimeState } from '@lobechat/types';
import type { EnabledAiModel, RuntimeImageGenParams } from 'model-bank';
import { extractDefaultValues, validateImageSize } from 'model-bank';

import { UserModel } from '@/database/models/user';
import { AiInfraRepos } from '@/database/repositories/aiInfra';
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

export const resolveChatImageGenerationConfig = async ({
  db,
  snapshot,
  userId,
}: {
  db: LobeChatDatabase;
  snapshot?: ChatImageDispatchSnapshot;
  userId: string;
}): Promise<ChatImageGenerationConfig> => {
  const { aiProvider } = await getServerGlobalConfig();
  const aiInfraRepos = new AiInfraRepos(db, userId, aiProvider as Record<string, ProviderConfig>);
  const runtimeState = await aiInfraRepos.getAiProviderRuntimeState(
    KeyVaultsGateKeeper.getUserKeyVaults,
  );

  if (snapshot) {
    assertImageModelAvailable(runtimeState, snapshot.provider, snapshot.model);
    return {
      model: snapshot.model,
      params: stripChatInputs(snapshot.parameters),
      provider: snapshot.provider,
    };
  }

  const userState = await new UserModel(db, userId).getUserState(
    KeyVaultsGateKeeper.getUserKeyVaults,
  );
  const imageConfig = userState.preference.imageConfig;
  if (!imageConfig?.model || !imageConfig.provider) {
    throw new Error('No image generation model is configured for this user.');
  }

  const { model, provider } = imageConfig;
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
