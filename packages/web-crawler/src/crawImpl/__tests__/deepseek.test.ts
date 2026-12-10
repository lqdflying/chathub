import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PageNotFoundError } from '../../utils/errorType';
import { DEFAULT_TIMEOUT } from '../../utils/withTimeout';
import { deepseek } from '../deepseek';

const content = 'This is a test page content with sufficient length to pass validation. '.repeat(3);

const mockFetch = (response: Partial<Response>) => {
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

describe('deepseek crawler', () => {
  beforeEach(() => {
    process.env.DEEPSEEK_API_KEY = 'test-api-key';
    delete process.env.API_KEY_SELECT_MODE;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.API_KEY_SELECT_MODE;
  });

  it.each([
    { name: 'a relative URL', url: '/article' },
    { name: 'an unsupported protocol', url: 'ftp://example.com/article' },
    { name: 'a missing host', url: 'https://' },
    { name: 'a username and password', url: 'https://user:password@example.com/article' },
    { name: 'a password without a username', url: 'https://:password@example.com/article' },
    { name: 'a URL over 8192 characters', url: `https://example.com/${'a'.repeat(8173)}` },
    {
      name: 'a normalized URL over 8192 characters',
      url: `https://example.com/${'a'.repeat(8170)} x`,
    },
  ])('rejects $name without fetching', async ({ url }) => {
    const fetchMock = mockFetch({ json: async () => ({ content, title: '' }), ok: true });

    await expect(deepseek(url, { filterOptions: {} })).rejects.toThrow(
      'Invalid URL. Expected an HTTP or HTTPS URL with a host, no credentials, and at most 8192 characters.',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not echo credential-bearing URLs in validation errors', async () => {
    mockFetch({ json: async () => ({ content, title: '' }), ok: true });

    const error = await deepseek('https://user:secret@example.com/article', {
      filterOptions: {},
    }).catch((error) => error);

    expect(error.message).not.toContain('user:secret');
  });

  it('posts the url to the Fetch API and returns the page', async () => {
    const fetchMock = mockFetch({
      json: async () => ({ content, title: 'Example article' }),
      ok: true,
    });

    const result = await deepseek('https://example.com/article', { filterOptions: {} });

    const [endpoint, init] = fetchMock.mock.calls[0];
    expect(endpoint).toBe('https://api.deepseek.com/v1/tools/fetch');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer test-api-key');
    expect(JSON.parse(init.body)).toEqual({ url: 'https://example.com/article' });

    expect(result).toEqual({
      content,
      contentType: 'text',
      length: content.length,
      siteName: 'example.com',
      title: 'Example article',
      url: 'https://example.com/article',
    });
  });

  it('normalizes the URL before posting and returning it', async () => {
    const fetchMock = mockFetch({
      json: async () => ({ content, title: 'Example article' }),
      ok: true,
    });

    const result = await deepseek(String.raw`https://example.com\@evil.com`, {
      filterOptions: {},
    });

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      url: 'https://example.com/@evil.com',
    });
    expect(result?.url).toBe('https://example.com/@evil.com');
  });

  it('selects a key randomly by default', async () => {
    process.env.DEEPSEEK_API_KEY = 'key-one,key-two';
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    const fetchMock = mockFetch({ json: async () => ({ content, title: '' }), ok: true });

    await deepseek('https://example.com/article', { filterOptions: {} });

    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer key-two');
  });

  it('rotates trimmed keys in turn mode', async () => {
    process.env.API_KEY_SELECT_MODE = 'turn';
    process.env.DEEPSEEK_API_KEY = ' key-one , , key-two ';
    const fetchMock = mockFetch({ json: async () => ({ content, title: '' }), ok: true });

    await deepseek('https://example.com/article', { filterOptions: {} });
    await deepseek('https://example.com/article', { filterOptions: {} });
    await deepseek('https://example.com/article', { filterOptions: {} });

    expect(fetchMock.mock.calls.map(([, init]) => init.headers.Authorization)).toEqual([
      'Bearer key-one',
      'Bearer key-two',
      'Bearer key-one',
    ]);
  });

  it('sends empty authorization when no key exists', async () => {
    delete process.env.DEEPSEEK_API_KEY;
    const fetchMock = mockFetch({ json: async () => ({ content, title: '' }), ok: true });

    await deepseek('https://example.com/article', { filterOptions: {} });

    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('');
  });

  it('passes the timeout signal to fetch', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const fetchMock = mockFetch({ json: async () => ({ content, title: '' }), ok: true });

    await deepseek('https://example.com/article', { filterOptions: {} });

    expect(timeout).toHaveBeenCalledWith(DEFAULT_TIMEOUT);
    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
  });

  it('propagates timeout errors', async () => {
    const timeoutError = new Error('The operation timed out.');
    timeoutError.name = 'TimeoutError';
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(timeoutError));

    await expect(deepseek('https://example.com/article', { filterOptions: {} })).rejects.toBe(
      timeoutError,
    );
  });

  it('rejects malformed JSON', async () => {
    const parseError = new SyntaxError('Unexpected token');
    mockFetch({
      json: async () => {
        throw parseError;
      },
      ok: true,
    });

    await expect(deepseek('https://example.com/article', { filterOptions: {} })).rejects.toBe(
      parseError,
    );
  });

  it('returns undefined for short content', async () => {
    mockFetch({ json: async () => ({ content: 'short', title: '' }), ok: true });

    expect(await deepseek('https://example.com', { filterOptions: {} })).toBeUndefined();
  });

  it('throws PageNotFoundError on 404', async () => {
    mockFetch({ ok: false, status: 404, statusText: 'Not Found' });

    await expect(deepseek('https://example.com', { filterOptions: {} })).rejects.toThrow(
      PageNotFoundError,
    );
  });

  it('includes a truncated upstream body on other failed statuses', async () => {
    const body = 'x'.repeat(250);
    mockFetch({
      ok: false,
      status: 429,
      statusText: 'Too Many Requests',
      text: async () => body,
    });

    await expect(deepseek('https://example.com', { filterOptions: {} })).rejects.toThrow(
      `DeepSeek request failed with status 429: Too Many Requests: ${body.slice(0, 200)}...`,
    );
  });
});
