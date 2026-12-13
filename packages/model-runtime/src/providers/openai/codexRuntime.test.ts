// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OPENAI_CODEX_AUTH_MODE } from './codexConstants';
import { LobeOpenAI } from './index';

const setupCodexChat = () => {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
    new Response('data: {"type":"response.completed","response":{"status":"completed"}}\n\n', {
      status: 200,
    }),
  );
  vi.stubGlobal('fetch', fetchMock);

  const runtime = new LobeOpenAI({
    accountId: 'acct_1',
    apiKey: 'codex-access',
    authMode: OPENAI_CODEX_AUTH_MODE,
  });

  return { fetchMock, runtime };
};

describe('LobeOpenAI Codex branch', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts chat to the Codex responses endpoint when authMode is set', async () => {
    const { fetchMock, runtime } = setupCodexChat();
    const response = await runtime.chat({
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gpt-5.4',
    });

    expect(response).toBeInstanceOf(Response);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://chatgpt.com/backend-api/codex/responses',
      expect.objectContaining({
        method: 'POST',
      }),
    );
    const init = fetchMock.mock.calls[0][1]!;
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer codex-access');
    expect(headers['chatgpt-account-id']).toBe('acct_1');
    expect(headers.originator).toBe('chathub');
    const body = JSON.parse(String(init.body));
    expect(body).not.toHaveProperty('tools');
    expect(body).toMatchObject({
      model: 'gpt-5.4',
      store: false,
      stream: true,
    });
  });

  const searchTool = { external_web_access: true, type: 'web_search' };
  const tavily = { function: { name: 'tavily_search' }, type: 'function' } as const;
  const tavilyTool = { name: 'tavily_search', strict: false, type: 'function' };

  it.each([
    { enabledSearch: true, expected: [searchTool], tools: undefined },
    { enabledSearch: true, expected: [tavilyTool, searchTool], tools: [tavily] },
    { enabledSearch: false, expected: [tavilyTool], tools: [tavily] },
  ])(
    'sends the selected Codex tools for enabledSearch=$enabledSearch and tools=$tools',
    async ({ enabledSearch, expected, tools }) => {
      const { fetchMock, runtime } = setupCodexChat();
      const response = await runtime.chat({
        enabledSearch,
        messages: [{ content: 'Search the web', role: 'user' }],
        model: 'gpt-5.6-sol',
        tools,
      });
      await response.text();

      const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
      expect(body.tools).toEqual(expected);
      expect(body).not.toHaveProperty('enabledSearch');
    },
  );
});
