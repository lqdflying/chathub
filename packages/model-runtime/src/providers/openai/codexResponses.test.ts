// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readStreamChunk } from '../../core/streams/utils';
import type { OpenAIChatMessage } from '../../types';
import { OPENAI_CODEX_DEBUG_NAMESPACE } from './codexDebug';
import {
  buildCodexResponsesHeaders,
  buildCodexResponsesPayload,
  buildCodexResponsesUrl,
  chatWithCodexResponses,
  parseCodexResponsesSse,
} from './codexResponses';

const sseFrame = (event: object) => `data: ${JSON.stringify(event)}\n\n`;
const createdFrame = sseFrame({
  response: { id: 'resp_created', status: 'in_progress' },
  type: 'response.created',
});

const readChatStreamSettled = (logs: ReturnType<typeof vi.spyOn>) => {
  const settled = logs.mock.calls.filter(
    ([prefix]) => prefix === `[${OPENAI_CODEX_DEBUG_NAMESPACE}:chat_stream_settled]`,
  );
  expect(settled).toHaveLength(1);
  return JSON.parse(settled[0][1] as string);
};

describe('codexResponses', () => {
  it('builds the Codex responses URL and ChatHub attribution headers', () => {
    expect(buildCodexResponsesUrl()).toBe('https://chatgpt.com/backend-api/codex/responses');
    expect(
      buildCodexResponsesHeaders({
        accessToken: 'tok',
        accountId: 'acct_1',
        requestId: 'req-1',
      }),
    ).toMatchObject({
      Authorization: 'Bearer tok',
      'OpenAI-Beta': 'responses=experimental',
      'User-Agent': 'ChatHub',
      accept: 'text/event-stream',
      'chatgpt-account-id': 'acct_1',
      originator: 'chathub',
      session_id: 'req-1',
    });
  });

  it('moves system text into instructions and keeps store:false streaming', async () => {
    const body = await buildCodexResponsesPayload({
      messages: [
        { content: 'Be brief.', role: 'system' },
        { content: 'Hello', role: 'user' },
      ],
      model: 'gpt-5.4',
      reasoning_effort: 'medium',
      tools: [
        {
          function: { name: 'lookup', parameters: { type: 'object' } },
          type: 'function',
        },
      ],
      verbosity: 'low',
    } as any);

    expect(body).toMatchObject({
      include: ['reasoning.encrypted_content'],
      instructions: 'Be brief.',
      model: 'gpt-5.4',
      reasoning: { effort: 'medium' },
      store: false,
      stream: true,
      text: { verbosity: 'low' },
    });
    expect(body).not.toHaveProperty('prompt_cache_key');
    expect(body.tools?.[0]).toMatchObject({ name: 'lookup', strict: false });
    expect(JSON.stringify(body.input)).toContain('Hello');
    expect(JSON.stringify(body.input)).not.toContain('Be brief.');
  });

  it.each(['gpt-6.3-astra', 'gpt-6.3-astra-2026-12-11'])(
    'keeps the %s developer prefix intact across a tool continuation',
    async (model) => {
      const messages: OpenAIChatMessage[] = [
        { content: 'Be brief.', role: 'system' },
        { content: [{ text: 'Use lookup.', type: 'text' }], role: 'developer' },
        { content: 'Hello', role: 'user' },
      ];
      const first = await buildCodexResponsesPayload({ messages, model });
      const next = await buildCodexResponsesPayload({
        messages: [
          ...messages,
          {
            content: '',
            role: 'assistant',
            tool_calls: [
              { function: { arguments: '{}', name: 'lookup' }, id: 'a', type: 'function' },
            ],
          },
          { content: 'Found', role: 'tool', tool_call_id: 'a' },
        ],
        model,
      });

      expect(first).not.toHaveProperty('instructions');
      expect(next).not.toHaveProperty('instructions');
      expect(first.input).toEqual([
        { content: 'Be brief.\n\nUse lookup.', role: 'developer' },
        { content: 'Hello', role: 'user' },
      ]);
      expect(next.input).toEqual([
        ...first.input,
        { arguments: '{}', call_id: 'a', name: 'lookup', type: 'function_call' },
        { call_id: 'a', output: 'Found', type: 'function_call_output' },
      ]);
    },
  );

  it('parses Codex SSE fixtures into JSON events', async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            'event: response.created\ndata: {"type":"response.created","id":"resp_1"}\n\ndata: [DONE]\n\n',
          ),
        );
        controller.close();
      },
    });

    const events = [];
    for await (const event of parseCodexResponsesSse(new Response(stream))) {
      events.push(event);
    }

    expect(events).toEqual([{ id: 'resp_1', type: 'response.created' }]);
  });

  it('forwards stream lifecycle callbacks on a completed Codex response', async () => {
    const callbacks = {
      onCancel: vi.fn(),
      onCompletion: vi.fn(),
      onFinal: vi.fn(),
      onStart: vi.fn(),
    };
    const sse =
      'data: {"type":"response.output_text.delta","delta":"Hi"}\n\n' +
      'data: {"type":"response.completed","response":{"id":"resp_1","status":"completed","usage":{"input_tokens":3,"output_tokens":1,"total_tokens":4}}}\n\n';

    const response = await chatWithCodexResponses({
      accessToken: 'tok',
      accountId: 'acct_1',
      fetchFn: vi.fn().mockResolvedValue(new Response(sse, { status: 200 })),
      options: { callback: callbacks },
      payload: { messages: [{ content: 'Hello', role: 'user' }], model: 'gpt-5.4' } as any,
    });

    expect(response.body).toBeTruthy();
    await readStreamChunk(response.body!);

    expect(callbacks.onStart).toHaveBeenCalledTimes(1);
    expect(callbacks.onCompletion).toHaveBeenCalledTimes(1);
    expect(callbacks.onFinal).toHaveBeenCalledTimes(1);
    expect(callbacks.onCancel).not.toHaveBeenCalled();
  });

  it('sends only the trusted key and correlates Codex cache usage with the request', async () => {
    const emit = vi.fn();
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(
        sseFrame({
          response: {
            id: 'resp_cached',
            status: 'completed',
            usage: {
              input_tokens: 2048,
              input_tokens_details: { cached_tokens: 1024 },
              output_tokens: 1,
              total_tokens: 2049,
            },
          },
          type: 'response.completed',
        }),
      ),
    );
    const response = await chatWithCodexResponses({
      accessToken: 'tok',
      accountId: 'acct_1',
      fetchFn,
      options: {
        cacheDiagnostics: {
          emit,
          fingerprint: (scope) => scope + '-hash',
          provider: 'openai',
          runtimeFamily: 'openai',
        },
        trustedPromptCacheKey: 'trusted-topic',
      },
      payload: {
        messages: [{ content: 'private prompt', role: 'user' }],
        model: 'gpt-6.3-astra',
        prompt_cache_key: 'untrusted',
      } as any,
    });
    await readStreamChunk(response.body!);

    const init = fetchFn.mock.calls[0][1];
    const body = JSON.parse(init.body);
    expect(body.prompt_cache_key).toBe('trusted-topic');
    expect(body).not.toHaveProperty('instructions');
    expect(body.input).toEqual([
      { content: 'You are a helpful assistant.', role: 'developer' },
      { content: 'private prompt', role: 'user' },
    ]);
    expect(init.headers.session_id).toBe('trusted-topic');
    expect(emit.mock.calls.map(([event]) => event)).toMatchObject([
      {
        cachePolicy: { promptCacheKey: true, sessionAffinity: true },
        inputItemCount: 2,
        requestHash: 'request-hash',
        type: 'request',
      },
      {
        cacheStatus: 'mixed',
        requestHash: 'request-hash',
        type: 'usage',
        usage: { inputCachedTokens: 1024, totalInputTokens: 2048 },
      },
    ]);
    expect(JSON.stringify(emit.mock.calls)).not.toMatch(/private prompt|trusted-topic/);
  });

  it('invokes onCancel once when the consumer cancels the stream', async () => {
    const callbacks = {
      onCancel: vi.fn(),
      onCompletion: vi.fn(),
      onFinal: vi.fn(),
      onStart: vi.fn(),
    };
    const stream = new ReadableStream({
      start() {
        // Stay open until the consumer cancels.
      },
    });

    const response = await chatWithCodexResponses({
      accessToken: 'tok',
      accountId: 'acct_1',
      fetchFn: vi.fn().mockResolvedValue(new Response(stream, { status: 200 })),
      options: { callback: callbacks },
      payload: { messages: [{ content: 'Hello', role: 'user' }], model: 'gpt-5.4' } as any,
    });

    await response.body?.cancel('user_stop');
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1);
    expect(callbacks.onCompletion).not.toHaveBeenCalled();
  });

  describe('CHATHUB_OPENAI_CODEX_DEBUG stream outcomes', () => {
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    });

    const consumeDebugStream = async (body: BodyInit | null, callbacks = {}) => {
      vi.stubEnv('CHATHUB_OPENAI_CODEX_DEBUG', '1');
      const logs = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const response = await chatWithCodexResponses({
        accessToken: 'tok',
        accountId: 'acct_1',
        fetchFn: vi.fn().mockResolvedValue(
          new Response(body, { headers: { 'content-type': 'text/event-stream' }, status: 200 }),
        ),
        options: { callback: callbacks },
        payload: { messages: [{ content: 'Hello', role: 'user' }], model: 'gpt-5.4' } as any,
      });
      return { logs, response };
    };

    it('measures Codex search actions and first text without logging the payload', async () => {
      vi.stubEnv('CHATHUB_OPENAI_CODEX_DEBUG', '1');
      const logs = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
      const requestHash = 'a'.repeat(32);
      const search = {
        action: { queries: ['private query'], type: 'search' },
        id: 'private-call',
        status: 'completed',
        type: 'web_search_call',
      };
      const events = [
        { item_id: search.id, type: 'response.web_search_call.completed' },
        { item: search, output_index: 0, type: 'response.output_item.done' },
        { delta: 'private text', type: 'response.output_text.delta' },
        {
          response: {
            id: 'private-response',
            output: [
              search,
              { ...search, action: { type: 'open_page', url: 'https://private.test' }, id: 'p' },
              { ...search, action: { type: 'find_in_page' }, id: 'f' },
              { ...search, id: 'failed', status: 'failed' },
            ],
            status: 'completed',
            usage: {
              input_tokens: 64,
              output_tokens: 9,
              output_tokens_details: { reasoning_tokens: 7 },
              total_tokens: 73,
            },
          },
          type: 'response.completed',
        },
      ];
      let stream!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller;
          controller.enqueue(new TextEncoder().encode(createdFrame));
        },
      });
      const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response(body));
      const response = await chatWithCodexResponses({
        accessToken: 'private-token',
        accountId: 'private-account',
        fetchFn,
        options: {
          cacheDiagnostics: {
            emit: vi.fn(),
            fingerprint: () => requestHash,
            provider: 'openai',
            runtimeFamily: 'openai',
          },
        },
        payload: {
          enabledSearch: true,
          messages: [{ content: 'private 你好', role: 'user' }],
          model: 'gpt-6.3-astra',
        },
      });
      clock.mockReturnValue(1123);
      stream.enqueue(new TextEncoder().encode(events.map(sseFrame).join('')));
      stream.close();
      expect(await response.text()).toContain('private text');
      const request = logs.mock.calls.find(
        ([prefix]) => prefix === `[${OPENAI_CODEX_DEBUG_NAMESPACE}:chat_request_started]`,
      );
      expect(JSON.parse(request![1] as string)).toMatchObject({
        requestBytes: Buffer.byteLength(fetchFn.mock.calls[0][1]!.body as string),
        requestHash,
        webSearchEnabled: true,
      });
      expect(readChatStreamSettled(logs)).toMatchObject({
        findInPageCount: 1,
        firstTextMs: 123,
        openPageCount: 1,
        outcome: 'ok',
        reasoningTokens: 7,
        requestHash,
        searchCount: 1,
        webSearchCallCount: 3,
      });
      expect(JSON.stringify(logs.mock.calls)).not.toContain('private');
    });

    it('logs ok only after a completed Responses lifecycle', async () => {
      const onCompletion = vi.fn();
      const onError = vi.fn();
      const { logs, response } = await consumeDebugStream(
        sseFrame({
          response: { id: 'resp_1', status: 'completed' },
          type: 'response.completed',
        }),
        { onCompletion, onError },
      );

      await response.text();
      expect(onCompletion).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalled();
      const settled = readChatStreamSettled(logs);
      expect(settled).toMatchObject({
        outcome: 'ok',
        sseEventCount: 1,
        webSearchCallCount: 0,
      });
      expect(settled).not.toHaveProperty('firstTextMs');
      expect(settled).not.toHaveProperty('reasoningTokens');
      expect(settled).not.toHaveProperty('requestHash');
    });

    it.each([
      {
        body: sseFrame({
          response: { error: { code: 'quota_exceeded', message: 'test failure' } },
          type: 'response.failed',
        }),
        expected: { outcome: 'failed', reason: 'response_failed', sseEventCount: 1 },
        name: 'failed',
      },
      {
        body: sseFrame({
          response: { incomplete_details: { reason: 'max_output_tokens' } },
          type: 'response.incomplete',
        }),
        expected: { outcome: 'incomplete', reason: 'max_output_tokens', sseEventCount: 1 },
        name: 'incomplete',
      },
      {
        body: createdFrame,
        expected: { outcome: 'unexpected_end', reason: 'missing_terminal_event', sseEventCount: 1 },
        name: 'missing terminal',
      },
      {
        body: `${createdFrame}data: invalid-json\n\n`,
        expected: { outcome: 'parse_error', reason: 'invalid_json', sseEventCount: 1 },
        name: 'invalid JSON',
      },
      {
        body: '',
        expected: { outcome: 'empty', sseEventCount: 0 },
        name: 'zero events',
      },
    ])('logs $name from the Responses terminal, not event count', async ({ body, expected }) => {
      const onCompletion = vi.fn();
      const onError = vi.fn();
      const { logs, response } = await consumeDebugStream(body, { onCompletion, onError });
      const output = await response.text();

      expect(output).toContain('event: error');
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onCompletion).not.toHaveBeenCalled();
      expect(readChatStreamSettled(logs)).toMatchObject(expected);
    });

    it('logs cancelled once when the consumer cancels the stream', async () => {
      const onCancel = vi.fn();
      const onCompletion = vi.fn();
      const { logs, response } = await consumeDebugStream(
        new ReadableStream({
          start() {
            // Stay open until the consumer cancels.
          },
        }),
        { onCancel, onCompletion },
      );

      await response.body?.cancel('user_stop');
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(onCompletion).not.toHaveBeenCalled();
      expect(readChatStreamSettled(logs)).toMatchObject({ outcome: 'cancelled' });
    });
  });
});
