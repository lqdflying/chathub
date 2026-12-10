const hasCrawlError = (result: unknown) => {
  if (!result || typeof result !== 'object') return false;

  if ((result as { errorMessage?: unknown }).errorMessage) return true;

  const data = (result as { data?: unknown }).data;
  return !!data && typeof data === 'object' && !!(data as { errorMessage?: unknown }).errorMessage;
};

export const isToolResultSuccessful = (state: unknown, error?: unknown) => {
  if (error) return false;
  if (!state || typeof state !== 'object') return false;

  const { results, success } = state as { results?: unknown; success?: unknown };

  if (typeof success === 'boolean') return success;
  if (Array.isArray(results)) return results.every((result) => !hasCrawlError(result));

  return true;
};
