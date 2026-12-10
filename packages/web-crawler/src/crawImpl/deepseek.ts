import { CrawlImpl, CrawlSuccessResult } from '../type';
import { NetworkConnectionError, PageNotFoundError } from '../utils/errorType';
import { DEFAULT_TIMEOUT } from '../utils/withTimeout';

const MAX_URL_LENGTH = 8192;
const INVALID_URL_MESSAGE =
  'Invalid URL. Expected an HTTP or HTTPS URL with a host, no credentials, and at most 8192 characters.';

let turnKeyPool = '';
let turnKeyIndex = 0;

const pickApiKey = (apiKeys = '') => {
  const keys = apiKeys
    .split(',')
    .map((key) => key.trim())
    .filter(Boolean);

  if (keys.length === 0) return;

  if (process.env.API_KEY_SELECT_MODE === 'turn') {
    if (turnKeyPool !== apiKeys) {
      turnKeyPool = apiKeys;
      turnKeyIndex = 0;
    }

    return keys[turnKeyIndex++ % keys.length];
  }

  return keys[Math.floor(Math.random() * keys.length)];
};

interface DeepSeekFetchResponse {
  content: string;
  title: string;
}

/**
 * DeepSeek Fetch API: returns one page as Markdown.
 *
 * @see https://api-docs.deepseek.com/guides/search
 */
export const deepseek: CrawlImpl = async (url) => {
  let parsedUrl: URL;

  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error(INVALID_URL_MESSAGE);
  }

  const normalizedUrl = parsedUrl.href;

  if (
    normalizedUrl.length > MAX_URL_LENGTH ||
    !['http:', 'https:'].includes(parsedUrl.protocol) ||
    !parsedUrl.host ||
    parsedUrl.username ||
    parsedUrl.password
  ) {
    throw new Error(INVALID_URL_MESSAGE);
  }

  const apiKey = pickApiKey(process.env.DEEPSEEK_API_KEY);

  let res: Response;

  try {
    res = await fetch('https://api.deepseek.com/v1/tools/fetch', {
      body: JSON.stringify({ url: normalizedUrl }),
      headers: {
        'Authorization': !apiKey ? '' : `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT),
    });
  } catch (e) {
    const error = e as Error;
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw error;
    }

    if (error.message === 'fetch failed') {
      throw new NetworkConnectionError();
    }

    throw e;
  }

  if (!res.ok) {
    if (res.status === 404) {
      throw new PageNotFoundError(res.statusText);
    }

    let responseBody = '';
    try {
      responseBody = await res.text();
    } catch {
      // The status error is still useful when the response body cannot be read.
    }

    const details = responseBody
      ? `: ${responseBody.length > 200 ? `${responseBody.slice(0, 200)}...` : responseBody}`
      : '';
    throw new Error(
      `DeepSeek request failed with status ${res.status}: ${res.statusText}${details}`,
    );
  }

  const data = (await res.json()) as DeepSeekFetchResponse;

  // Check if content is empty or too short
  if (!data.content || data.content.length < 100) {
    return;
  }

  return {
    content: data.content,
    contentType: 'text',
    length: data.content.length,
    siteName: parsedUrl.hostname,
    title: data.title || parsedUrl.hostname,
    url: normalizedUrl,
  } satisfies CrawlSuccessResult;
};
