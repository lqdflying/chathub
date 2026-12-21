import useSWR from 'swr';

import { lambdaClient } from '@/libs/trpc/client';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';

export const api = lambdaClient.notebook;
export type Catalog = Awaited<ReturnType<typeof api.catalog.query>>;
export type Detail = Awaited<ReturnType<typeof api.page.query>>;
export const useCatalog = () => {
  const account = useUserStore(authSelectors.currentUserScope);
  const result = useSWR(account ? ['notebook-catalog', account] : null, () => api.catalog.query());
  return { ...result, account };
};
