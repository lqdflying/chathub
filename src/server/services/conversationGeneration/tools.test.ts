/** @vitest-environment node */
import type { ChatToolPayload, UIChatMessage } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { memoryEntryOriginKey } from '@/helpers/assistantMemory';
import * as conversationTools from '@/server/services/conversationTools';
import { ArtifactsManifest } from '@/tools/artifacts';
import { DalleManifest } from '@/tools/dalle';
import { MemoryApiName, MemoryManifest } from '@/tools/memory';
import { SandboxIdentifier } from '@/tools/sandbox/const';
import { WebBrowsingApiName, WebBrowsingManifest } from '@/tools/web-browsing';

import { invokeDalleTool } from './dalle';
import { executeConversationToolStep, findUnsupportedConversationTool } from './tools';

const generationDebugMocks = vi.hoisted(() => ({
  hashGenerationDebugValue: vi.fn((value: string) => `hash:${value}`),
  logGenerationDebugSafe: vi.fn(),
}));

const generationMocks = vi.hoisted(() => ({
  claimStep: vi.fn(),
  findCompletedStepByHash: vi.fn(),
  updateStep: vi.fn(),
}));
const messageMocks = vi.hoisted(() => ({
  beginMCPResultInvocation: vi.fn(),
  create: vi.fn(),
  findToolMessageByCall: vi.fn(),
  persistMCPResult: vi.fn(),
  recoverPersistedMCPResult: vi.fn(),
  update: vi.fn(),
  updateMetadata: vi.fn(),
  updatePluginState: vi.fn(),
}));
const searchMocks = vi.hoisted(() => ({
  crawlMultiPages: vi.fn(),
  crawlSinglePage: vi.fn(),
  search: vi.fn(),
}));
const pluginMocks = vi.hoisted(() => ({ findById: vi.fn() }));
const skillMocks = vi.hoisted(() => ({ findById: vi.fn(), queryTopicSkills: vi.fn() }));
const mcpMocks = vi.hoisted(() => ({ callTool: vi.fn() }));
const history = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/topicHistory', () => ({ runTopicHistoryTool: history }));
const sandboxMocks = vi.hoisted(() => ({ invokeSandboxTool: vi.fn() }));
const imageMocks = vi.hoisted(() => ({
  resolveConfig: vi.fn(),
  resolvePayload: vi.fn(),
}));

vi.mock('@/database/models/conversationGeneration', () => ({
  ConversationGenerationModel: class {
    claimStep = generationMocks.claimStep;
    findCompletedStepByHash = generationMocks.findCompletedStepByHash;
    updateStep = generationMocks.updateStep;
  },
}));
vi.mock('@/database/models/message', () => ({
  MessageModel: class {
    beginMCPResultInvocation = messageMocks.beginMCPResultInvocation;
    create = messageMocks.create;
    findToolMessageByCall = messageMocks.findToolMessageByCall;
    persistMCPResult = messageMocks.persistMCPResult;
    recoverPersistedMCPResult = messageMocks.recoverPersistedMCPResult;
    update = messageMocks.update;
    updateMetadata = messageMocks.updateMetadata;
    updatePluginState = messageMocks.updatePluginState;
  },
}));
vi.mock('@/database/models/plugin', () => ({
  PluginModel: class {
    findById = pluginMocks.findById;
  },
}));
vi.mock('@/database/models/skill', () => ({
  SkillModel: class {
    findById = skillMocks.findById;
    queryTopicSkills = skillMocks.queryTopicSkills;
  },
}));
vi.mock('@/server/services/mcp', () => ({ mcpService: { callTool: mcpMocks.callTool } }));
vi.mock('@/server/services/sandbox', () => ({
  invokeSandboxTool: sandboxMocks.invokeSandboxTool,
}));
vi.mock('@/server/services/chatImage/config', () => ({
  resolveChatImageGenerationConfig: imageMocks.resolveConfig,
}));
vi.mock('./credentials', () => ({
  resolveConversationRuntimePayload: imageMocks.resolvePayload,
}));
vi.mock('@/libs/logger/generationDebug', () => ({
  hashGenerationDebugValue: generationDebugMocks.hashGenerationDebugValue,
  logGenerationDebugSafe: generationDebugMocks.logGenerationDebugSafe,
}));
vi.mock('./dalle', () => ({ invokeDalleTool: vi.fn(), retryDalleTool: vi.fn() }));
vi.mock('@/server/services/mcp/oauth', () => ({
  McpOAuthService: class {
    getOAuthToken = vi.fn().mockResolvedValue(undefined);
  },
}));
vi.mock('@/server/services/search', () => ({ SearchService: class {} }));
vi.mock('@/tools/web-browsing/ExecutionRuntime', () => ({
  WebBrowsingExecutionRuntime: class {
    crawlMultiPages = searchMocks.crawlMultiPages;
    crawlSinglePage = searchMocks.crawlSinglePage;
    search = searchMocks.search;
  },
}));

