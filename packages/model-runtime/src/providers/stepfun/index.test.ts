// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { LobeStepfunAI } from './index';

describe('LobeStepfunAI', () => {
  it('defaults to the international Step Plan host', () => {
    const instance = new LobeStepfunAI({ apiKey: 'test-key' });

    expect(instance.baseURL).toBe('https://api.stepfun.ai/step_plan/v1');
  });

  it('drops audio and search ids and normalizes fetched chat models', async () => {
    const instance = new LobeStepfunAI({ apiKey: 'test-key' });
    vi.spyOn(instance.client.models, 'list').mockResolvedValue({
      data: [
        { id: 'step-5', max_input_tokens: 1_024_000, object: 'model', owned_by: 'stepai' },
        { id: 'step-3.5-flash', max_input_tokens: 256_000, object: 'model', owned_by: 'stepai' },
        { id: 'stepaudio-3-tts', object: 'model', owned_by: 'stepai' },
        { id: 'dr-search-api', object: 'model', owned_by: 'stepai' },
      ],
    } as any);

    const models = await instance.models();

    expect(models.map((model) => model.id)).toEqual(['step-5', 'step-3.5-flash']);
    expect(models[0]).toMatchObject({
      contextWindowTokens: 1_024_000,
      functionCall: true,
      reasoning: true,
      video: true,
      vision: true,
    });
    expect(models[1]).toMatchObject({
      contextWindowTokens: 256_000,
      functionCall: true,
      reasoning: true,
      video: false,
      vision: false,
    });
  });

  it('sends the chat body unchanged to /chat/completions', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            { finish_reason: 'stop', index: 0, message: { content: 'ok', role: 'assistant' } },
          ],
          created: 123,
          id: 'chatcmpl-stepfun',
          model: 'step-5',
          object: 'chat.completion',
        }),
        { headers: { 'content-type': 'application/json' }, status: 200 },
      ),
    );
    const instance = new LobeStepfunAI({ apiKey: 'test-key', fetch });

    await instance.chat({
      messages: [{ content: 'hello', role: 'user' }],
      model: 'step-5',
      reasoning_effort: 'high',
      responseMode: 'json',
      stream: false,
      temperature: 0.7,
    } as any);

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe('https://api.stepfun.ai/step_plan/v1/chat/completions');
    expect(JSON.parse(init.body)).toMatchObject({
      messages: [{ content: 'hello', role: 'user' }],
      model: 'step-5',
      reasoning_effort: 'high',
      stream: false,
      temperature: 0.7,
    });
  });
});
