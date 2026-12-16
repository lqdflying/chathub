/** @vitest-environment node */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { finalizeSkillResults } from '@/services/skill/context';
import { encodeAsync } from '@/utils/tokenizer';

import { trimMinimaxChatContext } from './trimMinimaxContext';

vi.mock('@/utils/tokenizer', () => ({
  encodeAsync: vi.fn(async (str: string) => str.length),
  fallbackTokenCount: (text: string) => Math.ceil(text.length / 4),
}));

describe('trimMinimaxChatContext', () => {
  beforeEach(() => {
    vi.mocked(encodeAsync).mockReset().mockImplementation(async (str: string) => str.length);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('does not import the client AI-infra store helper', () => {
    const source = readFileSync('src/services/chat/trimMinimaxContext.ts', 'utf8');
    expect(source).not.toContain("@/helpers/modelContextWindowTokens");
    expect(source).not.toContain("@/store/aiInfra");
  });

  it('keeps short histories under the model-bank window without a store lookup', async () => {
    const messages = [
      { content: 'system', role: 'system' as const },
      { content: 'hello', role: 'user' as const },
    ];

    await expect(trimMinimaxChatContext(messages, undefined, 'MiniMax-M3')).resolves.toEqual(
      messages,
    );
    expect(encodeAsync).not.toHaveBeenCalled();
  });

  it('honors an explicit context window override for trimming', async () => {
    const messages = Array.from({ length: 40 }, (_, index) => ({
      content: `turn-${index}-${'x'.repeat(400)}`,
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
    }));

    const trimmed = await trimMinimaxChatContext(messages, undefined, 'unknown-model', 1, 100);

    expect(trimmed.length).toBeLessThan(messages.length);
    expect(trimmed.at(-1)?.content).toBe(messages.at(-1)?.content);
  });

  it('rechecks the budget when a repeated load replaces a trimmed skill body', async () => {
    const instructions = 'x'.repeat(5000);
    const result = { identifier: 'reviewer', status: 'loaded' };
    const body = JSON.stringify({ ...result, instructions });
    const trimmed = await finalizeSkillResults(
      {
        bodyCalls: new Map([['reviewer', 'first']]),
        loadCount: 2,
        messages: [],
        repeated: new Map([['repeat', { identifier: 'reviewer', instructions, result }]]),
        skills: { available: [] },
      },
      [
        { content: body, role: 'tool', tool_call_id: 'first' },
        { content: 'y'.repeat(4000), role: 'assistant' },
        {
          content: JSON.stringify({ ...result, alreadyLoaded: true }),
          role: 'tool',
          tool_call_id: 'repeat',
        },
      ],
      (messages) => trimMinimaxChatContext(messages, undefined, 'unknown-model', 1, 12_289),
    );

    // The 8192-token budget fits the intervening message only before restoring the body.
    expect(trimmed).toEqual([{ content: body, role: 'tool', tool_call_id: 'repeat' }]);
  });

  it('falls back to a conservative byte count when the tokenizer is unavailable', async () => {
    vi.mocked(encodeAsync).mockRejectedValue(new Error('Tokenizer worker timed out'));
    const messages = Array.from({ length: 40 }, (_, index) => ({
      content: `turn-${index}-${'x'.repeat(400)}`,
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
    }));

    const trimmed = await trimMinimaxChatContext(messages, undefined, 'unknown-model', 1, 100);

    expect(encodeAsync).toHaveBeenCalled();
    expect(trimmed.length).toBeLessThan(messages.length);
    expect(trimmed.at(-1)?.content).toBe(messages.at(-1)?.content);
  });
});
