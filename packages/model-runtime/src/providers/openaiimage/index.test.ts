// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { ModelRuntime } from '../../core/ModelRuntime';
import { LobeOpenAIImageAI } from './index';

describe('LobeOpenAIImageAI', () => {
  it('registers with ModelRuntime', async () => {
    const runtime = await ModelRuntime.initializeWithProvider(ModelProvider.OpenAIImage, {
      apiKey: 'server-openaiimage-key',
    });
    // @ts-expect-error inspect the underlying runtime
    expect(runtime['_runtime']).toBeInstanceOf(LobeOpenAIImageAI);
  });

  it('defaults to the OpenAI Images base URL', async () => {
    const runtime = await ModelRuntime.initializeWithProvider(ModelProvider.OpenAIImage, {
      apiKey: 'server-openaiimage-key',
    });
    // @ts-expect-error inspect the underlying runtime
    expect(runtime['_runtime'].baseURL).toBe('https://api.openai.com/v1');
  });

  it('uses a configured proxy URL', async () => {
    const runtime = await ModelRuntime.initializeWithProvider(ModelProvider.OpenAIImage, {
      apiKey: 'server-openaiimage-key',
      baseURL: 'https://image-gateway.example/v1',
    });
    // @ts-expect-error inspect the underlying runtime
    expect(runtime['_runtime'].baseURL).toBe('https://image-gateway.example/v1');
  });

  it('does not fetch a model catalog', async () => {
    const runtime = new LobeOpenAIImageAI({ apiKey: 'server-openaiimage-key' });
    const list = vi.spyOn(runtime.client.models, 'list');

    await expect(runtime.models()).resolves.toEqual([]);
    expect(list).not.toHaveBeenCalled();
  });
});
