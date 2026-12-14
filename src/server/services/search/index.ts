import { SearchParams, SearchQuery } from '@lobechat/types';
import { CrawlImplType, Crawler } from '@lobechat/web-crawler';
import pMap from 'p-map';

import { toolsEnv } from '@/envs/tools';
import { isToolsDebugEnabled, logToolsDebugSafe } from '@/libs/logger/toolsDebug';

import { SearchImplType, SearchServiceImpl, createSearchServiceImpl } from './impls';

const parseImplEnv = (envString: string = '') => {
  // Handle full-width commas and extra whitespace
  const envValue = envString.replaceAll('，', ',').trim();
  return envValue.split(',').filter(Boolean);
};

const measureBuiltinSearch = async <T extends { results: unknown[] }>(
  operation: 'crawlPages' | 'webSearch',
  run: () => Promise<T>,
) => {
  if (!isToolsDebugEnabled()) return run();

  const startedAt = Date.now();
  let results: unknown[] | undefined;
  try {
    const response = await run();
    results = response.results;
    return response;
  } finally {
    const durationMs = Date.now() - startedAt;
    let resultBytes: number | undefined;
    try {
      if (results) resultBytes = Buffer.byteLength(JSON.stringify(results));
    } catch {
      // A provider value that cannot be serialized must not change the search outcome.
    }
    logToolsDebugSafe('builtin_search_settled', {
      durationMs,
      operation,
      outcome: results ? 'ok' : 'failed',
      resultBytes,
      resultCount: results?.length,
    });
  }
};

/**
 * Search service class
 * Uses different implementations for different search operations
 */
export class SearchService {
  private searchImpl: SearchServiceImpl;

  private get crawlerImpls() {
    return parseImplEnv(toolsEnv.CRAWLER_IMPLS);
  }

  constructor() {
    const impls = this.searchImpls;
    // TODO: need use turn mode
    this.searchImpl = createSearchServiceImpl(impls.length > 0 ? impls[0] : undefined);
  }

  async crawlPages(input: { impls?: CrawlImplType[]; urls: string[] }) {
    return measureBuiltinSearch('crawlPages', async () => {
      const crawler = new Crawler({ impls: this.crawlerImpls });
      const results = await pMap(input.urls, (url) => crawler.crawl({ impls: input.impls, url }), {
        concurrency: 3,
      });
      return { results };
    });
  }

  private get searchImpls() {
    return parseImplEnv(toolsEnv.SEARCH_PROVIDERS) as SearchImplType[];
  }

  /**
   * Query for search results
   */
  async query(query: string, params?: SearchParams) {
    return this.searchImpl.query(query, params);
  }

  async webSearch(input: SearchQuery) {
    return measureBuiltinSearch('webSearch', () => this.searchWithFallbacks(input));
  }

  private async searchWithFallbacks({
    query,
    searchCategories,
    searchEngines,
    searchTimeRange,
  }: SearchQuery) {
    const supportsParam = (param: keyof SearchParams) =>
      !this.searchImpl.unsupportedSearchParams?.includes(param);

    let params: SearchParams = {
      searchCategories: searchCategories,
      searchEngines: searchEngines,
      searchTimeRange: searchTimeRange,
    };
    let data = await this.query(query, params);

    // First retry: remove search engine restrictions if the provider uses them.
    if (data.results.length === 0 && searchEngines?.length && supportsParam('searchEngines')) {
      params = { ...params, searchEngines: undefined };
      data = await this.query(query, params);
    }

    // Second retry: remove the remaining supported restrictions.
    const hasRemainingParams =
      Boolean(params.searchCategories?.length && supportsParam('searchCategories')) ||
      Boolean(params.searchEngines?.length && supportsParam('searchEngines')) ||
      Boolean(params.searchTimeRange && supportsParam('searchTimeRange'));

    if (data.results.length === 0 && hasRemainingParams) {
      data = await this.query(query);
    }

    return data;
  }
}

// Add a default exported instance for convenience
export const searchService = new SearchService();
