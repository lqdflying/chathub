// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import { gptImage2CompatibleParamsSchema } from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { assertOpenAIImageConfig, resolveChatImageGenerationConfig } from './config';

const mocks = vi.hoisted(() => ({
  getAiProviderRuntimeState: vi.fn(),
  getUserState: vi.fn(),
  llmConfig: { OPENAIIMAGE_API_KEY: 'managed-key' as string | undefined },
}));

vi.mock('@/envs/llm', () => ({
  getLLMConfig: () => mocks.llmConfig,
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
  const managedRuntimeState = {
    enabledAiModels: [{ ...modelCard, providerId: 'openaiimage' }],
    enabledImageAiProviders: [{ id: 'openaiimage' }],
  };

  it.each([
    ['openaicompatible', 'gpt-image-2'],
    ['openaiimage', 'gpt-image-2'],
  ])('normalizes immutable snapshot %s/%s before availability checks', async (provider, model) => {
    mocks.getAiProviderRuntimeState.mockResolvedValue(managedRuntimeState);

    const result = await resolveChatImageGenerationConfig({
      db,
      snapshot: { model, parameters: { cfg: 7, prompt: 'private' }, provider },
      userId: 'user-1',
    });

    expect(result).toEqual({
      model: 'gpt-image-2',
      params: { cfg: 7 },
      provider: 'openaiimage',
    });
  });

  it('normalizes saved preferences and preserves count-independent parameters and size', async () => {
    mocks.getAiProviderRuntimeState.mockResolvedValue(managedRuntimeState);
    mocks.getUserState.mockResolvedValue({
      preference: {
        imageConfig: {
          imageNum: 8,
          model: 'gpt-image-2',
          provider: 'openaicompatible',
          size: '2048x2048',
        },
      },
    });

    await expect(resolveChatImageGenerationConfig({ db, userId: 'user-1' })).resolves.toEqual({
      model: 'gpt-image-2',
      params: { size: '2048x2048' },
      provider: 'openaiimage',
    });
  });

  it('fails an unavailable managed provider instead of selecting a fallback', async () => {
    mocks.getUserState.mockResolvedValue({
      preference: {
        imageConfig: { model: 'gpt-image-2', provider: 'openaicompatible', size: 'auto' },
      },
    });

    await expect(resolveChatImageGenerationConfig({ db, userId: 'user-1' })).rejects.toThrow(
      'Image model "gpt-image-2" from provider "openaiimage" is unavailable.',
    );
  });

  it.each(['snapshot', 'saved'])(
    'requires the managed key for a legacy %s without old-key fallback',
    async (source) => {
      mocks.llmConfig.OPENAIIMAGE_API_KEY = undefined;
      mocks.getAiProviderRuntimeState.mockResolvedValue(managedRuntimeState);
      mocks.getUserState.mockResolvedValue({
        preference: {
          imageConfig: { model: 'gpt-image-2', provider: 'openaicompatible', size: 'auto' },
        },
      });

      await expect(
        resolveChatImageGenerationConfig({
          db,
          ...(source === 'snapshot'
            ? { snapshot: { model: 'gpt-image-2', parameters: {}, provider: 'openaicompatible' } }
            : {}),
          userId: 'user-1',
        }),
      ).rejects.toThrow('Set OPENAIIMAGE_API_KEY');
    },
  );

  it('returns normalized managed selection only with its own key', () => {
    expect(assertOpenAIImageConfig('openaicompatible', 'gpt-image-2')).toEqual({
      model: 'gpt-image-2',
      provider: 'openaiimage',
    });
    mocks.llmConfig.OPENAIIMAGE_API_KEY = undefined;
    expect(() => assertOpenAIImageConfig('openaicompatible', 'gpt-image-2')).toThrow(
      'Set OPENAIIMAGE_API_KEY',
    );
    expect(assertOpenAIImageConfig('openai', 'gpt-image-2')).toEqual({
      model: 'gpt-image-2',
      provider: 'openai',
    });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.llmConfig.OPENAIIMAGE_API_KEY = 'managed-key';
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
