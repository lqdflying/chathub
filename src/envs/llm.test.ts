// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getLLMConfig } from './llm';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('OpenAI Image environment config', () => {
  it.each([
    { expected: false, key: undefined },
    { expected: false, key: '' },
    { expected: false, key: '   ' },
    { expected: true, key: 'sk-openaiimage' },
  ])('derives enablement from key $key', ({ expected, key }) => {
    vi.stubEnv('OPENAIIMAGE_API_KEY', key);
    vi.stubEnv('OPENAIIMAGE_PROXY_URL', undefined);

    const config = getLLMConfig();

    expect(config.ENABLED_OPENAIIMAGE).toBe(expected);
    expect(config.OPENAIIMAGE_PROXY_URL).toBe('https://api.openai.com/v1');
  });

  it('trims a configured proxy URL', () => {
    vi.stubEnv('OPENAIIMAGE_API_KEY', 'sk-openaiimage');
    vi.stubEnv('OPENAIIMAGE_PROXY_URL', '  https://image-gateway.example/v1  ');

    expect(getLLMConfig().OPENAIIMAGE_PROXY_URL).toBe('https://image-gateway.example/v1');
  });
});
