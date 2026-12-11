import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildDurableConversationConfig,
  isClientDurableConversationGenerationEnabled,
} from '../durableConversationGeneration';
import { getDurableImageGenerationSnapshot } from '../durableImageGenerationSnapshot';

const imageMocks = vi.hoisted(() => ({ state: vi.fn() }));
vi.mock('@/store/image', () => ({ getImageStoreState: imageMocks.state }));
vi.mock('@/store/aiInfra', () => ({
  aiProviderSelectors: { enabledImageModelList: () => [] },
  getAiInfraStoreState: vi.fn(),
}));
vi.mock('@/store/image/slices/generationConfig/modelConfig', () => ({
  getModelAndDefaults: vi.fn(),
  isImageModelConfigUsable: () => true,
}));
vi.mock('@/store/image/slices/generationConfig/selectors', () => ({
  imageGenerationConfigSelectors: {
    model: (state: any) => state.model,
    parameters: (state: any) => state.parameters,
    provider: (state: any) => state.provider,
  },
}));

describe('buildDurableConversationConfig', () => {
  beforeEach(() => {
    imageMocks.state.mockReturnValue({
      isInit: true,
      model: 'image-model',
      parameters: {
        cfg: 4,
        imageUrl: 'https://secret.test/ref',
        imageUrls: ['ref'],
        prompt: 'private',
        seed: 42,
      },
      provider: 'image-provider',
    });
  });

  it('captures only the live image settings when Image is enabled', () => {
    expect(
      buildDurableConversationConfig({
        agentConfig: {
          model: 'chat-model',
          plugins: ['lobe-image-designer'],
          provider: 'chat-provider',
        },
        imageGeneration: getDurableImageGenerationSnapshot(['lobe-image-designer']),
      }).imageGeneration,
    ).toEqual({
      model: 'image-model',
      parameters: { cfg: 4, seed: 42 },
      provider: 'image-provider',
    });
    expect(getDurableImageGenerationSnapshot(['other-tool'])).toBeUndefined();
  });
  it('captures the complete non-secret request state and deduplicates skills', () => {
    expect(
      buildDurableConversationConfig({
        activatedSkillIds: ['skill-a', 'skill-a', 'skill-b'],
        agentConfig: {
          chatConfig: { enableReasoning: false },
          model: 'model-a',
          params: { max_tokens: 4096, temperature: 0.2 },
          plugins: ['plugin-a'],
          provider: 'provider-a',
          systemRole: 'agent role',
        },
        chatConfig: { enableReasoning: true, searchMode: 'auto' },
        enableMemoryTool: true,
        fetchOnClient: false,
        historySummary: 'summary',
        historySummaryLastMessageId: 'message-2',
        isWelcomeQuestion: true,
        locale: 'zh-CN',
        ragQuery: 'query',
        systemRole: 'resolved role',
      }),
    ).toEqual({
      activatedSkillIds: ['skill-a', 'skill-b'],
      agentParams: { max_tokens: 4096, temperature: 0.2 },
      chatConfig: { enableReasoning: true, searchMode: 'auto' },
      enableMemoryTool: true,
      fetchOnClient: false,
      historySummary: 'summary',
      historySummaryLastMessageId: 'message-2',
      isWelcomeQuestion: true,
      locale: 'zh-CN',
      model: 'model-a',
      plugins: ['plugin-a'],
      provider: 'provider-a',
      ragQuery: 'query',
      systemRole: 'resolved role',
    });
  });

  it('captures the force-title marker for pre-created auto-topics', () => {
    expect(
      buildDurableConversationConfig({
        agentConfig: {
          model: 'model-a',
          provider: 'provider-a',
        },
        title: { force: true, topicId: 'topic-1' },
      }),
    ).toMatchObject({
      title: { force: true, topicId: 'topic-1' },
    });
  });

  it('uses the agent chat config and system role when no resolved override is provided', () => {
    expect(
      buildDurableConversationConfig({
        agentConfig: {
          chatConfig: { searchMode: 'off' },
          model: 'model-a',
          provider: 'provider-a',
          systemRole: 'agent role',
        },
      }),
    ).toMatchObject({
      chatConfig: { searchMode: 'off' },
      systemRole: 'agent role',
    });
  });
});

describe('isClientDurableConversationGenerationEnabled', () => {
  afterEach(() => {
    delete (window as any).global_serverConfigStore;
  });

  it('is false when the server config store is missing', () => {
    expect(isClientDurableConversationGenerationEnabled()).toBe(false);
  });

  it('reads only the hydrated server feature flag', () => {
    (window as any).global_serverConfigStore = {
      getState: () => ({
        featureFlags: { enableDurableConversationGeneration: true },
      }),
    };

    expect(isClientDurableConversationGenerationEnabled()).toBe(true);
  });
});
