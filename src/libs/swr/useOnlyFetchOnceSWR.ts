import { useEffect } from 'react';
import useSWR, { Key, SWRConfiguration, SWRFetcher, SWRResponse } from 'swr';

const shouldRetry = (error: unknown) =>
  (error as { meta?: { shouldRetry?: boolean } } | null)?.meta?.shouldRetry !== false;

export const useOnlyFetchOnceSWR = <Data = unknown, Error = unknown>(
  key: Key,
  fetcher?: SWRFetcher<Data> | null,
  config?: SWRConfiguration<Data, Error>,
): SWRResponse<Data, Error> => {
  const response = useSWR<Data, Error>(key, fetcher, {
    refreshWhenOffline: false,
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    shouldRetryOnError: shouldRetry,
    ...config,
  });

  // A failed first read has no snapshot to keep. Leave successful initialization alone.
  const { data, error, isValidating, mutate } = response;
  const retryOnReconnect =
    !!key &&
    data === undefined &&
    !!error &&
    !isValidating &&
    shouldRetry(error) &&
    config?.shouldRetryOnError !== false &&
    config?.revalidateOnReconnect === undefined;

  useEffect(() => {
    if (!retryOnReconnect) return;

    const retry = () => void mutate();
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [mutate, retryOnReconnect]);

  return response;
};
