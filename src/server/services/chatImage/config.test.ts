// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import { gptImage2CompatibleParamsSchema } from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveChatImageGenerationConfig } from './config';

const mocks = vi.hoisted(() => ({
  getAiProviderRuntimeState: vi.fn(),
  getUserState: vi.fn(),
}));

vi.mock('@/server/globalConfig', () => ({
  getServerGlobalConfig: vi.fn(async () => ({ aiProvider: {} })),
}));

vi.mock('@/database/repositories/aiInfra', () => ({
  AiInfraRepos: class {
    getAiProviderRuntimeState = mocks.getAiProviderRuntimeState;
  },
}));

vi.mock('@/database/models/user', () => ({
  UserModel: class {
    getUserState = mocks.getUserState;
  },
}));

vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { getUserKeyVaults: vi.fn() },
}));

const db = {} as LobeChatDatabase;
const modelCard = {
  abilities: {},
  enabled: true,
  id: 'gpt-image-2',
  parameters: gptImage2CompatibleParamsSchema,
  providerId: 'openai',
  type: 'image',
};

const runtimeState = {
  enabledAiModels: [modelCard],
  enabledImageAiProviders: [{ id: 'openai' }],
};

describe('resolveChatImageGenerationConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAiProviderRuntimeState.mockResolvedValue(runtimeState);
    mocks.getUserState.mockResolvedValue({
      preference: {
        imageConfig: { model: 'gpt-image-2', provider: 'openai', size: '1024x1024' },
      },
    });
  });

  it('prefers an immutable snapshot and strips prompt and reference image inputs', async () => {
    const result = await resolveChatImageGenerationConfig({
      db,
      snapshot: {
        model: 'gpt-image-2',
        parameters: {
          cfg: 7,
          imageUrl: 'https://example.com/reference.png',
          imageUrls: ['https://example.com/reference.png'],
          prompt: 'private prompt',
          seed: 42,
        },
        provider: 'openai',
      },
      userId: 'user-1',
    });

    expect(result).toEqual({
      model: 'gpt-image-2',
      params: { cfg: 7, seed: 42 },
      provider: 'openai',
    });
    expect(mocks.getUserState).not.toHaveBeenCalled();
  });

  it('fails clearly when the saved snapshot model is unavailable instead of switching', async () => {
    mocks.getAiProviderRuntimeState.mockResolvedValue({
      ...runtimeState,
      enabledAiModels: [],
    });

    await expect(
      resolveChatImageGenerationConfig({
        db,
        snapshot: {
          model: 'removed-model',
          parameters: { seed: 1 },
          provider: 'openai',
        },
        userId: 'user-1',
      }),
    ).rejects.toThrow('Image model "removed-model" from provider "openai" is unavailable.');
    expect(mocks.getUserState).not.toHaveBeenCalled();
  });

  it('reconstructs defaults and the remembered size from user preferences', async () => {
    const result = await resolveChatImageGenerationConfig({ db, userId: 'user-1' });

    expect(result).toEqual({
      model: 'gpt-image-2',
      params: { size: '1024x1024' },
      provider: 'openai',
    });
  });

  it('ignores an unsupported remembered size and keeps model defaults', async () => {
    mocks.getUserState.mockResolvedValue({
      preference: {
        imageConfig: { model: 'gpt-image-2', provider: 'openai', size: '99999x99999' },
      },
    });

    const result = await resolveChatImageGenerationConfig({ db, userId: 'user-1' });

    expect(result.params).toEqual({ size: 'auto' });
  });

  it('fails when the remembered provider is no longer enabled', async () => {
    mocks.getAiProviderRuntimeState.mockResolvedValue({
      ...runtimeState,
      enabledImageAiProviders: [],
    });

    await expect(resolveChatImageGenerationConfig({ db, userId: 'user-1' })).rejects.toThrow(
      'Image model "gpt-image-2" from provider "openai" is unavailable.',
    );
  });

  it('fails when no image model is configured', async () => {
    mocks.getUserState.mockResolvedValue({ preference: { imageConfig: {} } });

    await expect(resolveChatImageGenerationConfig({ db, userId: 'user-1' })).rejects.toThrow(
      'No image generation model is configured for this user.',
    );
  });

  it('fails when the enabled model has no parameter schema', async () => {
    mocks.getAiProviderRuntimeState.mockResolvedValue({
      ...runtimeState,
      enabledAiModels: [{ ...modelCard, parameters: undefined }],
    });

    await expect(resolveChatImageGenerationConfig({ db, userId: 'user-1' })).rejects.toThrow(
      'has no parameter schema',
    );
  });
});
