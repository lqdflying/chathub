// @vitest-environment node
import { Mock, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LobeOpenAICompatibleAI } from './index';

vi.spyOn(console, 'error').mockImplementation(() => {});

describe('LobeOpenAICompatibleAI', () => {
  let instance: InstanceType<typeof LobeOpenAICompatibleAI>;
  let originalCacheDebug: string | undefined;
  let originalResponsesDebug: string | undefined;

  beforeEach(() => {
    originalCacheDebug = process.env.DEBUG_OPENAICOMPATIBLE_CACHE;
    originalResponsesDebug = process.env.DEBUG_OPENAICOMPATIBLE_RESPONSES;
    instance = new LobeOpenAICompatibleAI({
      apiKey: 'test',
      baseURL: 'https://gateway.example.com/v1',
    });

    vi.spyOn(instance['client'].chat.completions, 'create').mockImplementation(
      async () =>
        (async function* () {
          yield {
            choices: [{ delta: { content: 'ok' }, finish_reason: 'stop', index: 0 }],
            created: 1,
            id: 'compat',
            model: 'gpt-5.5',
            object: 'chat.completion.chunk',
          };
        })() as any,
    );
    vi.spyOn(instance['client'].responses, 'create').mockResolvedValue(
      new ReadableStream() as any,
    );
  });

  afterEach(() => {
    vi.clearAllMocks();
    if (originalCacheDebug === undefined) delete process.env.DEBUG_OPENAICOMPATIBLE_CACHE;
    else process.env.DEBUG_OPENAICOMPATIBLE_CACHE = originalCacheDebug;
    if (originalResponsesDebug === undefined) delete process.env.DEBUG_OPENAICOMPATIBLE_RESPONSES;
    else process.env.DEBUG_OPENAICOMPATIBLE_RESPONSES = originalResponsesDebug;
  });

  const consumeChat = async (payload: any) => {
    const response = await instance.chat(payload);
    await response.text();
    return response;
  };

  it('uses Chat Completions by default', async () => {
    await consumeChat({
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gpt-5.5',
    });

    expect(instance['client'].chat.completions.create).toHaveBeenCalled();
    expect(instance['client'].responses.create).not.toHaveBeenCalled();

    const createCall = (instance['client'].chat.completions.create as Mock).mock.calls[0][0];
    expect(createCall).toMatchObject({
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gpt-5.5',
      stream: true,
    });
    expect(createCall).not.toHaveProperty('apiMode');
  });

  it('keeps gpt-6-astra function tools on Chat Completions by default', async () => {
    const completionsCreate = vi
      .spyOn(instance['client'].chat.completions, 'create')
      .mockImplementation(async () =>
        (async function* () {
          yield {
            choices: [{ delta: { content: 'ok' }, finish_reason: null, index: 0 }],
            created: 1,
            id: 'compat',
            model: 'gpt-6-astra',
            object: 'chat.completion.chunk',
          };
          yield {
            choices: [{ delta: {}, finish_reason: 'stop', index: 0 }],
            created: 1,
            id: 'compat',
            model: 'gpt-6-astra',
            object: 'chat.completion.chunk',
          };
        })() as any,
      );
    const responsesCreate = vi.spyOn(instance['client'].responses, 'create');

    const response = await instance.chat({
      messages: [{ content: 'Check the weather with get_weather.', role: 'user' }],
      model: 'gpt-6-astra',
      reasoning_effort: 'high',
      tools: [
        {
          function: {
            description: 'Get weather',
            name: 'get_weather',
            parameters: { type: 'object', properties: {} },
          },
          type: 'function',
        },
      ],
    });
    await response.text();

    expect(completionsCreate).toHaveBeenCalledTimes(1);
    expect(responsesCreate).not.toHaveBeenCalled();
    expect(completionsCreate.mock.calls[0][0]).toMatchObject({
      model: 'gpt-6-astra',
      reasoning_effort: 'high',
    });
    expect(completionsCreate.mock.calls[0][0]).not.toHaveProperty('apiMode');
  });

  it('sends gpt-6-astra function tools to Responses only when apiMode is responses', async () => {
    const responsesCreate = vi
      .spyOn(instance['client'].responses, 'create')
      .mockImplementation(async () =>
        (async function* () {
          yield {
            response: { id: 'compat', output: [], status: 'in_progress' },
            type: 'response.created',
          };
          yield { delta: 'ok', type: 'response.output_text.delta' };
          yield {
            response: { id: 'compat', output: [], status: 'completed' },
            type: 'response.completed',
          };
        })() as any,
      );
    const completionsCreate = vi.spyOn(instance['client'].chat.completions, 'create');

    const response = await instance.chat({
      apiMode: 'responses',
      messages: [{ content: 'Check the weather with get_weather.', role: 'user' }],
      model: 'gpt-6-astra',
      reasoning_effort: 'high',
      tools: [
        {
          function: {
            description: 'Get weather',
            name: 'get_weather',
            parameters: { type: 'object', properties: {} },
          },
          type: 'function',
        },
      ],
    });
    await response.text();

    expect(responsesCreate).toHaveBeenCalledTimes(1);
    expect(completionsCreate).not.toHaveBeenCalled();
    expect(responsesCreate.mock.calls[0][0]).toMatchObject({
      model: 'gpt-6-astra',
      reasoning: expect.objectContaining({ effort: 'high' }),
    });
    expect(responsesCreate.mock.calls[0][0]).not.toHaveProperty('apiMode');
  });

  it('keeps gpt-6-astra generateObject supervisor tools on Chat Completions by default', async () => {
    const completionsCreate = vi
      .spyOn(instance['client'].chat.completions, 'create')
      .mockResolvedValue({
        choices: [
          {
            message: {
              tool_calls: [
                {
                  function: { arguments: '{}', name: 'wait_for_user_input' },
                  id: 'pause',
                  type: 'function',
                },
              ],
            },
          },
        ],
      } as any);
    const responsesCreate = vi.spyOn(instance['client'].responses, 'create');

    const result = await instance.generateObject({
      messages: [{ content: 'Choose the next speaker.', role: 'user' }],
      model: 'gpt-6-astra',
      tools: [
        {
          function: { name: 'trigger_agent', parameters: { type: 'object', properties: {} } },
          type: 'function',
        },
        {
          function: { name: 'wait_for_user_input', parameters: { type: 'object', properties: {} } },
          type: 'function',
        },
      ],
    });

    expect(completionsCreate).toHaveBeenCalledTimes(1);
    expect(responsesCreate).not.toHaveBeenCalled();
    expect(result).toEqual([{ arguments: {}, name: 'wait_for_user_input' }]);
    expect(completionsCreate.mock.calls[0][0]).toMatchObject({
      model: 'gpt-6-astra',
      tool_choice: 'required',
    });
  });

  it.each([
    ['gpt-6.2-astra', 'developer'],
    ['gpt-6.3-astra', 'developer'],
    ['gpt-6.1-sol', 'system'],
  ])(
    'sends the %s generateObject Chat Completions system prompt with role %s',
    async (model, systemRole) => {
      const completionsCreate = vi
        .spyOn(instance['client'].chat.completions, 'create')
        .mockResolvedValue({
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    function: { arguments: '{}', name: 'wait_for_user_input' },
                    id: 'pause',
                    type: 'function',
                  },
                ],
              },
            },
          ],
        } as any);

      await instance.generateObject({
        messages: [
          { content: 'You supervise the group.', role: 'system' },
          { content: 'Choose the next speaker.', role: 'user' },
        ],
        model,
        tools: [
          {
            function: { name: 'wait_for_user_input', parameters: { type: 'object', properties: {} } },
            type: 'function',
          },
        ],
      });

      expect(completionsCreate.mock.calls[0][0].messages).toEqual([
        { content: 'You supervise the group.', role: systemRole },
        { content: 'Choose the next speaker.', role: 'user' },
      ]);
    },
  );

  it('sends gpt-6-astra generateObject supervisor tools to Responses when responseApi is true', async () => {
    const responsesCreate = vi.spyOn(instance['client'].responses, 'create').mockResolvedValue({
      output: [
        {
          arguments: '{}',
          name: 'wait_for_user_input',
          type: 'function_call',
        },
      ],
    } as any);
    const completionsCreate = vi.spyOn(instance['client'].chat.completions, 'create');

    const result = await instance.generateObject({
      messages: [{ content: 'Choose the next speaker.', role: 'user' }],
      model: 'gpt-6-astra',
      responseApi: true,
      tools: [
        {
          function: { name: 'trigger_agent', parameters: { type: 'object', properties: {} } },
          type: 'function',
        },
        {
          function: { name: 'wait_for_user_input', parameters: { type: 'object', properties: {} } },
          type: 'function',
        },
      ],
    });

    expect(responsesCreate).toHaveBeenCalledTimes(1);
    expect(completionsCreate).not.toHaveBeenCalled();
    expect(result).toEqual([{ arguments: {}, name: 'wait_for_user_input' }]);
    expect(responsesCreate.mock.calls[0][0]).toMatchObject({
      model: 'gpt-6-astra',
      tool_choice: 'required',
    });
  });

  it('strips explicit Chat Completions mode from provider payload', async () => {
    await consumeChat({
      apiMode: 'chatCompletion',
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gpt-5.5',
    });

    expect(instance['client'].chat.completions.create).toHaveBeenCalled();

    const createCall = (instance['client'].chat.completions.create as Mock).mock.calls[0][0];
    expect(createCall).not.toHaveProperty('apiMode');
  });

  it('keeps tool cache diagnostics available to the factory without sending them upstream', async () => {
    process.env.DEBUG_OPENAICOMPATIBLE_CACHE = '1';
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const debugToolCache = {
      cachePolicy: {
        responsePromptCacheKey: 'derived',
        responseSessionHeader: true,
        responseStateMode: 'provider',
        responseStore: 'true',
      },
      inputItemCount: 2,
      toolCallCount: 1,
      toolCallSetHash: '0123456789abcdef',
      toolResults: [],
    };

    await consumeChat({
      debugToolCache,
      messages: [{ content: 'Continue after the tool result.', role: 'user' }],
      model: 'gpt-5.5',
    } as any);

    const createCall = (instance['client'].chat.completions.create as Mock).mock.calls[0][0];
    const debugEvent = consoleLogSpy.mock.calls.find(
      ([prefix]) => prefix === '[openai-compatible-cache-debug:request]',
    );
    const debugRecord = JSON.parse(debugEvent?.[1]);

    expect(createCall).not.toHaveProperty('debugToolCache');
    expect(debugRecord.toolCache).toMatchObject({
      cachePolicy: {
        chatPromptCacheKey: false,
        chatSessionHeader: false,
      },
      inputItemCount: 1,
      toolCallCount: 1,
      toolCallSetHash: '0123456789abcdef',
    });
    expect(debugRecord.toolCache.cachePolicy).not.toHaveProperty('responsePromptCacheKey');
    expect(debugRecord.toolCache.cachePolicy).not.toHaveProperty('responseSessionHeader');
    expect(debugRecord.toolCache.cachePolicy).not.toHaveProperty('responseStateMode');
    expect(debugRecord.toolCache.cachePolicy).not.toHaveProperty('responseStore');
    consoleLogSpy.mockRestore();
  });

  it('sends prompt-key-store Chat Completions cache hints upstream', async () => {
    await consumeChat({
      messages: [
        { content: 'Keep the response brief.', role: 'system' },
        { content: 'Hello', role: 'user' },
      ],
      model: 'gpt-5.5',
      openAICompatCache: {
        chat: {
          promptCacheKey: true,
          sessionHeader: false,
        },
        preset: 'prompt-key-store',
        responses: {
          promptCacheKey: 'derived',
          sessionHeader: false,
          store: 'true',
        },
      },
    });

    expect(instance['client'].chat.completions.create).toHaveBeenCalled();

    const createCall = (instance['client'].chat.completions.create as Mock).mock.calls[0][0];
    const createOptions = (instance['client'].chat.completions.create as Mock).mock.calls[0][1];

    expect(createCall.prompt_cache_key).toMatch(/^compat_cc_[a-f0-9]{32}$/);
    expect(createCall).not.toHaveProperty('openAICompatCache');
    expect(createOptions.headers).not.toHaveProperty('Session_id');
  });

  it('uses Responses API when apiMode is responses', async () => {
    await instance.chat({
      apiMode: 'responses',
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gpt-5.5',
    });

    expect(instance['client'].responses.create).toHaveBeenCalled();
    expect(instance['client'].chat.completions.create).not.toHaveBeenCalled();

    const createCall = (instance['client'].responses.create as Mock).mock.calls[0][0];
    expect(createCall).toMatchObject({
      model: 'gpt-5.5',
      stream: true,
    });
    expect(createCall).not.toHaveProperty('apiMode');
    expect(createCall).not.toHaveProperty('store');
    expect(createCall.input).toEqual([{ content: 'Hello', role: 'user' }]);
  });

  it('strips Chat Completions sampling fields from compatible Responses bodies', async () => {
    await instance.chat({
      apiMode: 'responses',
      frequency_penalty: 0.5,
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gpt-5.5',
      presence_penalty: 0.3,
      temperature: 0.7,
      top_p: 0.9,
    });

    const createCall = (instance['client'].responses.create as Mock).mock.calls[0][0];
    expect(createCall).not.toHaveProperty('temperature');
    expect(createCall).not.toHaveProperty('top_p');
    expect(createCall).not.toHaveProperty('frequency_penalty');
    expect(createCall).not.toHaveProperty('presence_penalty');
  });

  it.each(['gpt-6.1-sol', 'gpt-6.2-astra', 'gpt-6.3-astra'])(
    'keeps %s function tools on Chat Completions by default',
    async (model) => {
      const completionsCreate = vi
        .spyOn(instance['client'].chat.completions, 'create')
        .mockImplementation(async () =>
          (async function* () {
            yield {
              choices: [{ delta: { content: 'ok' }, finish_reason: null, index: 0 }],
              created: 1,
              id: 'compat',
              model,
              object: 'chat.completion.chunk',
            };
            yield {
              choices: [{ delta: {}, finish_reason: 'stop', index: 0 }],
              created: 1,
              id: 'compat',
              model,
              object: 'chat.completion.chunk',
            };
          })() as any,
        );
      const responsesCreate = vi.spyOn(instance['client'].responses, 'create');

      const response = await instance.chat({
        messages: [{ content: 'Check the weather with get_weather.', role: 'user' }],
        model,
        reasoning_effort: 'xhigh',
        tools: [
          {
            function: {
              description: 'Get weather',
              name: 'get_weather',
              parameters: { type: 'object', properties: {} },
            },
            type: 'function',
          },
        ],
      });
      await response.text();

      expect(completionsCreate).toHaveBeenCalledTimes(1);
      expect(responsesCreate).not.toHaveBeenCalled();
      expect(completionsCreate.mock.calls[0][0]).toMatchObject({
        model,
        reasoning_effort: 'xhigh',
      });
      expect(completionsCreate.mock.calls[0][0]).not.toHaveProperty('apiMode');
    },
  );

  it.each([
    'gpt-6-astra',
    'gpt-6.1-sol',
    'gpt-6.2-astra',
    'gpt-6.2-astra-2026-11-17',
    'gpt-6.3-astra',
    'gpt-6.3-astra-2026-12-11',
  ])(
    'strips %s Chat Completions temperature and top_p',
    async (model) => {
      await consumeChat({
        frequency_penalty: 0.5,
        messages: [{ content: 'Hello', role: 'user' }],
        model,
        presence_penalty: 0.3,
        temperature: 0.7,
        top_p: 0.9,
      });

      const createCall = (instance['client'].chat.completions.create as Mock).mock.calls[0][0];
      expect(createCall).not.toHaveProperty('temperature');
      expect(createCall).not.toHaveProperty('top_p');
      expect(createCall).not.toHaveProperty('frequency_penalty');
      expect(createCall).not.toHaveProperty('presence_penalty');
      expect(createCall).toMatchObject({ model });
    },
  );

  it.each([
    ['gpt-6.2-astra', 'developer'],
    ['gpt-6.2-astra-2026-11-17', 'developer'],
    ['gpt-6.3-astra', 'developer'],
    ['gpt-6.3-astra-2026-12-11', 'developer'],
    ['gpt-6.1-sol', 'system'],
  ])('sends the %s Chat Completions system prompt with role %s', async (model, systemRole) => {
    await consumeChat({
      messages: [
        { content: 'Keep the response brief.', role: 'system' },
        { content: 'Hello', role: 'user' },
      ],
      model,
    });

    const createCall = (instance['client'].chat.completions.create as Mock).mock.calls[0][0];
    expect(createCall.messages).toEqual([
      { content: 'Keep the response brief.', role: systemRole },
      { content: 'Hello', role: 'user' },
    ]);
  });

  it('keeps Responses tool cache diagnostics available to the factory without sending them upstream', async () => {
    process.env.DEBUG_OPENAICOMPATIBLE_CACHE = '1';
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const debugToolCache = {
      cachePolicy: {
        chatPromptCacheKey: true,
        chatSessionHeader: true,
      },
      inputItemCount: 2,
      toolCallCount: 1,
      toolCallSetHash: '0123456789abcdef',
      toolResults: [],
    };

    await instance.chat({
      apiMode: 'responses',
      debugToolCache,
      messages: [{ content: 'Continue after the tool result.', role: 'user' }],
      model: 'gpt-5.5',
    } as any);

    const createCall = (instance['client'].responses.create as Mock).mock.calls[0][0];
    const debugEvent = consoleLogSpy.mock.calls.find(
      ([prefix]) => prefix === '[openai-compatible-cache-debug:request]',
    );
    const debugRecord = JSON.parse(debugEvent?.[1]);

    expect(createCall).not.toHaveProperty('debugToolCache');
    expect(debugRecord.toolCache).toMatchObject({
      cachePolicy: {
        responsePromptCacheKey: 'off',
        responseSessionHeader: false,
        responseStateMode: 'stateless',
        responseStore: 'default',
      },
      inputItemCount: 1,
      toolCallCount: 1,
      toolCallSetHash: '0123456789abcdef',
    });
    expect(debugRecord.toolCache.cachePolicy).not.toHaveProperty('chatPromptCacheKey');
    expect(debugRecord.toolCache.cachePolicy).not.toHaveProperty('chatSessionHeader');
    consoleLogSpy.mockRestore();
  });

  it('sends prompt-key-store Responses cache hints and omits extra parameter fields', async () => {
    await instance.chat({
      apiMode: 'responses',
      max_output_tokens: 512,
      max_tokens: 4096,
      messages: [
        { content: 'Keep the response brief.', role: 'system' },
        { content: 'Hello', role: 'user' },
      ],
      model: 'gpt-5.5',
      openAICompatCache: {
        chat: {
          promptCacheKey: true,
          sessionHeader: false,
        },
        preset: 'prompt-key-store',
        responses: {
          promptCacheKey: 'derived',
          sessionHeader: false,
          store: 'true',
        },
      },
      openAICompatResponsesParams: {
        maxOutputTokens: false,
        maxTokens: false,
        truncation: 'off',
        verbosity: 'off',
      },
      responseStateMode: 'provider',
      truncation: 'auto',
      verbosity: 'medium',
    } as any);

    expect(instance['client'].responses.create).toHaveBeenCalled();
    expect(instance['client'].chat.completions.create).not.toHaveBeenCalled();

    const createCall = (instance['client'].responses.create as Mock).mock.calls[0][0];
    const createOptions = (instance['client'].responses.create as Mock).mock.calls[0][1];

    expect(createCall.prompt_cache_key).toMatch(/^compat_cc_[a-f0-9]{32}$/);
    expect(createCall).not.toHaveProperty('max_output_tokens');
    expect(createCall).not.toHaveProperty('max_tokens');
    expect(createCall).not.toHaveProperty('openAICompatCache');
    expect(createCall).not.toHaveProperty('openAICompatResponsesParams');
    expect(createCall).not.toHaveProperty('responseStateMode');
    expect(createCall.store).toBe(true);
    expect(createCall).not.toHaveProperty('text');
    expect(createCall).not.toHaveProperty('truncation');
    expect(createCall).not.toHaveProperty('verbosity');
    expect(createOptions.headers).not.toHaveProperty('Session_id');
  });

  it('derives Chat Completions prompt_cache_key for non gpt-5/codex models when matrix enables it', async () => {
    await consumeChat({
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'claude-3-5-sonnet',
      openAICompatCache: {
        chat: { promptCacheKey: true, sessionHeader: false },
        preset: 'prompt-key-store',
        responses: { promptCacheKey: 'derived', sessionHeader: false, store: 'true' },
      },
    });

    const createCall = (instance['client'].chat.completions.create as Mock).mock.calls[0][0];
    expect(createCall.prompt_cache_key).toMatch(/^compat_cc_[a-f0-9]{32}$/);
  });

  it('derives Responses cache hints for non gpt-5/codex models when matrix enables them', async () => {
    await instance.chat({
      apiMode: 'responses',
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'qwen-max',
      openAICompatCache: {
        chat: { promptCacheKey: true, sessionHeader: false },
        preset: 'custom',
        responses: { promptCacheKey: 'derived', sessionHeader: true, store: 'true' },
      },
    } as any);

    const createCall = (instance['client'].responses.create as Mock).mock.calls[0][0];
    const createOptions = (instance['client'].responses.create as Mock).mock.calls[0][1];

    expect(createCall.prompt_cache_key).toMatch(/^compat_cc_[a-f0-9]{32}$/);
    expect(createOptions.headers.Session_id).toBe(createCall.prompt_cache_key);
  });

  it('keeps the model allowlist for the legacy no-matrix responses path', async () => {
    await instance.chat({
      apiMode: 'responses',
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'claude-3-5-sonnet',
      responseStateMode: 'provider',
    } as any);

    const createCall = (instance['client'].responses.create as Mock).mock.calls[0][0];
    expect(createCall).not.toHaveProperty('prompt_cache_key');
    // legacy stateful mode still stores provider-side
    expect(createCall.store).toBe(true);
  });

  it('omits store for custom matrix store:default while still sending prompt_cache_key', async () => {
    await instance.chat({
      apiMode: 'responses',
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gpt-5.5',
      openAICompatCache: {
        chat: { promptCacheKey: false, sessionHeader: false },
        preset: 'custom',
        responses: { promptCacheKey: 'derived', sessionHeader: false, store: 'default' },
      },
      responseStateMode: 'provider',
    } as any);

    const createCall = (instance['client'].responses.create as Mock).mock.calls[0][0];
    expect(createCall.prompt_cache_key).toMatch(/^compat_cc_[a-f0-9]{32}$/);
    expect(createCall).not.toHaveProperty('store');
  });

  it('forwards reasoning in Responses mode', async () => {
    await instance.chat({
      apiMode: 'responses',
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gpt-5.5',
      reasoning: { effort: 'high' },
    } as any);

    const createCall = (instance['client'].responses.create as Mock).mock.calls[0][0];
    expect(createCall.reasoning).toMatchObject({ effort: 'high' });
  });

  it('forwards Sol max reasoning effort in Chat Completions mode', async () => {
    await consumeChat({
      enabledSearch: false,
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gpt-5.6-sol',
      provider: 'openaicompatible',
      reasoning: { effort: 'low' },
      reasoning_effort: 'max',
      responseMode: 'stream',
    });

    const createCall = (instance['client'].chat.completions.create as Mock).mock.calls[0][0];
    expect(createCall).toMatchObject({
      model: 'gpt-5.6-sol',
      reasoning_effort: 'max',
    });
    expect(createCall).not.toHaveProperty('enabledSearch');
    expect(createCall).not.toHaveProperty('provider');
    expect(createCall).not.toHaveProperty('reasoning');
    expect(createCall).not.toHaveProperty('responseMode');
  });

  it('maps Sol max reasoning effort into Responses mode', async () => {
    await instance.chat({
      apiMode: 'responses',
      enabledContextCaching: true,
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gpt-5.6-sol',
      provider: 'openaicompatible',
      reasoning_effort: 'max',
      reasoning_split: true,
      responseMode: 'stream',
    });

    const createCall = (instance['client'].responses.create as Mock).mock.calls[0][0];
    expect(createCall).toMatchObject({
      model: 'gpt-5.6-sol',
      reasoning: { effort: 'max' },
    });
    expect(createCall).not.toHaveProperty('apiMode');
    expect(createCall).not.toHaveProperty('enabledContextCaching');
    expect(createCall).not.toHaveProperty('provider');
    expect(createCall).not.toHaveProperty('reasoning_effort');
    expect(createCall).not.toHaveProperty('reasoning_split');
    expect(createCall).not.toHaveProperty('responseMode');
  });

  it('ignores the removed Responses reasoning shape selector', async () => {
    await instance.chat({
      apiMode: 'responses',
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gpt-5.6-sol',
      openAICompatResponsesParams: { reasoningEffort: 'top-level' } as any,
      provider: 'openaicompatible',
      reasoning_effort: 'high',
    } as any);

    const createCall = (instance['client'].responses.create as Mock).mock.calls[0][0];
    expect(createCall).toMatchObject({
      model: 'gpt-5.6-sol',
      reasoning: { effort: 'high' },
    });
    expect(createCall).not.toHaveProperty('reasoning_effort');
    expect(createCall).not.toHaveProperty('openAICompatResponsesParams');
  });

  it('preserves Responses reasoning options while applying model effort', async () => {
    await instance.chat({
      apiMode: 'responses',
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gpt-5.5',
      openAICompatResponsesParams: { reasoningEffort: 'off' } as any,
      provider: 'openaicompatible',
      reasoning: { effort: 'low', summary: 'auto' },
      reasoning_effort: 'high',
    } as any);

    const createCall = (instance['client'].responses.create as Mock).mock.calls[0][0];
    expect(createCall.reasoning).toEqual({ effort: 'high', summary: 'auto' });
    expect(createCall).not.toHaveProperty('reasoning_effort');
  });

  it('does not serialize historical reasoning into Responses input', async () => {
    await instance.chat({
      apiMode: 'responses',
      messages: [
        { content: 'Hello', role: 'user' },
        {
          content: 'Earlier answer',
          reasoning: { content: 'historical chain of thought' },
          reasoning_content: 'legacy reasoning content',
          role: 'assistant',
        },
        { content: 'Follow-up', role: 'user' },
      ],
      model: 'gpt-5.5',
    } as any);

    const createCall = (instance['client'].responses.create as Mock).mock.calls[0][0];
    const reasoningItems = createCall.input.filter((item: any) => item.type === 'reasoning');
    expect(reasoningItems).toHaveLength(0);
    expect(createCall.input).toEqual([
      { content: 'Hello', role: 'user' },
      { content: 'Earlier answer', role: 'assistant' },
      { content: 'Follow-up', role: 'user' },
    ]);
  });

  it('forwards documented Chat Completions fields and strips internal routing fields', async () => {
    await consumeChat({
      enabledContextCaching: true,
      enabledSearch: false,
      frequency_penalty: 0.5,
      max_tokens: 4096,
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gpt-5.5',
      presence_penalty: 0.3,
      provider: 'openaicompatible',
      reasoning: { effort: 'high' },
      reasoning_effort: 'high',
      response_format: { type: 'json_object' },
      temperature: 0.7,
      text: { verbosity: 'low' },
      tool_choice: 'auto',
      tools: [{ function: { name: 'f', parameters: {} }, type: 'function' }],
      top_p: 0.9,
      truncation: 'auto',
      verbosity: 'medium',
    });

    expect(instance['client'].chat.completions.create).toHaveBeenCalled();

    const createCall = (instance['client'].chat.completions.create as Mock).mock.calls[0][0];

    // Documented Chat Completions fields forwarded
    expect(createCall).toMatchObject({
      frequency_penalty: 0.5,
      max_tokens: 4096,
      model: 'gpt-5.5',
      presence_penalty: 0.3,
      reasoning_effort: 'high',
      response_format: { type: 'json_object' },
      temperature: 0.7,
      tool_choice: 'auto',
      tools: [{ function: { name: 'f', parameters: {} }, type: 'function' }],
      top_p: 0.9,
    });

    // Responses-API-only fields stripped in Chat Completions mode
    expect(createCall).not.toHaveProperty('reasoning');
    expect(createCall).not.toHaveProperty('text');
    expect(createCall).not.toHaveProperty('verbosity');
    expect(createCall).not.toHaveProperty('truncation');

    // Internal routing / feature fields stripped
    expect(createCall).not.toHaveProperty('apiMode');
    expect(createCall).not.toHaveProperty('enabledContextCaching');
    expect(createCall).not.toHaveProperty('enabledSearch');
    expect(createCall).not.toHaveProperty('provider');
    expect(createCall).not.toHaveProperty('responseMode');
    expect(createCall).not.toHaveProperty('thinkingBudget');
    expect(createCall).not.toHaveProperty('urlContext');
    expect(createCall).not.toHaveProperty('reasoning_split');
  });

  it('strips undefined optional fields instead of sending them as null', async () => {
    await consumeChat({
      messages: [{ content: 'Hello', role: 'user' }],
      model: 'gpt-5.5',
    });

    const createCall = (instance['client'].chat.completions.create as Mock).mock.calls[0][0];
    expect(createCall).not.toHaveProperty('temperature');
    expect(createCall).not.toHaveProperty('top_p');
    expect(createCall).not.toHaveProperty('max_tokens');
    expect(createCall).not.toHaveProperty('tools');
    expect(createCall).not.toHaveProperty('reasoning');
    expect(createCall).not.toHaveProperty('text');
    expect(createCall).not.toHaveProperty('verbosity');
    expect(createCall).not.toHaveProperty('truncation');
  });

  it('normalizes portable Responses fields in Responses mode', async () => {
    await instance.chat({
      apiMode: 'responses',
      messages: [{ content: 'Hello', role: 'user' }],
      max_output_tokens: 512,
      max_tokens: 4096,
      model: 'gpt-5.5',
      openAICompatResponsesParams: {
        maxOutputTokens: false,
        maxTokens: false,
        truncation: 'off',
        verbosity: 'text',
      },
      truncation: 'auto',
      verbosity: 'medium',
    } as any);

    expect(instance['client'].responses.create).toHaveBeenCalled();

    const createCall = (instance['client'].responses.create as Mock).mock.calls[0][0];
    expect(createCall).toMatchObject({
      model: 'gpt-5.5',
      text: { verbosity: 'medium' },
    });
    expect(createCall).not.toHaveProperty('max_output_tokens');
    expect(createCall).not.toHaveProperty('max_tokens');
    expect(createCall).not.toHaveProperty('truncation');
    expect(createCall).not.toHaveProperty('verbosity');
  });

  it('allows custom Responses parameter compatibility fields when configured', async () => {
    await instance.chat({
      apiMode: 'responses',
      messages: [{ content: 'Hello', role: 'user' }],
      max_output_tokens: 512,
      max_tokens: 4096,
      model: 'gpt-5.5',
      openAICompatResponsesParams: {
        maxOutputTokens: true,
        maxTokens: true,
        truncation: 'auto',
        verbosity: 'both',
      },
      text: { verbosity: 'low' },
      truncation: 'disabled',
      verbosity: 'medium',
    } as any);

    expect(instance['client'].responses.create).toHaveBeenCalled();

    const createCall = (instance['client'].responses.create as Mock).mock.calls[0][0];
    expect(createCall).toMatchObject({
      max_output_tokens: 512,
      max_tokens: 4096,
      model: 'gpt-5.5',
      text: { verbosity: 'medium' },
      truncation: 'auto',
      verbosity: 'medium',
    });
  });

  it('enables Responses debug stream logging with DEBUG_OPENAICOMPATIBLE_RESPONSES', async () => {
    process.env.DEBUG_OPENAICOMPATIBLE_RESPONSES = '1';
    const responseEvents = [
      {
        response: { id: 'resp_debug', status: 'in_progress' },
        type: 'response.created',
      },
      {
        response: { id: 'resp_debug', status: 'completed' },
        type: 'response.completed',
      },
    ];
    const mockStream = (async function* () {
      yield* responseEvents;
    })();
    vi.spyOn(instance['client'].responses, 'create').mockResolvedValueOnce(mockStream as any);
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      const response = await instance.chat({
        apiMode: 'responses',
        messages: [{ content: 'Hello', role: 'user' }],
        model: 'gpt-5.5',
      });
      await response.text();

      expect(
        consoleLogSpy.mock.calls.some(
          ([line]) =>
            typeof line === 'string' &&
            (line.includes('resp_debug') || line.includes('requestPayload')),
        ),
      ).toBe(true);
    } finally {
      consoleLogSpy.mockRestore();
    }
  });

  it('logs redacted cache debug summaries without raw prompt text', async () => {
    process.env.DEBUG_OPENAICOMPATIBLE_CACHE = '1';
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await instance.chat({
      messages: [
        { content: 'System secret text', role: 'system' },
        { content: 'User secret text', role: 'user' },
      ],
      model: 'gpt-5.5',
      openAICompatCache: {
        chat: {
          promptCacheKey: true,
          sessionHeader: false,
        },
        preset: 'prompt-key-store',
      },
      tools: [
        {
          function: {
            name: 'lookup_private_data',
            parameters: { properties: { query: { type: 'string' } }, type: 'object' },
          },
          type: 'function',
        },
      ],
    });

    const cacheLog = consoleLogSpy.mock.calls.find(
      ([label]) => label === '[openai-compatible-cache-debug:request]',
    );

    expect(cacheLog).toBeDefined();
    const summary = JSON.parse(cacheLog![1] as string);
    expect(summary).toMatchObject({
      cache: {
        promptCacheKey: { present: true },
        sessionId: { present: false },
      },
      effectiveURL: {
        originHash: expect.stringMatching(/^[\da-f]{8}$/),
        pathDepth: 3,
        pathHash: expect.stringMatching(/^[\da-f]{8}$/),
        present: true,
        queryKeys: [],
        relative: false,
      },
      model: 'gpt-5.5',
      route: '/chat/completions',
      tools: {
        count: 1,
        fingerprint: expect.stringMatching(/^[\da-f]{8}$/),
      },
      turnShape: {
        count: 2,
        sequence: ['system:text', 'user:text'],
      },
    });
    expect(cacheLog![1]).not.toContain('System secret text');
    expect(cacheLog![1]).not.toContain('User secret text');
    expect(cacheLog![1]).not.toContain('gateway.example.com');
    expect(cacheLog![1]).not.toContain('lookup_private_data');
    expect(cacheLog![1]).not.toContain('properties');

    consoleLogSpy.mockRestore();
  });

  it('logs redacted Responses cache debug summaries without raw prompt text', async () => {
    process.env.DEBUG_OPENAICOMPATIBLE_CACHE = '1';
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await instance.chat({
      apiMode: 'responses',
      messages: [
        { content: 'System secret text', role: 'system' },
        { content: 'User secret text', role: 'user' },
      ],
      model: 'gpt-5.5',
      openAICompatCache: {
        preset: 'prompt-key-store',
        responses: {
          promptCacheKey: 'derived',
          sessionHeader: false,
          store: 'true',
        },
      },
      openAICompatResponsesParams: {
        maxOutputTokens: false,
        maxTokens: false,
        truncation: 'off',
        verbosity: 'off',
      },
      responseStateMode: 'provider',
      verbosity: 'medium',
    } as any);

    const cacheLog = consoleLogSpy.mock.calls.find(
      ([label]) => label === '[openai-compatible-cache-debug:request]',
    );

    expect(cacheLog).toBeDefined();
    const summary = JSON.parse(cacheLog![1] as string);
    expect(summary).toMatchObject({
      cache: {
        promptCacheKey: { present: true },
        sessionId: { present: false },
        store: true,
      },
      effectiveURL: {
        originHash: expect.stringMatching(/^[\da-f]{8}$/),
        pathDepth: 2,
        pathHash: expect.stringMatching(/^[\da-f]{8}$/),
        present: true,
        queryKeys: [],
        relative: false,
      },
      model: 'gpt-5.5',
      params: {
        hasTextVerbosity: false,
        hasTopLevelVerbosity: false,
      },
      route: '/responses',
      turnShape: {
        count: 2,
        sequence: ['developer:text', 'user:text'],
      },
    });
    expect(cacheLog![1]).not.toContain('System secret text');
    expect(cacheLog![1]).not.toContain('User secret text');
    expect(cacheLog![1]).not.toContain('gateway.example.com');

    consoleLogSpy.mockRestore();
  });
});
