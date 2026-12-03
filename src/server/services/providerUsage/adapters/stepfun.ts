import { bearer, requestUsageJson } from '../http';
import {
  asArray,
  asFiniteNumber,
  asOptionalString,
  asRecord,
  completeWindow,
  parseTimestamp,
  safeOrigin,
  statusFromHttp,
} from '../parse';
import type {
  ProviderUsageAdapter,
  ProviderUsageAdapterResult,
  ProviderUsageWindow,
} from '../types';

/**
 * Step Plan Credits (official): GET {origin}/step_plan/v1/usage, read with
 * the chat API key. The route lives under `/step_plan/v1` on the API origin
 * whatever base URL is configured, because the pay-as-you-go base
 * `https://api.stepfun.ai/v1` has no usage route.
 * @see https://platform.stepfun.com/docs/zh/step-plan/usage
 */
export const resolveStepfunUsageUrl = (baseURL?: string) =>
  `${safeOrigin(baseURL, 'https://api.stepfun.ai')}/step_plan/v1/usage`;

/**
 * Each `quota.credit_buckets` entry is one Credit pool. `subscription` is the
 * plan's monthly allowance; other types (booster packs) keep the vendor type
 * as their label. `total` and `remaining` are integer strings.
 */
export const parseStepfunUsage = (payload: unknown): ProviderUsageAdapterResult => {
  const root = asRecord(payload);
  const quota = asRecord(root.quota);
  const windows: ProviderUsageWindow[] = [];

  for (const raw of asArray(quota.credit_buckets)) {
    const bucket = asRecord(raw);
    const limit = asFiniteNumber(bucket.total);
    const usedPercent = asFiniteNumber(bucket.used_percent);
    if (limit === undefined && usedPercent === undefined) continue;

    const type = asOptionalString(bucket.type);
    const isSubscription = type === 'subscription';
    windows.push(
      completeWindow({
        kind: isSubscription ? 'monthly' : 'custom',
        label: isSubscription ? undefined : type,
        limit,
        remaining: asFiniteNumber(bucket.remaining),
        resetsAt: parseTimestamp(bucket.resets_at_ms),
        unit: 'credits',
        usedPercent,
      }),
    );
  }

  if (windows.length === 0) return { reason: 'notOnPlan', status: 'unavailable' };

  return {
    plan: asOptionalString(asRecord(root.plan).name),
    status: 'ok',
    windows,
  };
};

export const stepfunUsageAdapter: ProviderUsageAdapter = {
  credentialType: 'apiKey',
  fetchUsage: async (context) => {
    const { apiKey, baseURL } = context.credential;
    const response = await requestUsageJson(
      context,
      resolveStepfunUsageUrl(baseURL),
      bearer(apiKey),
    );
    if (!response.ok) return { status: statusFromHttp(response.status) };
    return parseStepfunUsage(response.body);
  },
  provider: 'stepfun',
};
