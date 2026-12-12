import { describe, expect, it } from 'vitest';

import {
  AgentChatConfigSchema,
  resolveGPT5ReasoningEffort,
  resolveStepfunReasoningEffort,
  resolveXaiReasoningEffort,
} from './chatConfig';

describe('GPT-5 reasoning effort contract', () => {
  it('preserves legacy reasoning efforts through persisted config validation', () => {
    expect(AgentChatConfigSchema.parse({ gpt5ReasoningEffort: 'none' })).toMatchObject({
      gpt5ReasoningEffort: 'none',
    });
    expect(AgentChatConfigSchema.parse({ gpt5ReasoningEffort: 'minimal' })).toMatchObject({
      gpt5ReasoningEffort: 'minimal',
    });
    expect(AgentChatConfigSchema.parse({ gpt5ReasoningEffort: 'medium' })).toMatchObject({
      gpt5ReasoningEffort: 'medium',
    });
    expect(AgentChatConfigSchema.parse({ gpt5ReasoningEffort: 'max' })).toMatchObject({
      gpt5ReasoningEffort: 'max',
    });
  });

  it.each([
    ['none', 'xhigh'],
    ['minimal', 'xhigh'],
    ['low', 'low'],
    ['medium', 'medium'],
    ['high', 'high'],
    ['xhigh', 'xhigh'],
    ['max', 'max'],
    [undefined, 'xhigh'],
  ] as const)('normalizes GPT-6.2 Astra %s to %s', (requestedEffort, expectedEffort) => {
    expect(resolveGPT5ReasoningEffort('gpt-6.2-astra', requestedEffort)).toEqual({
      effort: expectedEffort,
      effortValues: ['low', 'medium', 'high', 'xhigh', 'max'],
      sendWhenUnset: true,
    });
  });

  it('applies the GPT-6.2 Astra contract to dated model IDs', () => {
    expect(resolveGPT5ReasoningEffort('gpt-6.2-astra-2026-11-17', 'none')).toEqual({
      effort: 'xhigh',
      effortValues: ['low', 'medium', 'high', 'xhigh', 'max'],
      sendWhenUnset: true,
    });
  });

  it('applies the GPT-6.3 Astra contract to current and dated model IDs', () => {
    const expected = {
      effortValues: ['low', 'medium', 'high', 'xhigh', 'max'],
      sendWhenUnset: true,
    };

    expect(resolveGPT5ReasoningEffort('gpt-6.3-astra', undefined)).toEqual({
      ...expected,
      effort: 'xhigh',
    });
    expect(resolveGPT5ReasoningEffort('gpt-6.3-astra', 'none')).toEqual({
      ...expected,
      effort: 'xhigh',
    });
    expect(resolveGPT5ReasoningEffort('gpt-6.3-astra', 'max')).toEqual({
      ...expected,
      effort: 'max',
    });
    expect(resolveGPT5ReasoningEffort('gpt-6.3-astra-2026-12-11', 'low')).toEqual({
      ...expected,
      effort: 'low',
    });
  });

  it.each([
    ['none', 'high'],
    ['minimal', 'high'],
    ['low', 'low'],
    ['medium', 'medium'],
    ['high', 'high'],
    ['xhigh', 'xhigh'],
    ['max', 'max'],
    [undefined, 'high'],
  ] as const)('normalizes GPT-6 Astra %s to %s', (requestedEffort, expectedEffort) => {
    expect(resolveGPT5ReasoningEffort('gpt-6-astra', requestedEffort)).toEqual({
      effort: expectedEffort,
      effortValues: ['low', 'medium', 'high', 'xhigh', 'max'],
      sendWhenUnset: true,
    });
  });

  it('applies the GPT-6 Astra contract to dated model IDs', () => {
    expect(resolveGPT5ReasoningEffort('gpt-6-astra-2026-09-03', 'none')).toEqual({
      effort: 'high',
      effortValues: ['low', 'medium', 'high', 'xhigh', 'max'],
      sendWhenUnset: true,
    });
  });

  it.each([
    ['none', 'xhigh'],
    ['minimal', 'xhigh'],
    ['low', 'low'],
    ['medium', 'medium'],
    ['high', 'high'],
    ['xhigh', 'xhigh'],
    ['max', 'max'],
    [undefined, 'xhigh'],
  ] as const)('normalizes GPT-6.1 Sol %s to %s', (requestedEffort, expectedEffort) => {
    expect(resolveGPT5ReasoningEffort('gpt-6.1-sol', requestedEffort)).toEqual({
      effort: expectedEffort,
      effortValues: ['low', 'medium', 'high', 'xhigh', 'max'],
      sendWhenUnset: true,
    });
  });

  it('applies the GPT-6.1 Sol contract to dated model IDs', () => {
    expect(resolveGPT5ReasoningEffort('gpt-6.1-sol-2026-09-29', 'none')).toEqual({
      effort: 'xhigh',
      effortValues: ['low', 'medium', 'high', 'xhigh', 'max'],
      sendWhenUnset: true,
    });
  });

  it.each([
    ['none', 'high'],
    ['minimal', 'high'],
    ['low', 'high'],
    ['medium', 'high'],
    ['high', 'high'],
    ['xhigh', 'xhigh'],
    ['max', 'max'],
    [undefined, 'high'],
  ] as const)('normalizes GPT-5.6 Sol %s to %s', (requestedEffort, expectedEffort) => {
    expect(resolveGPT5ReasoningEffort('gpt-5.6-sol', requestedEffort)).toEqual({
      effort: expectedEffort,
      effortValues: ['high', 'xhigh', 'max'],
      sendWhenUnset: true,
    });
  });

  it.each([
    ['none', 'high'],
    ['minimal', 'high'],
    ['low', 'high'],
    ['medium', 'high'],
    ['high', 'high'],
    ['xhigh', 'xhigh'],
    ['max', 'high'],
    [undefined, 'high'],
  ] as const)('normalizes GPT-5.5 %s to %s', (requestedEffort, expectedEffort) => {
    expect(resolveGPT5ReasoningEffort('gpt-5.5', requestedEffort)).toEqual({
      effort: expectedEffort,
      effortValues: ['high', 'xhigh'],
      sendWhenUnset: true,
    });
  });

  it.each([
    ['none', 'none'],
    ['low', 'low'],
    ['medium', 'medium'],
    ['high', 'high'],
    ['xhigh', 'xhigh'],
    ['max', 'max'],
    ['minimal', 'medium'],
    [undefined, 'medium'],
  ] as const)('normalizes GPT-5.6 Terra/Luna %s to %s', (requestedEffort, expectedEffort) => {
    expect(resolveGPT5ReasoningEffort('gpt-5.6-terra', requestedEffort)).toEqual({
      effort: expectedEffort,
      effortValues: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    });
    expect(resolveGPT5ReasoningEffort('gpt-5.6-luna', requestedEffort)).toEqual({
      effort: expectedEffort,
      effortValues: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    });
  });

  it('applies the GPT-5.5 floor to dated model IDs', () => {
    expect(resolveGPT5ReasoningEffort('gpt-5.5-2026-04-23', 'low')).toEqual({
      effort: 'high',
      effortValues: ['high', 'xhigh'],
      sendWhenUnset: true,
    });
  });

  it.each([
    ['minimal', 'minimal'],
    ['low', 'low'],
    ['medium', 'medium'],
    ['high', 'high'],
    ['none', 'medium'],
    ['xhigh', 'medium'],
    ['max', 'medium'],
    [undefined, 'medium'],
  ] as const)('normalizes legacy GPT-5 %s to %s', (requestedEffort, expectedEffort) => {
    expect(resolveGPT5ReasoningEffort('gpt-5.4', requestedEffort)).toEqual({
      effort: expectedEffort,
      effortValues: ['minimal', 'low', 'medium', 'high'],
    });
  });
});

