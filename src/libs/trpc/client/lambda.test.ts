import { describe, expect, it, vi } from 'vitest';

import { CHATHUB_ACCOUNT_SCOPE_HEADER } from '@/const/auth';
import {
  CHATHUB_RPC_DIAGNOSTIC_OPERATION_HEADER,
  CHATHUB_TOOLS_DIAGNOSTIC_HEADER,
} from '@/const/tools';

import { createLambdaClient } from './lambda';
import { TOOLS_DIAGNOSTIC_CONTEXT_KEY } from './tools';
import { findRPCResponseError } from './toolsResponse';

// lightweight module-scope spies — the error link imports these lazily, and
// pulling the real UI trees into the test costs seconds and times it out
const { loginRedirectSpy, fetchErrorSpy } = vi.hoisted(() => ({
  fetchErrorSpy: vi.fn(),
  loginRedirectSpy: vi.fn(),
}));
vi.mock('@/components/Error/loginRequiredNotification', () => ({
  loginRequired: { redirect: loginRedirectSpy },
}));
vi.mock('@/components/Error/fetchErrorNotification', () => ({
  fetchErrorNotification: { error: fetchErrorSpy },
}));

const trpcResult = (value: unknown) => ({ result: { data: { json: value } } });

describe('lambda tRPC client links', () => {
  it('loads chat topics without waiting for the remote plugin catalog', async () => {
    let finishCatalog!: () => void;
    const pendingCatalog = new Promise<void>((resolve) => {
      finishCatalog = resolve;
    });
    const client = createLambdaClient({
      fetch: async (input) => {
        const path = input.toString();
        if (path.includes('market.getPluginList')) {
          expect(path).not.toContain('batch=1');
          await pendingCatalog;
          return new Response(JSON.stringify(trpcResult({ items: [] })));
        }
        expect(path).toContain('topic.getTopics');
        expect(path).toContain('batch=1');
        return new Response(JSON.stringify([trpcResult([])]));
      },
      getAuthHeaders: async () => ({}),
    });

    const catalog = client.market.getPluginList.query({});
    try {
      await expect(client.topic.getTopics.query({ containerId: 'session' })).resolves.toEqual([]);
    } finally {
      finishCatalog();
    }
    await expect(catalog).resolves.toEqual({ items: [] });
  });

  it('isolates inline compaction so Stop reaches the request signal', async () => {
    const controller = new AbortController();
    const client = createLambdaClient({
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(input.toString()).toContain('/trpc/lambda/topic.summarizeMemoryCompaction');
        expect(input.toString()).not.toContain('batch=1');
        controller.abort();
        expect(init?.signal?.aborted).toBe(true);
        return new Response(JSON.stringify(trpcResult(null)));
      }) as typeof fetch,
      getAuthHeaders: async () => ({}),
    });
    await expect(client.topic.summarizeMemoryCompaction.mutate(
      { expectedFingerprint: 'a'.repeat(64), messageCount: 3, preSend: true, topicId: 't' },
      { signal: controller.signal },
    )).resolves.toBeNull();
  });

  it('blocks account-sensitive RPCs before fetch when ownership is unverified', async () => {
    const ownershipError = new DOMException(
      'user state ownership is not initialized',
      'AbortError',
    );
    const fetchMock = vi.fn() as typeof fetch;
    const client = createLambdaClient({
      assertAccountOwnership: () => {
        throw ownershipError;
      },
      fetch: fetchMock,
      getAuthHeaders: async () => ({}),
    });

    await expect(client.apiKey.getApiKeys.query()).rejects.toMatchObject({
      message: ownershipError.message,
    });
    await expect(client.picbed.list.query()).rejects.toMatchObject({
      message: ownershipError.message,
    });
    await expect(
      client.openaiCodex.status.query({ accountScope: 'user:account-a' }),
    ).rejects.toMatchObject({
      message: ownershipError.message,
    });
    await expect(
      client.openaiCodex.startDeviceLogin.mutate({ accountScope: 'user:account-a' }),
    ).rejects.toMatchObject({
      message: ownershipError.message,
    });
    await expect(
      client.openaiCodex.pollDeviceLogin.mutate({
        accountScope: 'user:account-a',
        handoffId: 'handoff-1',
      }),
    ).rejects.toMatchObject({
      message: ownershipError.message,
    });
    await expect(
      client.openaiCodex.logout.mutate({ accountScope: 'user:account-a' }),
    ).rejects.toMatchObject({
      message: ownershipError.message,
    });
    await expect(
      client.xaiOAuth.status.query({ accountScope: 'user:account-a' }),
    ).rejects.toMatchObject({
      message: ownershipError.message,
    });
    await expect(
      client.providerUsage.get.query({ accountScope: 'user:account-a', provider: 'deepseek' }),
    ).rejects.toMatchObject({
      message: ownershipError.message,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the verified account scope with account-sensitive RPCs', async () => {
    const accountScopes: string[] = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      accountScopes.push(new Headers(init?.headers).get(CHATHUB_ACCOUNT_SCOPE_HEADER) || '');

      return new Response(JSON.stringify(trpcResult([])), {
        headers: { 'content-type': 'application/json' },
        status: 200,
      });
    }) as typeof fetch;
    const client = createLambdaClient({
      assertAccountOwnership: () => ({
        ownershipInvalidationGeneration: 7,
        scope: 'user:account-a',
      }),
      fetch: fetchMock,
      getAuthHeaders: async () => ({}),
    });

    await client.apiKey.getApiKeys.query();
    await client.picbed.list.query();
    await client.openaiCodex.status.query({ accountScope: 'user:account-a' });
    await client.openaiCodex.startDeviceLogin.mutate({ accountScope: 'user:account-a' });
    await client.openaiCodex.pollDeviceLogin.mutate({
      accountScope: 'user:account-a',
      handoffId: 'handoff-1',
    });
    await client.openaiCodex.logout.mutate({ accountScope: 'user:account-a' });
    await client.xaiOAuth.status.query({ accountScope: 'user:account-a' });
    await client.providerUsage.get.query({ accountScope: 'user:account-a', provider: 'deepseek' });
    await client.sandboxHub.listProfiles.query({ accountScope: 'user:account-a' });

    expect(accountScopes).toEqual([
      'user:account-a',
      'user:account-a',
      'user:account-a',
      'user:account-a',
      'user:account-a',
      'user:account-a',
      'user:account-a',
      'user:account-a',
      'user:account-a',
    ]);
  });

  it('allows user-state ownership bootstrap without prior verification', async () => {
    const assertAccountOwnership = vi.fn(() => ({
      ownershipInvalidationGeneration: 0,
      scope: 'user:account-a',
    }));
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify([trpcResult({ userId: 'account-a' })]), {
        headers: { 'content-type': 'application/json' },
        status: 200,
      });
    }) as typeof fetch;
    const client = createLambdaClient({
      assertAccountOwnership,
      fetch: fetchMock,
      getAuthHeaders: async () => ({}),
    });

    await client.user.getUserState.query();

    expect(assertAccountOwnership).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('isolates a correlated message update and sends its diagnostic metadata', async () => {
    const urls: string[] = [];
    const diagnosticIds: string[] = [];
    const diagnosticOperations: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(input.toString());
      diagnosticIds.push(new Headers(init?.headers).get(CHATHUB_TOOLS_DIAGNOSTIC_HEADER) || '');
      diagnosticOperations.push(
        new Headers(init?.headers).get(CHATHUB_RPC_DIAGNOSTIC_OPERATION_HEADER) || '',
      );
      return new Response(JSON.stringify(trpcResult(null)), {
        headers: { 'content-type': 'application/json' },
        status: 200,
      });
    }) as typeof fetch;
    const client = createLambdaClient({
      fetch: fetchMock,
      getAuthHeaders: async () => ({}),
    });

    await client.message.update.mutate(
      { id: 'message-id', value: { content: '{"ok":true}' } },
      {
        context: {
          diagnosticOperation: 'finalize_assistant_message',
          [TOOLS_DIAGNOSTIC_CONTEXT_KEY]: 'td_1234567890abcdef',
          showNotification: false,
        },
      },
    );

    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('/trpc/lambda/message.update');
    expect(urls[0]).not.toContain('batch=1');
    expect(diagnosticIds).toEqual(['td_1234567890abcdef']);
    expect(diagnosticOperations).toEqual(['finalize_assistant_message']);
  });

  it('classifies an HTML Lambda response without exposing its parser text or body', async () => {
    const client = createLambdaClient({
      fetch: vi.fn(
        async () =>
          new Response('<!DOCTYPE html><html><body>private proxy page</body></html>', {
            headers: {
              'content-type': 'text/html',
              'server': 'nginx',
              'x-cache': 'gateway-miss',
              'x-envoy-upstream-service-time': '321',
              'x-request-id': 'private-request-id',
            },
            status: 502,
          }),
      ) as typeof fetch,
      getAuthHeaders: async () => ({}),
    });

    const error = await client.message.update
      .mutate(
        { id: 'message-id', value: { content: '{"ok":true}' } },
        {
          context: {
            diagnosticOperation: 'finalize_assistant_message',
            [TOOLS_DIAGNOSTIC_CONTEXT_KEY]: 'td_1234567890abcdef',
            showNotification: false,
          },
        },
      )
      .catch((cause) => cause);

    expect(findRPCResponseError(error)?.details).toMatchObject({
      bodyKind: 'html',
      diagnosticId: 'td_1234567890abcdef',
      failurePhase: 'response_parse',
      htmlMarker: 'doctype',
      httpStatus: 502,
      mediaType: 'text/html',
      operation: 'finalize_assistant_message',
      reason: 'response_parse_failed',
    });
    expect(findRPCResponseError(error)?.details.gateway).toMatchObject({
      cacheStatus: 'gateway-miss',
      requestIdHash: expect.stringMatching(/^[\da-f]{16}$/),
      server: 'nginx',
      upstreamDurationMs: 321,
    });
    expect(JSON.stringify(error)).not.toContain('private proxy page');
    expect(JSON.stringify(error)).not.toContain('private-request-id');
    expect(JSON.stringify(error)).not.toContain('<!DOCTYPE');
    expect(JSON.stringify(error)).not.toContain('Unexpected token');
  });

  it.each([401, 403])(
    'suppresses the global login/fetch UI for an HTML %i when showNotification is false',
    async (status) => {
      loginRedirectSpy.mockClear();
      fetchErrorSpy.mockClear();
      const urls: string[] = [];
      const diagnosticIds: string[] = [];
      const diagnosticOperations: string[] = [];
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        urls.push(input.toString());
        diagnosticIds.push(new Headers(init?.headers).get(CHATHUB_TOOLS_DIAGNOSTIC_HEADER) || '');
        diagnosticOperations.push(
          new Headers(init?.headers).get(CHATHUB_RPC_DIAGNOSTIC_OPERATION_HEADER) || '',
        );
        return new Response('<!DOCTYPE html><html><body>gateway page</body></html>', {
          headers: { 'content-type': 'text/html' },
          status,
        });
      }) as typeof fetch;

      const client = createLambdaClient({
        fetch: fetchMock,
        getAuthHeaders: async () => ({}),
      });

      // the finalization read-back path: suppressed notifications + isolated link
      const error = await client.message.getMessageById
        .query(
          { id: 'message-id' },
          {
            context: {
              diagnosticOperation: 'finalize_assistant_message',
              [TOOLS_DIAGNOSTIC_CONTEXT_KEY]: 'td_1234567890abcdef',
              showNotification: false,
            },
          },
        )
        .catch((cause) => cause);

      // the read is DIRECTLY non-batched and carries the shared diagnostic
      // metadata — this is what keeps it off any shared batch request
      expect(urls).toHaveLength(1);
      expect(urls[0]).toContain('/trpc/lambda/message.getMessageById');
      expect(urls[0]).not.toContain('batch=1');
      expect(diagnosticIds).toEqual(['td_1234567890abcdef']);
      expect(diagnosticOperations).toEqual(['finalize_assistant_message']);

      // the caller still receives the classified failure (fail-closed), but no
      // global login modal or generic fetch notification ever fires
      expect(findRPCResponseError(error)?.details).toMatchObject({
        bodyKind: 'html',
        httpStatus: status,
      });
      expect(loginRedirectSpy).not.toHaveBeenCalled();
      expect(fetchErrorSpy).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['empty', '', 'application/json'],
    ['truncated JSON', '{"result":', 'application/json'],
    ['HTML', '<!DOCTYPE html><html><body>gateway page</body></html>', 'text/html'],
  ])('does not toast a HTTP 200 %s body', async (_label, body, contentType) => {
    fetchErrorSpy.mockClear();
    loginRedirectSpy.mockClear();
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(body, {
        headers: { 'content-type': contentType },
        status: 200,
      });
    });
    const client = createLambdaClient({
      fetch: fetchMock,
      getAuthHeaders: async () => ({}),
    });

    await expect(client.user.getUserState.query()).rejects.toBeTruthy();

    expect(fetchMock).toHaveBeenCalled();
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ cache: 'no-store' });
    expect(fetchErrorSpy).not.toHaveBeenCalled();
    expect(loginRedirectSpy).not.toHaveBeenCalled();
  });

  it('does not toast a WebKit Load failed without an abort signal', async () => {
    fetchErrorSpy.mockClear();
    loginRedirectSpy.mockClear();
    const client = createLambdaClient({
      fetch: vi.fn(async () => {
        throw new TypeError('Load failed');
      }) as typeof fetch,
      getAuthHeaders: async () => ({}),
    });

    await expect(client.user.getUserState.query()).rejects.toBeTruthy();
    expect(fetchErrorSpy).not.toHaveBeenCalled();
    expect(loginRedirectSpy).not.toHaveBeenCalled();
  });

  it('rejects a failed request even if its notification cannot render', async () => {
    fetchErrorSpy.mockImplementationOnce(() => {
      throw new Error('notification unavailable');
    });
    const client = createLambdaClient({
      fetch: async () => new Response('gateway unavailable', { status: 502 }),
      getAuthHeaders: async () => ({}),
    });

    const error = await client.user.getUserState.query().catch((reason) => reason);
    expect(findRPCResponseError(error)?.details.httpStatus).toBe(502);
  });

  it('toasts an HTTP 502 HTML body on one shared key', async () => {
    fetchErrorSpy.mockClear();
    loginRedirectSpy.mockClear();
    const client = createLambdaClient({
      fetch: vi.fn(
        async () =>
          new Response('<!DOCTYPE html><html><body>gateway page</body></html>', {
            headers: { 'content-type': 'text/html' },
            status: 502,
          }),
      ) as typeof fetch,
      getAuthHeaders: async () => ({}),
    });

    await expect(client.user.getUserState.query()).rejects.toBeTruthy();
    await expect(client.user.getUserState.query()).rejects.toBeTruthy();

    expect(fetchErrorSpy).toHaveBeenCalledTimes(2);
    expect(fetchErrorSpy.mock.calls[0]?.[0]).toMatchObject({
      key: 'lambda-fetch-error',
      status: 502,
    });
    expect(fetchErrorSpy.mock.calls[1]?.[0].key).toBe('lambda-fetch-error');
    expect(loginRedirectSpy).not.toHaveBeenCalled();
  });

  it('redirects on HTTP 401 HTML and does not toast', async () => {
    fetchErrorSpy.mockClear();
    loginRedirectSpy.mockClear();
    const client = createLambdaClient({
      fetch: vi.fn(
        async () =>
          new Response('<!DOCTYPE html><html><body>gateway page</body></html>', {
            headers: { 'content-type': 'text/html' },
            status: 401,
          }),
      ) as typeof fetch,
      getAuthHeaders: async () => ({}),
    });

    await expect(client.user.getUserState.query()).rejects.toBeTruthy();

    expect(loginRedirectSpy).toHaveBeenCalledTimes(1);
    expect(fetchErrorSpy).not.toHaveBeenCalled();
  });

  it('suppresses the toast for an HTTP 502 HTML body when showNotification is false', async () => {
    fetchErrorSpy.mockClear();
    loginRedirectSpy.mockClear();
    const client = createLambdaClient({
      fetch: vi.fn(
        async () =>
          new Response('<!DOCTYPE html><html><body>gateway page</body></html>', {
            headers: { 'content-type': 'text/html' },
            status: 502,
          }),
      ) as typeof fetch,
      getAuthHeaders: async () => ({}),
    });

    await expect(
      client.user.getUserState.query(undefined, { context: { showNotification: false } }),
    ).rejects.toBeTruthy();

    expect(fetchErrorSpy).not.toHaveBeenCalled();
    expect(loginRedirectSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['network rejection', async () => {
      throw new TypeError('Load failed');
    }],
    ['unusable HTTP 200', async () =>
      new Response('<!DOCTYPE html><html><body>gateway page</body></html>', {
        headers: { 'content-type': 'text/html' },
        status: 200,
      })],
  ] as const)('notifies once when a settings mutation hits a %s', async (_label, respond) => {
    fetchErrorSpy.mockClear();
    loginRedirectSpy.mockClear();
    const fetchMock = vi.fn<typeof fetch>(respond);
    const client = createLambdaClient({
      fetch: fetchMock,
      getAuthHeaders: async () => ({}),
    });

    await expect(
      client.user.updateSettings.mutate({ general: { themeMode: 'dark' } }),
    ).rejects.toBeTruthy();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(fetchErrorSpy).toHaveBeenCalledTimes(1);
    expect(loginRedirectSpy).not.toHaveBeenCalled();
  });

  it('stays quiet when a settings mutation sets showNotification to false', async () => {
    fetchErrorSpy.mockClear();
    loginRedirectSpy.mockClear();
    const client = createLambdaClient({
      fetch: vi.fn<typeof fetch>(async () => {
        throw new TypeError('Load failed');
      }),
      getAuthHeaders: async () => ({}),
    });

    await expect(
      client.user.updateSettings.mutate(
        { general: { themeMode: 'dark' } },
        { context: { showNotification: false } },
      ),
    ).rejects.toBeTruthy();

    expect(fetchErrorSpy).not.toHaveBeenCalled();
    expect(loginRedirectSpy).not.toHaveBeenCalled();
  });

  it.each([403, 502])(
    'notifies when HTTP %i headers arrive but the body read fails',
    async (status) => {
      fetchErrorSpy.mockClear();
      loginRedirectSpy.mockClear();
      const response = new Response('partial', { status });
      vi.spyOn(response, 'arrayBuffer').mockRejectedValue(new TypeError('terminated'));
      const client = createLambdaClient({
        fetch: vi.fn<typeof fetch>(async () => response),
        getAuthHeaders: async () => ({}),
      });

      await expect(client.user.getUserState.query()).rejects.toBeTruthy();

      expect(fetchErrorSpy).toHaveBeenCalledTimes(1);
      expect(fetchErrorSpy).toHaveBeenCalledWith(expect.objectContaining({ status }));
      expect(loginRedirectSpy).not.toHaveBeenCalled();
    },
  );

  it('stays quiet when an HTTP 200 body read fails on a query', async () => {
    fetchErrorSpy.mockClear();
    loginRedirectSpy.mockClear();
    const response = new Response('partial', { status: 200 });
    vi.spyOn(response, 'arrayBuffer').mockRejectedValue(new TypeError('terminated'));
    const client = createLambdaClient({
      fetch: vi.fn<typeof fetch>(async () => response),
      getAuthHeaders: async () => ({}),
    });

    await expect(client.user.getUserState.query()).rejects.toBeTruthy();

    expect(fetchErrorSpy).not.toHaveBeenCalled();
    expect(loginRedirectSpy).not.toHaveBeenCalled();
  });

  it('redirects when HTTP 401 headers arrive but the body read fails', async () => {
    fetchErrorSpy.mockClear();
    loginRedirectSpy.mockClear();
    // The HTML 401 case above already armed the redirect debounce.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
    const response = new Response('partial', { status: 401 });
    vi.spyOn(response, 'arrayBuffer').mockRejectedValue(new TypeError('terminated'));
    const client = createLambdaClient({
      fetch: vi.fn<typeof fetch>(async () => response),
      getAuthHeaders: async () => ({}),
    });

    await expect(client.user.getUserState.query()).rejects.toBeTruthy();

    expect(loginRedirectSpy).toHaveBeenCalledTimes(1);
    expect(fetchErrorSpy).not.toHaveBeenCalled();
    vi.mocked(Date.now).mockRestore();
  });
});
