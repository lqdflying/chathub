import { describe, expect, it, vi } from 'vitest';

import { parseStepfunUsage, resolveStepfunUsageUrl, stepfunUsageAdapter } from './stepfun';

const context = (fetchFn: typeof fetch, baseURL?: string) => ({
  credential: { apiKey: 'stepfun-test-key', baseURL },
  fetchFn,
  now: new Date('2026-12-01T00:00:00Z'),
  resolveHost: async () => ['1.1.1.1'],
  timeoutMs: 1000,
});

// Plan name and bucket from a live annual-plan response; ids omitted.
const ANNUAL_FIXTURE = {
  plan: { name: 'Token Plan Plus Annual', state: 'known' },
  quota: {
    allowed: true,
    credit_buckets: [
      {
        expires_at_ms: 1_827_763_578_000,
        remaining: '1507851706',
        resets_at_ms: 1_798_819_595_000,
        total: '1600000000',
        type: 'subscription',
        used_percent: 5.759_268_374_999_999_6,
      },
    ],
    reason: null,
    state: 'known',
    windows: [],
  },
  schema_version: 1,
};

const withBuckets = (buckets: unknown[]) => ({
  ...ANNUAL_FIXTURE,
  quota: { ...ANNUAL_FIXTURE.quota, credit_buckets: buckets },
});

describe('resolveStepfunUsageUrl', () => {
  it('uses /step_plan/v1/usage on the API origin whatever base URL is saved', () => {
    expect(resolveStepfunUsageUrl()).toBe('https://api.stepfun.ai/step_plan/v1/usage');
    expect(resolveStepfunUsageUrl('https://api.stepfun.ai/v1')).toBe(
      'https://api.stepfun.ai/step_plan/v1/usage',
    );
    expect(resolveStepfunUsageUrl('https://api.stepfun.com/step_plan/v1')).toBe(
      'https://api.stepfun.com/step_plan/v1/usage',
    );
  });
});

describe('parseStepfunUsage', () => {
  it('maps the subscription Credit bucket to a monthly window', () => {
    expect(parseStepfunUsage(ANNUAL_FIXTURE)).toEqual({
      plan: 'Token Plan Plus Annual',
      status: 'ok',
      windows: [
        {
          kind: 'monthly',
          limit: 1_600_000_000,
          remaining: 1_507_851_706,
          remainingPercent: 94,
          resetsAt: '2027-01-01T16:06:35.000Z',
          unit: 'credits',
          used: 92_148_294,
          usedPercent: 6,
        },
      ],
    });
  });

  it('leaves resetsAt unset when the bucket does not reset', () => {
    const result = parseStepfunUsage(
      withBuckets([
        {
          expires_at_ms: 1_769_875_200_000,
          remaining: '983000000',
          resets_at_ms: null,
          total: '1600000000',
          type: 'subscription',
          used_percent: 38.5625,
        },
      ]),
    );
    expect(result.windows).toHaveLength(1);
    expect(result.windows?.[0]).toMatchObject({ kind: 'monthly', usedPercent: 39 });
    expect(result.windows?.[0]?.resetsAt).toBeUndefined();
  });

  it('labels a non-subscription bucket with its vendor type', () => {
    const result = parseStepfunUsage(
      withBuckets([
        {
          remaining: '400000',
          resets_at_ms: null,
          total: '500000',
          type: 'booster',
          used_percent: 20,
        },
      ]),
    );
    expect(result.windows).toEqual([
      expect.objectContaining({
        kind: 'custom',
        label: 'booster',
        limit: 500_000,
        remaining: 400_000,
        unit: 'credits',
        usedPercent: 20,
      }),
    ]);
  });

  it('reports notOnPlan when there is no Credit bucket', () => {
    expect(parseStepfunUsage(withBuckets([]))).toEqual({
      reason: 'notOnPlan',
      status: 'unavailable',
    });
  });
});

describe('stepfunUsageAdapter', () => {
  it('sends the chat key as a Bearer token to the Step Plan usage URL', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(ANNUAL_FIXTURE), { status: 200 }));

    const result = await stepfunUsageAdapter.fetchUsage(
      context(fetchFn as never, 'https://api.stepfun.ai/v1'),
    );
    expect(result).toMatchObject({ plan: 'Token Plan Plus Annual', status: 'ok' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0]?.[0]).toBe('https://api.stepfun.ai/step_plan/v1/usage');
    expect(fetchFn.mock.calls[0]?.[1]?.headers).toMatchObject({
      Authorization: 'Bearer stepfun-test-key',
    });
  });

  it('returns authError for a rejected key', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { message: 'Incorrect API key provided', type: 'invalid_api_key' },
        }),
        { status: 401 },
      ),
    );

    expect(await stepfunUsageAdapter.fetchUsage(context(fetchFn as never))).toEqual({
      status: 'authError',
    });
  });
});