describe('xAI Grok reasoning effort contract', () => {
  it('keeps persisted xAI efforts valid', () => {
    expect(AgentChatConfigSchema.parse({ xaiReasoningEffort: 'xhigh' })).toMatchObject({
      xaiReasoningEffort: 'xhigh',
    });
    expect(AgentChatConfigSchema.parse({ xaiReasoningEffort: 'none' })).toMatchObject({
      xaiReasoningEffort: 'none',
    });
  });

  it('defaults Grok 4.6 to high and accepts xhigh', () => {
    expect(resolveXaiReasoningEffort('grok-4.6', undefined)).toEqual({
      effort: 'high',
      effortValues: ['low', 'medium', 'high', 'xhigh'],
      sendWhenUnset: true,
    });
    expect(resolveXaiReasoningEffort('grok-4.6', 'xhigh').effort).toBe('xhigh');
  });

  it.each(['grok-4.7', 'grok-4.7-build-fast'])(
    'defaults %s to high, keeps xhigh, and maps none to high',
    (model) => {
      expect(resolveXaiReasoningEffort(model, undefined)).toEqual({
        effort: 'high',
        effortValues: ['low', 'medium', 'high', 'xhigh'],
        sendWhenUnset: true,
      });
      expect(resolveXaiReasoningEffort(model, 'xhigh').effort).toBe('xhigh');
      expect(resolveXaiReasoningEffort(model, 'none').effort).toBe('high');
    },
  );

  it('maps leftover Grok 4.5 xhigh to high', () => {
    expect(resolveXaiReasoningEffort('grok-4.5', 'xhigh')).toEqual({
      effort: 'high',
      effortValues: ['low', 'medium', 'high'],
      sendWhenUnset: true,
    });
  });

  it('defaults Grok 4.3 to low and keeps none', () => {
    expect(resolveXaiReasoningEffort('grok-4.3', undefined).effort).toBe('low');
    expect(resolveXaiReasoningEffort('grok-4.3', 'none').effort).toBe('none');
  });
});

describe('StepFun reasoning effort contract', () => {
  it('accepts documented StepFun efforts and rejects unknown values', () => {
    expect(AgentChatConfigSchema.parse({ stepfunReasoningEffort: 'max' })).toMatchObject({
      stepfunReasoningEffort: 'max',
    });
    expect(AgentChatConfigSchema.safeParse({ stepfunReasoningEffort: 'none' }).success).toBe(false);
  });

  it('defaults step-5 to xhigh and keeps a chosen value', () => {
    expect(resolveStepfunReasoningEffort('step-5', undefined)).toEqual({
      effort: 'xhigh',
      effortValues: ['low', 'medium', 'high', 'xhigh', 'max'],
      sendWhenUnset: true,
    });
    expect(resolveStepfunReasoningEffort('step-5', 'max').effort).toBe('max');
    expect(resolveStepfunReasoningEffort('step-5', 'low').effort).toBe('low');
  });

  it('falls back to xhigh for an invalid step-5 value', () => {
    expect(resolveStepfunReasoningEffort('step-5', 'none' as any).effort).toBe('xhigh');
  });

  it('exposes no effort for other StepFun ids', () => {
    expect(resolveStepfunReasoningEffort('step-5-preview', 'high')).toEqual({
      effort: undefined,
      effortValues: [],
    });
  });
});