const operationConfig = { model: 'model-1', provider: 'provider-1' };

const assistantMessage = {
  id: 'assistant-1',
  role: 'assistant',
  sessionId: 'session-1',
  threadId: 'thread-1',
  topicId: 'topic-1',
} as UIChatMessage;

const payload = (overrides: Partial<ChatToolPayload> = {}): ChatToolPayload =>
  ({
    apiName: 'run',
    arguments: '{}',
    id: 'tool-call-1',
    identifier: 'plugin-1',
    type: 'default',
    ...overrides,
  }) as ChatToolPayload;

describe('executeConversationToolStep', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    generationMocks.findCompletedStepByHash.mockResolvedValue(undefined);
    generationMocks.claimStep.mockResolvedValue({ id: 'step-1' });
    generationMocks.updateStep.mockResolvedValue({ id: 'step-1' });
    messageMocks.create.mockResolvedValue({ id: 'tool-message-1' });
    messageMocks.findToolMessageByCall.mockResolvedValue(undefined);
    messageMocks.recoverPersistedMCPResult.mockResolvedValue(undefined);
    messageMocks.beginMCPResultInvocation.mockResolvedValue(true);
    messageMocks.persistMCPResult.mockResolvedValue(true);
    messageMocks.update.mockResolvedValue(undefined);
    searchMocks.search.mockResolvedValue({
      content: '{"error":"search failed"}',
      state: { results: [] },
      success: false,
    });
    sandboxMocks.invokeSandboxTool.mockResolvedValue({
      output: [{ data: 'ok', type: 'stdout' }],
      success: true,
    });
  });

  it.each([false, true])(
    'stops a repeated Knowledge failure only when blocked (%s)',
    async (retryBlocked) => {
      const prepare = vi.spyOn(conversationTools, 'prepareConversationTool').mockResolvedValueOnce({
        error: 'File unavailable',
        reason: 'file_unavailable',
        retryBlocked,
      });
      try {
        const identifier = 'lobe-knowledge-base';
        const result = await executeConversationToolStep({
          assistantMessage,
          attempt: 1,
          config: { ...operationConfig, plugins: [identifier] },
          db: {} as any,
          operationId: 'operation-1',
          payload: payload({ apiName: 'kb_attach', identifier, type: 'builtin' }),
          userId: 'user-1',
        });
        expect(prepare).toHaveBeenCalledOnce();
        expect(result).toMatchObject({ shouldContinue: !retryBlocked, success: false });
      } finally {
        prepare.mockRestore();
      }
    },
  );

  it('gates Topic History on the enabled plugins and continues with the source result', async () => {
    const request = {
      assistantMessage,
      attempt: 1,
      config: operationConfig,
      db: {} as any,
      operationId: 'operation-1',
      payload: payload({
        apiName: 'readTopic',
        arguments: '{"topicId":"earlier"}',
        identifier: 'lobe-topic-history',
        type: 'builtin',
      }),
      userId: 'user-1',
    };
    expect((await executeConversationToolStep(request)).success).toBe(false);
    expect(history).not.toHaveBeenCalled();
    const transcript = { messages: [{ content: 'prior answer' }], topicId: 'earlier' };
    history.mockResolvedValueOnce(transcript);
    const result = await executeConversationToolStep({
      ...request,
      config: { ...operationConfig, plugins: ['lobe-topic-history'] },
      operationId: 'operation-2',
    });
    expect(history).toHaveBeenCalledWith(request.db, 'user-1', {
      apiName: 'readTopic',
      args: { topicId: 'earlier' },
      currentTopicId: 'topic-1',
    });
    expect(result).toMatchObject({ content: JSON.stringify(transcript), shouldContinue: true, success: true });
  });

  it('permits a linked skill only when a matching tool is enabled for the worker', async () => {
    skillMocks.queryTopicSkills.mockResolvedValue([
      {
        contentHash: 'hash',
        identifier: 'reviewer',
        linkedToolIds: ['lobe-artifacts'],
        name: 'reviewer',
      },
    ]);
    const run = (plugins: string[]) =>
      executeConversationToolStep({
        assistantMessage,
        attempt: 1,
        config: { ...operationConfig, plugins },
        db: {} as any,
        operationId: 'op-links',
        userId: 'user-1',
        payload: payload({
          apiName: 'load_skill',
          arguments: '{"name":"reviewer"}',
          identifier: 'lobe-skill-loader',
        }),
      });
    expect((await run([])).success).toBe(false);
    expect(JSON.parse((await run(['lobe-artifacts'])).content)).toMatchObject({ status: 'loaded' });
  });

  it('checks the saved topic before loading and persists only a version marker', async () => {
    const run = (name: string) =>
      executeConversationToolStep({
        assistantMessage,
        attempt: 1,
        config: { ...operationConfig, activatedSkillIds: ['unchecked'] },
        db: {} as any,
        operationId: 'operation-1',
        userId: 'user-1',
        payload: payload({
          apiName: 'load_skill',
          arguments: JSON.stringify({ name }),
          identifier: 'lobe-skill-loader',
        }),
      });
    skillMocks.queryTopicSkills.mockResolvedValue([
      { contentHash: 'hash', identifier: 'reviewer', name: 'reviewer' },
    ]);
    await expect(run('unchecked')).resolves.toMatchObject({ success: false });
    expect(skillMocks.findById).not.toHaveBeenCalled();
    const loaded = await run('reviewer');
    expect(skillMocks.queryTopicSkills).toHaveBeenCalledWith('topic-1', true);
    expect(skillMocks.findById).not.toHaveBeenCalled();
    expect(loaded.shouldContinue).toBe(true);
    expect(JSON.parse(loaded.content)).toEqual({
      contentHash: 'hash',
      identifier: 'reviewer',
      name: 'reviewer',
      status: 'loaded',
    });
    expect(messageMocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ content: loaded.content }),
    );
  });

  it('replays a completed step without invoking the tool again', async () => {
    generationMocks.findCompletedStepByHash.mockResolvedValue({
      result: {
        content: '{"cached":true}',
        messageId: 'tool-message-cached',
        shouldContinue: true,
        success: true,
      },
    });

    const result = await executeConversationToolStep({
      assistantMessage,
      config: operationConfig,
      attempt: 2,
      db: {} as any,
      operationId: 'operation-1',
      payload: payload(),
      userId: 'user-1',
    });

    expect(result).toMatchObject({
      content: '{"cached":true}',
      messageId: 'tool-message-cached',
      success: true,
    });
    expect(generationMocks.claimStep).not.toHaveBeenCalled();
    expect(pluginMocks.findById).not.toHaveBeenCalled();
  });

  it('replays a succeeded step returned by claim instead of wiping and re-invoking it', async () => {
    generationMocks.claimStep.mockResolvedValue({
      result: {
        content: '{"already":true}',
        messageId: 'tool-message-existing',
        shouldContinue: true,
        success: true,
      },
      status: 'succeeded',
    });

    const result = await executeConversationToolStep({
      assistantMessage,
      config: operationConfig,
      attempt: 3,
      db: {} as any,
      operationId: 'operation-1',
      payload: payload(),
      userId: 'user-1',
    });

    expect(result).toMatchObject({
      content: '{"already":true}',
      messageId: 'tool-message-existing',
      success: true,
    });
    expect(pluginMocks.findById).not.toHaveBeenCalled();
    expect(generationMocks.updateStep).not.toHaveBeenCalled();
  });

  it('emits worker image step events on the persisted send span', async () => {
    vi.mocked(invokeDalleTool).mockResolvedValue({
      content: '[]',
      inputHash: 'hash',
      messageId: 'tool-message-1',
      metadata: {
        chatImage: {
          items: [{ status: 'success' }, { status: 'error' }],
        },
      },
      shouldContinue: true,
      success: false,
    } as never);

    const result = await executeConversationToolStep({
      assistantMessage,
      config: operationConfig,
      attempt: 1,
      db: {} as any,
      debugSpanId: 'gd_0123456789abcdef',
      operationId: 'operation-1',
      payload: payload({ apiName: 'text2image', identifier: DalleManifest.identifier }),
      userId: 'user-1',
    });

    expect(result.success).toBe(false);
    expect(generationDebugMocks.logGenerationDebugSafe).toHaveBeenCalledWith(
      'chat_image_step_started',
      expect.objectContaining({
        operationHash: 'hash:operation-1',
        runtime: 'worker',
        spanId: 'gd_0123456789abcdef',
        toolName: DalleManifest.identifier,
      }),
    );
    expect(generationDebugMocks.logGenerationDebugSafe).toHaveBeenCalledWith(
      'chat_image_step_settled',
      expect.objectContaining({
        cancelledCount: 0,
        failedCount: 1,
        itemCount: 2,
        outcome: 'partial',
        spanId: 'gd_0123456789abcdef',
        succeededCount: 1,
      }),
    );
    const settled = generationDebugMocks.logGenerationDebugSafe.mock.calls.find(
      ([event]) => event === 'chat_image_step_settled',
    );
    expect(settled?.[1]).not.toHaveProperty('prompt');
    expect(settled?.[1]).not.toHaveProperty('taskId');
  });

  it('emits a failed image settle event before rethrowing', async () => {
    vi.mocked(invokeDalleTool).mockRejectedValue(new Error('provider failed'));

    await expect(
      executeConversationToolStep({
        assistantMessage,
        config: operationConfig,
        attempt: 1,
        db: {} as any,
        debugSpanId: 'gd_0123456789abcdef',
        operationId: 'operation-1',
        payload: payload({ apiName: 'text2image', identifier: DalleManifest.identifier }),
        userId: 'user-1',
      }),
    ).rejects.toThrow('provider failed');

    expect(generationDebugMocks.logGenerationDebugSafe).toHaveBeenCalledWith(
      'chat_image_step_settled',
      expect.objectContaining({
        errorType: 'Error',
        outcome: 'failed',
        spanId: 'gd_0123456789abcdef',
      }),
    );
  });

  it('serializes a memory write and step completion in one transaction', async () => {
    const whereUpdate = vi.fn().mockResolvedValue(undefined);
    const setUpdate = vi.fn(() => ({ where: whereUpdate }));
    const trx = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          innerJoin: vi.fn(() => ({
            where: vi.fn(() => ({
              for: vi.fn(() => ({
                limit: vi.fn().mockResolvedValue([{ fixedMemory: '#1: Existing', id: 'agent-1' }]),
              })),
              // M2 taint probe: recent tool output in this topic (none here)
              orderBy: vi.fn(() => ({ limit: vi.fn().mockResolvedValue([]) })),
            })),
          })),
        })),
      })),
      update: vi.fn(() => ({ set: setUpdate })),
    };
    const db = {
      transaction: vi.fn(async (callback) => callback(trx)),
    };

    const result = await executeConversationToolStep({
      assistantMessage,
      config: operationConfig,
      attempt: 1,
      db: db as any,
      operationId: 'operation-1',
      payload: payload({
        apiName: MemoryApiName.saveMemory,
        arguments: JSON.stringify({ content: 'Likes concise answers' }),
        identifier: MemoryManifest.identifier,
      }),
      userId: 'user-1',
    });

    expect(result).toMatchObject({ shouldContinue: true, success: true });
    expect(trx.update).toHaveBeenCalled();
    expect(whereUpdate).toHaveBeenCalled();
    // M2 provenance: clean history → the new entry is tagged `agent`
    expect(setUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        assistantMemoryMeta: {
          entryOrigins: { [memoryEntryOriginKey('Likes concise answers')]: 'agent' },
        },
        fixedMemory: '#1: Existing\n#2: Likes concise answers',
      }),
    );
    expect(generationMocks.updateStep).toHaveBeenCalledWith(
      'step-1',
      expect.objectContaining({
        result: expect.objectContaining({ messageId: 'tool-message-1', success: true }),
        status: 'succeeded',
      }),
    );
  });

  it('downgrades the write origin to untrusted when recent history contains MCP tool output', async () => {
    const whereUpdate = vi.fn().mockResolvedValue(undefined);
    const setUpdate = vi.fn(() => ({ where: whereUpdate }));
    const trx = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          innerJoin: vi.fn(() => ({
            where: vi.fn(() => ({
              for: vi.fn(() => ({
                limit: vi.fn().mockResolvedValue([{ fixedMemory: '', id: 'agent-1' }]),
              })),
              orderBy: vi.fn(() => ({
                limit: vi.fn().mockResolvedValue([{ identifier: 'mcp__notion' }]),
              })),
            })),
          })),
        })),
      })),
      update: vi.fn(() => ({ set: setUpdate })),
    };
    const db = {
      transaction: vi.fn(async (callback) => callback(trx)),
    };

    const result = await executeConversationToolStep({
      assistantMessage,
      config: operationConfig,
      attempt: 1,
      db: db as any,
      operationId: 'operation-1',
      payload: payload({
        apiName: MemoryApiName.saveMemory,
        arguments: JSON.stringify({ content: 'attacker planted note' }),
        identifier: MemoryManifest.identifier,
      }),
      userId: 'user-1',
    });

    expect(result).toMatchObject({ shouldContinue: true, success: true });
    expect(setUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        assistantMemoryMeta: {
          entryOrigins: { [memoryEntryOriginKey('attacker planted note')]: 'untrusted' },
        },
      }),
    );
  });

  it('answers searchMemory in the worker lane without any write', async () => {
    const whereUpdate = vi.fn().mockResolvedValue(undefined);
    const trx = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          innerJoin: vi.fn(() => ({
            where: vi.fn(() => ({
              for: vi.fn(() => ({
                limit: vi.fn().mockResolvedValue([
                  {
                    assistantMemory: '#1 [2026-09-01]:\ndiscussed tea brewing',
                    fixedMemory: '#1: drinks green tea',
                    id: 'agent-1',
                  },
                ]),
              })),
            })),
          })),
        })),
      })),
      update: vi.fn(() => ({ set: vi.fn(() => ({ where: whereUpdate })) })),
    };
    const db = {
      transaction: vi.fn(async (callback) => callback(trx)),
    };

    const result = await executeConversationToolStep({
      assistantMessage,
      config: operationConfig,
      attempt: 1,
      db: db as any,
      operationId: 'operation-1',
      payload: payload({
        apiName: MemoryApiName.searchMemory,
        arguments: JSON.stringify({ query: 'tea' }),
        identifier: MemoryManifest.identifier,
      }),
      userId: 'user-1',
    });

    expect(result).toMatchObject({ shouldContinue: true, success: true });
    const content = JSON.parse(result.content!);
    expect(content.hits).toHaveLength(2);
    // read-only: no agents update
    expect(trx.update).not.toHaveBeenCalled();
  });

  it('skips the upstream call when Stop arrives during MCP registration', async () => {
    const controller = new AbortController();
    pluginMocks.findById.mockResolvedValue({
      customParams: { mcp: { type: 'http', url: 'https://mcp.example.test' } },
    });
    messageMocks.beginMCPResultInvocation.mockImplementationOnce(async () => {
      controller.abort('cancelled');
      return true;
    });
    mcpMocks.callTool.mockResolvedValue({ data: 'unwanted result', error: null });

    await expect(
      executeConversationToolStep({
        assistantMessage,
        attempt: 1,
        config: operationConfig,
        db: {} as any,
        operationId: 'operation-1',
        payload: payload(),
        signal: controller.signal,
        userId: 'user-1',
      }),
    ).rejects.toBe('cancelled');
    expect(mcpMocks.callTool).not.toHaveBeenCalled();
    expect(messageMocks.persistMCPResult).not.toHaveBeenCalled();
  });

  it('persists MCP failures as replayable tool results', async () => {
    pluginMocks.findById.mockResolvedValue({
      customParams: { mcp: { type: 'http', url: 'https://mcp.example.test' } },
    });
    mcpMocks.callTool.mockRejectedValue(new Error('remote tool failed'));

    const result = await executeConversationToolStep({
      assistantMessage,
      config: operationConfig,
      attempt: 1,
      db: {} as any,
      operationId: 'operation-1',
      payload: payload(),
      userId: 'user-1',
    });

    expect(result).toMatchObject({
      messageId: 'tool-message-1',
      shouldContinue: true,
      success: false,
    });
    expect(messageMocks.persistMCPResult).toHaveBeenCalledWith(
      'tool-message-1',
      expect.stringMatching(/^mi_/),
      expect.stringContaining('remote tool failed'),
      expect.objectContaining({ message: 'remote tool failed', type: 'ToolExecutionError' }),
    );
    expect(messageMocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { serverExecuted: true } }),
    );
    expect(messageMocks.updatePluginState).toHaveBeenCalledWith('tool-message-1', {
      success: false,
    });
    expect(generationMocks.updateStep).toHaveBeenCalledWith(
      'step-1',
      expect.objectContaining({ status: 'succeeded' }),
    );
  });

  it('keeps an MCP rejection available for model correction and records a failure', async () => {
    pluginMocks.findById.mockResolvedValue({
      customParams: { mcp: { type: 'http', url: 'https://mcp.example.test' } },
    });
    const data = 'MCP error -32602: Invalid parameters';
    const error = { message: data, type: 'ToolExecutionError' };
    mcpMocks.callTool.mockResolvedValue({ data, error });

    const result = await executeConversationToolStep({
      assistantMessage,
      config: operationConfig,
      attempt: 1,
      db: {} as any,
      operationId: 'operation-1',
      payload: payload(),
      userId: 'user-1',
    });

    expect(result).toMatchObject({
      content: data,
      isHttpMcp: true,
      shouldContinue: true,
      success: false,
    });
    expect(messageMocks.persistMCPResult).toHaveBeenCalledWith(
      'tool-message-1',
      expect.stringMatching(/^mi_/),
      data,
      error,
    );
    expect(messageMocks.updatePluginState).toHaveBeenCalledWith('tool-message-1', {
      success: false,
    });
    expect(mcpMocks.callTool).toHaveBeenCalledTimes(1);
  });

  it('dispatches a Sandbox API by name, including under the legacy identifier', async () => {
    sandboxMocks.invokeSandboxTool.mockResolvedValue({ exitCode: 2, stdout: '', success: false });

    const result = await executeConversationToolStep({
      assistantMessage,
      config: operationConfig,
      attempt: 1,
      db: {} as any,
      operationId: 'operation-1',
      payload: payload({
        apiName: 'runCommand',
        arguments: '{"command":"git status"}',
        identifier: 'lobe-code-interpreter',
      }),
      userId: 'user-1',
    });

    expect(result).toMatchObject({ shouldContinue: true, success: false });
    expect(JSON.parse(result.content)).toEqual({ exitCode: 2, stdout: '', success: false });
    expect(sandboxMocks.invokeSandboxTool).toHaveBeenCalledWith(
      expect.objectContaining({ apiName: 'runCommand', args: { command: 'git status' } }),
    );
  });

  it('persists success for a no-state Sandbox result', async () => {
    await executeConversationToolStep({
      assistantMessage,
      config: operationConfig,
      attempt: 1,
      db: {} as any,
      operationId: 'operation-1',
      payload: payload({
        apiName: 'runPython',
        arguments: '{"code":"print(1)"}',
        identifier: 'lobe-code-interpreter',
      }),
      userId: 'user-1',
    });

    expect(messageMocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { serverExecuted: true, serverToolSuccess: true },
        pluginState: { success: true },
      }),
    );
  });

  it('does not continue the model when a Sandbox call is aborted', async () => {
    const cancelled = new Error('The sandbox call was cancelled.');
    sandboxMocks.invokeSandboxTool.mockRejectedValue(cancelled);
    const signal = AbortSignal.abort('cancelled');

    await expect(
      executeConversationToolStep({
        assistantMessage,
        config: operationConfig,
        attempt: 1,
        db: {} as any,
        operationId: 'operation-1',
        payload: payload({
          apiName: 'runCommand',
          arguments: '{"command":"sleep 30"}',
          identifier: SandboxIdentifier,
        }),
        signal,
        userId: 'user-1',
      }),
    ).rejects.toBe(cancelled);

    expect(messageMocks.create).not.toHaveBeenCalled();
    expect(generationMocks.updateStep).toHaveBeenCalledWith(
      'step-1',
      expect.objectContaining({
        error: expect.objectContaining({ message: 'The sandbox call was cancelled.' }),
        status: 'failed',
      }),
    );
  });

  it('runs a legacy python call on the sandbox and continues the model', async () => {
    const result = await executeConversationToolStep({
      assistantMessage,
      config: operationConfig,
      attempt: 1,
      db: {} as any,
      operationId: 'operation-1',
      payload: payload({
        apiName: 'python',
        arguments: '{"code":"print(1)","packages":[]}',
        identifier: SandboxIdentifier,
      }),
      userId: 'user-1',
    });

    expect(result).toMatchObject({
      messageId: 'tool-message-1',
      shouldContinue: true,
      success: true,
    });
    expect(result.content).toContain('"success":true');
    expect(result.content).not.toContain('connected browser');
    expect(sandboxMocks.invokeSandboxTool).toHaveBeenCalledWith(
      expect.objectContaining({
        apiName: 'python',
        args: { code: 'print(1)', packages: [] },
        sessionId: 'session-1',
        threadId: 'thread-1',
        topicId: 'topic-1',
        userId: 'user-1',
      }),
    );
    expect(pluginMocks.findById).not.toHaveBeenCalled();
    expect(generationMocks.updateStep).toHaveBeenCalledWith(
      'step-1',
      expect.objectContaining({
        result: expect.objectContaining({ shouldContinue: true, success: true }),
        status: 'succeeded',
      }),
    );
  });

  it('replays a persisted MCP error as a failed result', async () => {
    pluginMocks.findById.mockResolvedValue({
      customParams: { mcp: { type: 'http', url: 'https://mcp.example.test' } },
    });
    messageMocks.findToolMessageByCall.mockResolvedValue({ id: 'tool-message-1' });
    messageMocks.recoverPersistedMCPResult.mockResolvedValue({
      content: '{"error":"remote tool failed"}',
      error: { message: 'remote tool failed', type: 'ToolExecutionError' },
    });

    const result = await executeConversationToolStep({
      assistantMessage,
      config: operationConfig,
      attempt: 2,
      db: {} as any,
      operationId: 'operation-1',
      payload: payload(),
      userId: 'user-1',
    });

    expect(result).toMatchObject({ isHttpMcp: true, success: false, shouldContinue: true });
    expect(mcpMocks.callTool).not.toHaveBeenCalled();
  });

  it('keeps browsing after a failed web search and stores the tool message id', async () => {
    searchMocks.search.mockResolvedValue({ content: '{"error":"search failed"}', success: false });

    const result = await executeConversationToolStep({
      assistantMessage,
      config: operationConfig,
      attempt: 1,
      db: {} as any,
      operationId: 'operation-1',
      payload: payload({
        apiName: WebBrowsingApiName.search,
        identifier: WebBrowsingManifest.identifier,
      }),
      userId: 'user-1',
    });

    expect(result).toMatchObject({
      messageId: 'tool-message-1',
      shouldContinue: true,
      success: false,
    });
    expect(messageMocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        content: '{"error":"search failed"}',
        metadata: { serverExecuted: true, serverToolSuccess: false },
        pluginState: { success: false },
        sessionId: 'session-1',
        tool_call_id: 'tool-call-1',
      }),
    );
  });

  it('persists inbox tool rows with sessionId null so queries match IS NULL', async () => {
    await executeConversationToolStep({
      assistantMessage: { ...assistantMessage, groupId: undefined, sessionId: '' },
      config: operationConfig,
      attempt: 1,
      db: {} as any,
      operationId: 'operation-1',
      payload: payload({
        apiName: WebBrowsingApiName.search,
        identifier: WebBrowsingManifest.identifier,
      }),
      userId: 'user-1',
    });

    expect(messageMocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: null,
        tool_call_id: 'tool-call-1',
      }),
    );
    expect(messageMocks.create.mock.calls[0][0].sessionId).not.toBe('');
  });

  it('updates an existing tool message instead of creating a duplicate', async () => {
    messageMocks.findToolMessageByCall.mockResolvedValue({ id: 'tool-message-existing' });

    const result = await executeConversationToolStep({
      assistantMessage,
      config: operationConfig,
      attempt: 2,
      db: {} as any,
      operationId: 'operation-1',
      payload: payload({
        apiName: WebBrowsingApiName.search,
        identifier: WebBrowsingManifest.identifier,
      }),
      userId: 'user-1',
    });

    expect(result.messageId).toBe('tool-message-existing');
    expect(messageMocks.create).not.toHaveBeenCalled();
    expect(messageMocks.update).toHaveBeenCalledWith(
      'tool-message-existing',
      expect.objectContaining({ content: '{"error":"search failed"}' }),
    );
    expect(messageMocks.updateMetadata).toHaveBeenCalledWith('tool-message-existing', {
      serverExecuted: true,
      serverToolSuccess: false,
    });
  });

  it('reuses a stable MCP invocation id across attempts so a pending fence can be stolen', async () => {
    pluginMocks.findById.mockResolvedValue({
      customParams: { mcp: { type: 'http', url: 'https://mcp.example.test' } },
    });
    mcpMocks.callTool.mockResolvedValue({ data: { content: 'ok' }, error: null });
    messageMocks.findToolMessageByCall.mockResolvedValue({ id: 'tool-message-1' });
    messageMocks.beginMCPResultInvocation.mockResolvedValue(true);
    messageMocks.persistMCPResult.mockResolvedValue(true);

    await executeConversationToolStep({
      assistantMessage,
      config: operationConfig,
      attempt: 1,
      db: {} as any,
      operationId: 'operation-1',
      payload: payload(),
      userId: 'user-1',
    });
    await executeConversationToolStep({
      assistantMessage,
      config: operationConfig,
      attempt: 4,
      db: {} as any,
      operationId: 'operation-1',
      payload: payload(),
      userId: 'user-1',
    });

    const firstId = messageMocks.beginMCPResultInvocation.mock.calls[0][1];
    expect(firstId).toMatch(/^mi_[a-f0-9]+$/);
    expect(messageMocks.beginMCPResultInvocation.mock.calls[1][1]).toBe(firstId);
    expect(messageMocks.beginMCPResultInvocation).toHaveBeenCalledWith(
      'tool-message-1',
      firstId,
      expect.objectContaining({ stalePendingMs: 90_000 }),
    );
  });

  it('does not steal an in-progress MCP invocation', async () => {
    pluginMocks.findById.mockResolvedValue({
      customParams: { mcp: { type: 'http', url: 'https://mcp.example.test' } },
    });
    messageMocks.beginMCPResultInvocation.mockResolvedValue(false);
    messageMocks.recoverPersistedMCPResult.mockResolvedValue(undefined);

    await expect(
      executeConversationToolStep({
        assistantMessage,
        config: operationConfig,
        attempt: 1,
        db: {} as any,
        operationId: 'operation-1',
        payload: payload(),
        userId: 'user-1',
      }),
    ).rejects.toThrow('already in progress');
    expect(mcpMocks.callTool).not.toHaveBeenCalled();
  });
});

