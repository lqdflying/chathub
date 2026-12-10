import { SearchParams, UniformSearchResponse } from '@lobechat/types';

/**
 * Search service implementation interface
 */
export interface SearchServiceImpl {
  /**
   * Query for search results
   */
  query(query: string, params?: SearchParams): Promise<UniformSearchResponse>;

  /**
   * Parameters the provider ignores. SearchService excludes them from fallback stages.
   */
  readonly unsupportedSearchParams?: ReadonlyArray<keyof SearchParams>;
}
