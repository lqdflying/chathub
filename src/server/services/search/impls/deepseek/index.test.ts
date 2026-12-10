// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import apiKeyManager from '@/server/modules/ModelRuntime/apiKeyManager';

import { DeepSeekImpl } from './index';

const mockFetch = (response: Partial<Response>) => {
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const sentBody = (fetchMock: ReturnType<typeof vi.fn>) =>
  JSON.parse(fetchMock.mock.calls[0][1].body);

describe('DeepSeekImpl', () => {
  beforeEach(() => {
    process.env.DEEPSEEK_API_KEY = 'test-key';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    delete process.env.DEEPSEEK_API_KEY;
  });

  it('rejects an empty query without fetching', async () => {
    const fetchMock = mockFetch({ json: async () => ({ results: [] }), ok: true });

    await expect(new DeepSeekImpl().query('')).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Search query cannot be empty.',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a whitespace-only query without fetching', async () => {
    const fetchMock = mockFetch({ json: async () => ({ results: [] }), ok: true });

    await expect(new DeepSeekImpl().query(' \n\t ')).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Search query cannot be empty.',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('passes a 30-second timeout signal to fetch', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const fetchMock = mockFetch({ json: async () => ({ results: [] }), ok: true });

    await new DeepSeekImpl().query('DeepSeek');

    expect(timeout).toHaveBeenCalledWith(30_000);
    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
  });

  it('reports a clear timeout error', async () => {
    const timeoutError = new Error('The operation timed out.');
    timeoutError.name = 'TimeoutError';
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(timeoutError));

    await expect(new DeepSeekImpl().query('DeepSeek')).rejects.toMatchObject({
      code: 'TIMEOUT',
      message: 'DeepSeek search request timed out.',
    });
  });

  it('reports a timeout while reading the response body', async () => {
    const timeoutError = new Error('The operation timed out.');
    timeoutError.name = 'TimeoutError';
    mockFetch({
      json: async () => {
        throw timeoutError;
      },
      ok: true,
    });

    await expect(new DeepSeekImpl().query('DeepSeek')).rejects.toMatchObject({
      code: 'TIMEOUT',
      message: 'DeepSeek search request timed out.',
    });
  });

  it('keeps network failures as SERVICE_UNAVAILABLE', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

    await expect(new DeepSeekImpl().query('DeepSeek')).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      message: 'Failed to connect to DeepSeek.',
    });
  });

  it('marks category and engine filters as unsupported', () => {
    expect(new DeepSeekImpl().unsupportedSearchParams).toEqual([
      'searchCategories',
      'searchEngines',
    ]);
  });

  it('posts the query to the Search API and maps the results', async () => {
    const fetchMock = mockFetch({
      json: async () => ({
        results: [
          {
            authority: 3,
            content: '',
            date: '2026-06-01T00:00:00+00:00',
            rerank_score: 2.4,
            site_icon: null,
            site_name: 'Example News',
            snippet: 'short snippet',
            summary: 'long summary',
            title: 'DeepSeek V4 model released',
            url: 'https://example.com/deepseek-v4',
          },
        ],
      }),
      ok: true,
    });

    const result = await new DeepSeekImpl().query('DeepSeek V4 release');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.deepseek.com/v1/tools/search');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer test-key');
    expect(sentBody(fetchMock)).toEqual({ count: 15, query: 'DeepSeek V4 release' });

    expect(result.resultNumbers).toBe(1);
    expect(result.results[0]).toEqual({
      category: 'general',
      content: 'long summary',
      engines: ['deepseek'],
      parsedUrl: 'example.com',
      publishedDate: '2026-06-01T00:00:00+00:00',
      score: 2.4,
      title: 'DeepSeek V4 model released',
      url: 'https://example.com/deepseek-v4',
    });
  });

  it('turns a time range into an after: operator', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-12T10:00:00Z'));
    const fetchMock = mockFetch({ json: async () => ({ results: [] }), ok: true });

    await new DeepSeekImpl().query('DeepSeek', { searchTimeRange: 'week' });

    expect(sentBody(fetchMock).query).toBe('DeepSeek after:2026-11-05');
  });

  it('keeps the query within 128 characters', async () => {
    const fetchMock = mockFetch({ json: async () => ({ results: [] }), ok: true });

    await new DeepSeekImpl().query('a'.repeat(200), { searchTimeRange: 'day' });

    const { query } = sentBody(fetchMock);
    expect([...query]).toHaveLength(128);
    expect(query).toMatch(/ after:\d{4}-\d{2}-\d{2}$/);
  });

  it('ignores a time range that is not a supported value', async () => {
    const fetchMock = mockFetch({ json: async () => ({ results: [] }), ok: true });

    await new DeepSeekImpl().query('x', { searchTimeRange: 'toString' });

    expect(sentBody(fetchMock).query).toBe('x');
  });

  it('sends one key from a comma-separated key pool', async () => {
    process.env.DEEPSEEK_API_KEY = 'key-one,key-two';
    const fetchMock = mockFetch({ json: async () => ({ results: [] }), ok: true });

    await new DeepSeekImpl().query('DeepSeek');

    expect(fetchMock.mock.calls[0][1].headers.Authorization).toMatch(/^Bearer key-(one|two)$/);
  });

  it('picks one key per request so a turn-mode pool advances by one', async () => {
    const pick = vi
      .spyOn(apiKeyManager, 'pick')
      .mockReturnValueOnce('key-one')
      .mockReturnValueOnce('key-two');
    const fetchMock = mockFetch({ json: async () => ({ results: [] }), ok: true });

    await new DeepSeekImpl().query('DeepSeek');
    await new DeepSeekImpl().query('DeepSeek');

    expect(pick).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer key-one');
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer key-two');
  });

  it('throws SERVICE_UNAVAILABLE on a non-200 response', async () => {
    mockFetch({ ok: false, status: 429, statusText: 'Too Many Requests', text: async () => '{}' });

    await expect(new DeepSeekImpl().query('DeepSeek')).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
  });
});