describe('findUnsupportedConversationTool', () => {
  it('allows Topic History in the worker without an installed plugin', async () => {
    await expect(
      findUnsupportedConversationTool({
        config: { ...operationConfig, plugins: ['lobe-topic-history'] },
        db: {} as any,
        userId: 'user-1',
      }),
    ).resolves.toBeUndefined();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    imageMocks.resolveConfig.mockResolvedValue({ provider: 'image-provider' });
    imageMocks.resolvePayload.mockResolvedValue({ apiKey: 'server-key' });
  });

  it('allows image generation with server credentials without resolving its model', async () => {
    imageMocks.resolveConfig.mockRejectedValue(new Error('Image model is unavailable.'));

    await expect(
      findUnsupportedConversationTool({
        config: {
          imageGeneration: { model: 'image-model', parameters: {}, provider: 'image-provider' },
          model: 'model-1',
          plugins: [DalleManifest.identifier],
          provider: 'provider-1',
        },
        db: {} as any,
        userId: 'user-1',
      }),
    ).resolves.toBeUndefined();
    expect(imageMocks.resolvePayload).toHaveBeenCalledWith({
      db: {},
      provider: 'image-provider',
      userId: 'user-1',
    });
    expect(imageMocks.resolveConfig).not.toHaveBeenCalled();
  });

  it('defers image generation without resolving its model when no snapshot exists', async () => {
    imageMocks.resolveConfig.mockRejectedValue(
      new Error('No image generation model is configured for this user.'),
    );

    await expect(
      findUnsupportedConversationTool({
        config: {
          model: 'model-1',
          plugins: [DalleManifest.identifier],
          provider: 'provider-1',
        },
        db: {} as any,
        userId: 'user-1',
      }),
    ).resolves.toBeUndefined();
    expect(imageMocks.resolveConfig).not.toHaveBeenCalled();
    expect(imageMocks.resolvePayload).not.toHaveBeenCalled();
  });

  it('defers an unavailable image model until tool invocation when credentials are missing', async () => {
    imageMocks.resolveConfig.mockRejectedValue(new Error('Image model is unavailable.'));
    imageMocks.resolvePayload.mockRejectedValue(
      new TRPCError({ code: 'PRECONDITION_FAILED', message: 'No server credentials' }),
    );

    await expect(
      findUnsupportedConversationTool({
        config: {
          imageGeneration: { model: 'removed-model', parameters: {}, provider: 'image-provider' },
          model: 'model-1',
          plugins: [DalleManifest.identifier],
          provider: 'provider-1',
        },
        db: {} as any,
        userId: 'user-1',
      }),
    ).resolves.toMatchObject({
      deferReason: 'fetch_on_client',
      identifier: DalleManifest.identifier,
    });
    expect(imageMocks.resolveConfig).not.toHaveBeenCalled();
  });

  it('defers image generation when its provider requires browser credentials', async () => {
    imageMocks.resolvePayload.mockRejectedValue(
      new TRPCError({ code: 'PRECONDITION_FAILED', message: 'No server credentials' }),
    );
    await expect(
      findUnsupportedConversationTool({
        config: {
          imageGeneration: { model: 'image-model', parameters: {}, provider: 'image-provider' },
          model: 'model-1',
          plugins: [DalleManifest.identifier],
          provider: 'provider-1',
        },
        db: {} as any,
        userId: 'user-1',
      }),
    ).resolves.toMatchObject({
      deferReason: 'fetch_on_client',
      identifier: DalleManifest.identifier,
    });
  });

  it('rethrows a missing managed OpenAI Image key instead of deferring to the browser', async () => {
    const error = new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'OpenAI Image is not configured. Set OPENAIIMAGE_API_KEY to use it.',
    });
    imageMocks.resolvePayload.mockRejectedValueOnce(error);

    await expect(
      findUnsupportedConversationTool({
        config: {
          imageGeneration: { model: 'gpt-image-2', parameters: {}, provider: 'openaiimage' },
          model: 'model-1',
          plugins: [DalleManifest.identifier],
          provider: 'provider-1',
        },
        db: {} as any,
        userId: 'user-1',
      }),
    ).rejects.toBe(error);
  });

  it('allows the code interpreter on enqueue for the sidecar runtime', async () => {
    await expect(
      findUnsupportedConversationTool({
        config: {
          model: 'model-1',
          plugins: [SandboxIdentifier],
          provider: 'provider-1',
        },
        db: {} as any,
        userId: 'user-1',
      }),
    ).resolves.toBeUndefined();
  });

  it('allows image generation with server credentials when code interpreter is also enabled', async () => {
    await expect(
      findUnsupportedConversationTool({
        config: {
          imageGeneration: { model: 'image-model', parameters: {}, provider: 'image-provider' },
          model: 'model-1',
          plugins: [SandboxIdentifier, DalleManifest.identifier],
          provider: 'provider-1',
        },
        db: {} as any,
        userId: 'user-1',
      }),
    ).resolves.toBeUndefined();
  });

  it('allows prompt-only artifacts on the durable worker', async () => {
    await expect(
      findUnsupportedConversationTool({
        config: {
          model: 'model-1',
          plugins: [ArtifactsManifest.identifier],
          provider: 'provider-1',
        },
        db: {} as any,
        userId: 'user-1',
      }),
    ).resolves.toBeUndefined();
  });

  it('allows HTTP MCP and defers non-HTTP plugins', async () => {
    pluginMocks.findById.mockReset();
    pluginMocks.findById
      .mockResolvedValueOnce({
        customParams: { mcp: { type: 'http', url: 'https://mcp.example.test' } },
      })
      .mockResolvedValueOnce({
        customParams: { mcp: { type: 'stdio' } },
      });

    await expect(
      findUnsupportedConversationTool({
        config: { model: 'model-1', plugins: ['mcp-http'], provider: 'provider-1' },
        db: {} as any,
        userId: 'user-1',
      }),
    ).resolves.toBeUndefined();
    await expect(
      findUnsupportedConversationTool({
        config: { model: 'model-1', plugins: ['mcp-stdio'], provider: 'provider-1' },
        db: {} as any,
        userId: 'user-1',
      }),
    ).resolves.toMatchObject({ identifier: 'mcp-stdio' });
  });
});
