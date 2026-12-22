/** @vitest-environment node */
import { LOADING_FLAT } from '@lobechat/const';
import type { UIChatMessage } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UserModel } from '@/database/models/user';
import { SandboxIdentifier } from '@/tools/sandbox/const';
import * as compactionHelpers from '@/helpers/contextCompaction';
import {
  ConversationWriteRejectedError,
  getConversationVersion,
  withConversationWriteLockOrThrow,
} from '@/server/services/conversationWriteLock';
import { persistMemoryCompactionIfCurrent } from '@/server/services/memoryCompactionPersist';
import { sanitizeServerToolMessagesForClient } from '@/server/services/serverToolMessage';

import {
  CONVERSATION_GENERATION_MAX_IDENTICAL_TOOL_CALLS,
  CONVERSATION_GENERATION_MAX_TOOL_TURNS,
  titleTranscriptRetryDelayMs,
} from './constants';
import {
  CONVERSATION_GENERATION_STOP_REASON,
  CONVERSATION_GENERATION_TOOL_PAUSE,
  CONVERSATION_GENERATION_TURN_COMPLETE,
  TOOL_PAUSE_INSTRUCTION,
  canonicalToolBatchKey,
  excludeOwnedAssistantMessages,
  executeConversationGeneration,
  getSupervisorTerminalOutcome,
  isContextLengthOverflowError,
  resolveChatResumeAction,
  resolveToolLoopStopReason,
  shouldCreateToolContinuation,
  shouldGenerateConversationTitle,
  summarizeInlineCompaction,
  UpstreamCompletionError,
} from './execute';
import { loadConversationRuntimeState } from './credentials';
import { buildConversationChatPayload } from './payload';
import { consumeProtocolResponse } from './stream';
import * as toolDiagnostics from './toolDiagnostics';
import { executeConversationToolStep, resolveConversationToolHttpMcp } from './tools';

const modelMocks = vi.hoisted(() => ({
  appendSupervisorChildMessageId: vi.fn(),
  bumpRevision: vi.fn(),
  claimForProcessing: vi.fn(),
  create: vi.fn(),
  finalizeActive: vi.fn(),
  findActiveByLane: vi.fn(),
  findById: vi.fn(),
  findByIdempotencyKey: vi.fn(),
  findMaxLaneGeneration: vi.fn(),
  insertEvent: vi.fn(),
  isSupersededByLaneGeneration: vi.fn(),
  markForRetry: vi.fn(),
  markPlaceholdersCleaned: vi.fn(),
  touchHeartbeat: vi.fn(),
  update: vi.fn(),
}));

const messageMocks = vi.hoisted(() => ({
  create: vi.fn(),
  findById: vi.fn(),
  findToolMessageByCall: vi.fn(),
  lockCompactionCandidateRows: vi.fn(),
  query: vi.fn(),
  queryMainTopicBoundaryRows: vi.fn(),
  update: vi.fn(),
  updateMetadata: vi.fn(),
  updateMessageRAG: vi.fn(),
  updateTranslate: vi.fn(),
}));

const agentMocks = vi.hoisted(() => ({
  findBySessionId: vi.fn(),
  getAgentConfigById: vi.fn(),
}));

const chatGroupMocks = vi.hoisted(() => ({
  findById: vi.fn(),
  getEnabledGroupAgents: vi.fn(),
}));

const aiChatMocks = vi.hoisted(() => ({
  getMessagesAndTopics: vi.fn(),
}));

const topicMocks = vi.hoisted(() => ({
  findById: vi.fn(),
  update: vi.fn(),
}));

const runtimeMocks = vi.hoisted(() => ({
  chat: vi.fn(),
  generateObject: vi.fn(),
}));

const serviceMocks = vi.hoisted(() => ({
  enqueue: vi.fn(),
  enqueueConversationGenerationJob: vi.fn(),
  enqueueInTransaction: vi.fn(),
}));
const generationDebugMocks = vi.hoisted(() => ({
  hashGenerationDebugValue: vi.fn((value: string) => `hash:${value}`),
  logGenerationDebugSafe: vi.fn(),
}));
const compactionDebugMocks = vi.hoisted(() => ({
  logCompactionDebugSafe: vi.fn(),
}));
const userMocks = vi.hoisted(() => ({
  getUserState: vi.fn(),
}));

vi.mock('@/libs/logger/generationDebug', () => ({
  hashGenerationDebugValue: generationDebugMocks.hashGenerationDebugValue,
  logGenerationDebugSafe: generationDebugMocks.logGenerationDebugSafe,
}));
vi.mock('@/libs/logger/compactionDebug', () => ({
  logCompactionDebugSafe: compactionDebugMocks.logCompactionDebugSafe,
}));
vi.mock('./queue', () => ({
  ConversationQueueService: class {
    constructor(private db: unknown) {}
    finishReply = (_operation: unknown, finish: (db: unknown) => Promise<unknown>) =>
      finish(this.db);
  },
}));

vi.mock('./service', () => ({
  ConversationGenerationService: class {
    enqueue = serviceMocks.enqueue;
    enqueueInTransaction = serviceMocks.enqueueInTransaction;
  },
  enqueueConversationGenerationJob: serviceMocks.enqueueConversationGenerationJob,
}));

vi.mock('@/database/models/conversationGeneration', () => ({
  ConversationGenerationModel: class {
    appendSupervisorChildMessageId = modelMocks.appendSupervisorChildMessageId;
    bumpRevision = modelMocks.bumpRevision;
    claimForProcessing = modelMocks.claimForProcessing;
    create = modelMocks.create;
    finalizeActive = modelMocks.finalizeActive;
    findActiveByLane = modelMocks.findActiveByLane;
    findById = modelMocks.findById;
    findByIdempotencyKey = modelMocks.findByIdempotencyKey;
    findMaxLaneGeneration = modelMocks.findMaxLaneGeneration;
    insertEvent = modelMocks.insertEvent;
    isSupersededByLaneGeneration = modelMocks.isSupersededByLaneGeneration;
    markForRetry = modelMocks.markForRetry;
    markPlaceholdersCleaned = modelMocks.markPlaceholdersCleaned;
    touchHeartbeat = modelMocks.touchHeartbeat;
    update = modelMocks.update;
  },
}));

vi.mock('@/database/models/agent', () => ({
  AgentModel: class {
    findBySessionId = agentMocks.findBySessionId;
    getAgentConfigById = agentMocks.getAgentConfigById;
  },
}));
vi.mock('@/database/models/chatGroup', () => ({
  ChatGroupModel: class {
    findById = chatGroupMocks.findById;
    getEnabledGroupAgents = chatGroupMocks.getEnabledGroupAgents;
  },
}));
vi.mock('@/database/models/message', () => ({
  MessageModel: class {
    create = messageMocks.create;
    replaceMessageQuery = async () => ({ id: 'query' });
    updateMessageRAG = messageMocks.updateMessageRAG;
    findById = messageMocks.findById;
    findToolMessageByCall = messageMocks.findToolMessageByCall;
    lockCompactionCandidateRows = messageMocks.lockCompactionCandidateRows;
    query = messageMocks.query;
    queryMainTopicBoundaryRows = messageMocks.queryMainTopicBoundaryRows;
    update = messageMocks.update;
    updateMetadata = messageMocks.updateMetadata;
    updateTranslate = messageMocks.updateTranslate;
  },
}));
vi.mock('@/database/models/thread', () => ({
  ThreadModel: class {
    findById = vi.fn();
  },
}));
vi.mock('@/database/models/topic', () => ({
  TopicModel: class {
    findById = topicMocks.findById;
    update = topicMocks.update;
  },
}));
vi.mock('@/database/models/user', () => ({
  UserModel: class {
    static findById = vi.fn();
    getUserState = userMocks.getUserState;
  },
}));
vi.mock('@/server/services/knowledge/search', () => ({
  messageScope: async () => ({ automatic: true, notebooks: ['assistant'] }),
  retrieveKnowledge: async () => ({
    chunks: [{ id: 'retrieved-chunk', text: 'RETRIEVED_FACT', similarity: 0.8 }],
    stats: { selectedCount: 1 },
  }),
}));
vi.mock('@/database/models/embedding', () => ({
  EmbeddingModel: class {
    async create() {
      return 'vector';
    }
  },
}));
vi.mock('@/server/services/rag/embedding', () => ({
  RagEmbeddingService: class {
    async embed() {
      return [[1, 2, 3]];
    }
  },
  resolveRagEmbeddingConfig: vi.fn(async () => ({
    config: {},
    fingerprint: 'test-fingerprint',
  })),
}));
vi.mock('@lobechat/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@lobechat/prompts')>()),
  knowledgeBaseQAPrompts: () => 'RETRIEVED_FACT',
}));
vi.mock('@/server/services/aiChat', () => ({
  AiChatService: class {
    getMessagesAndTopics = aiChatMocks.getMessagesAndTopics;
  },
}));
vi.mock('@/server/services/conversationWriteLock', () => ({
  ConversationWriteRejectedError: class extends Error {
    constructor() {
      super('Conversation write was rejected because conversation history was cleared.');
      this.name = 'ConversationWriteRejectedError';
    }
  },
  getConversationVersion: vi.fn().mockResolvedValue(1),
  withConversationWriteLockOrThrow: vi.fn(),
}));
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeWithUserPayload: vi.fn(() => ({
    chat: runtimeMocks.chat,
    generateObject: runtimeMocks.generateObject,
  })),
}));
vi.mock('./credentials', () => ({
  loadConversationRuntimeState: vi.fn().mockResolvedValue({}),
  resolveConversationRuntimePayload: vi.fn().mockResolvedValue({ runtimeProvider: 'openai' }),
}));
vi.mock('./payload', () => ({
  buildConversationChatPayload: vi.fn().mockResolvedValue({ payload: { messages: [] } }),
}));
vi.mock('./stream', async () => {
  const actual = await vi.importActual<typeof import('./stream')>('./stream');
  return {
    ...actual,
    consumeProtocolResponse: vi.fn(),
  };
});
vi.mock('./tools', () => ({
  executeConversationToolStep: vi.fn(),
  resolveConversationToolHttpMcp: vi.fn().mockResolvedValue(false),
}));

describe('conversation generation workflow guards', () => {
  it('stops before creating a placeholder when the tool-turn budget is exhausted', () => {
    expect(shouldCreateToolContinuation(0, true)).toBe(false);
    expect(shouldCreateToolContinuation(1, true)).toBe(true);
    expect(shouldCreateToolContinuation(8, false)).toBe(false);
    expect(resolveToolLoopStopReason(0, true)).toBe('tool_cap');
    expect(resolveToolLoopStopReason(1, false)).toBe('tool_shouldContinue_false');
    expect(resolveToolLoopStopReason(0, false)).toBe('tool_cap');
    expect(resolveToolLoopStopReason(1, true)).toBeUndefined();
    expect(
      resolveToolLoopStopReason(1, true, CONVERSATION_GENERATION_MAX_IDENTICAL_TOOL_CALLS - 1),
    ).toBeUndefined();
    expect(
      resolveToolLoopStopReason(1, true, CONVERSATION_GENERATION_MAX_IDENTICAL_TOOL_CALLS),
    ).toBe('tool_stall');
    expect(
      resolveToolLoopStopReason(1, false, CONVERSATION_GENERATION_MAX_IDENTICAL_TOOL_CALLS),
    ).toBe('tool_shouldContinue_false');
    expect(
      resolveToolLoopStopReason(0, true, CONVERSATION_GENERATION_MAX_IDENTICAL_TOOL_CALLS),
    ).toBe('tool_cap');
  });

  it('treats argument key order as the same tool call and a changed value as a new one', () => {
    const search = (args: string) => ({
      apiName: 'search',
      arguments: args,
      identifier: 'plugin',
    });
    expect(canonicalToolBatchKey([search('{"b":1,"a":2}')])).toBe(
      canonicalToolBatchKey([search('{"a":2,"b":1}')]),
    );
    expect(canonicalToolBatchKey([search('{"a":2}')])).not.toBe(
      canonicalToolBatchKey([search('{"a":3}')]),
    );
    expect(
      canonicalToolBatchKey([
        search('{"q":"one"}'),
        { apiName: 'python', arguments: '{"code":"print(1)"}', identifier: 'code' },
      ]),
    ).toBe(
      canonicalToolBatchKey([
        { apiName: 'python', arguments: '{"code":"print(1)"}', identifier: 'code' },
        search('{"q":"one"}'),
      ]),
    );
    expect(canonicalToolBatchKey([search('not-json')])).toBe(
      canonicalToolBatchKey([search('not-json')]),
    );
  });

  it('only generates titles for explicit, welcome-safe new or untitled topics', () => {
    expect(shouldGenerateConversationTitle({ title: '' })).toBe(true);
    expect(shouldGenerateConversationTitle({ title: 'Existing title' })).toBe(false);
    expect(
      shouldGenerateConversationTitle({ force: true, title: 'Temporary new-topic title' }),
    ).toBe(true);
    expect(
      shouldGenerateConversationTitle({ force: true, isWelcomeQuestion: true, title: '' }),
    ).toBe(false);
  });

  it('propagates a nested group-agent terminal outcome instead of reporting supervisor success', () => {
    expect(
      getSupervisorTerminalOutcome({
        error: { message: 'agent failed', type: 'GroupAgentError' },
        status: 'failed',
      }),
    ).toMatchObject({ status: 'failed' });
    expect(getSupervisorTerminalOutcome({ status: 'cancelled' })).toMatchObject({
      status: 'cancelled',
    });
    expect(getSupervisorTerminalOutcome({ status: 'succeeded' })).toBeUndefined();
    expect(getSupervisorTerminalOutcome({ status: 'retrying' })).toBeUndefined();
  });

  it('excludes the owned assistant from model history', () => {
    expect(
      excludeOwnedAssistantMessages(
        [
          { content: 'hi', id: 'user-1', role: 'user' },
          { content: '...', id: 'assistant-1', role: 'assistant' },
        ] as any,
        'assistant-1',
      ).map((item) => item.id),
    ).toEqual(['user-1']);
  });

  it('resumes a tool-bearing assistant instead of calling the model on that row', () => {
    expect(resolveChatResumeAction({ content: 'done', tools: [{ id: 'call-1' }] })).toBe(
      'continue-tools',
    );
    expect(resolveChatResumeAction({ content: 'checkpointed partial', tools: [] })).toBe(
      'generate',
    );
    expect(
      resolveChatResumeAction({
        content: 'final answer',
        metadata: { [CONVERSATION_GENERATION_TURN_COMPLETE]: true },
        tools: [],
      }),
    ).toBe('complete');
    expect(resolveChatResumeAction({ content: '...' })).toBe('generate');
  });

  it('treats DeepSeek-style context-length ProviderBizError as non-retryable', () => {
    expect(
      isContextLengthOverflowError(
        new UpstreamCompletionError({
          message:
            "This model's maximum context length is 1048576 tokens. However, you requested 1832697 tokens (1830049 in the messages, 2648 in the completion).",
          type: 'ProviderBizError',
        }),
      ),
    ).toBe(true);
    expect(
      isContextLengthOverflowError(
        new UpstreamCompletionError({ message: 'upstream rejected the request', type: 'StreamChunkError' }),
      ),
    ).toBe(false);
  });
});

describe('executeConversationGeneration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    serviceMocks.enqueueConversationGenerationJob.mockResolvedValue('job-delayed');
    modelMocks.update.mockResolvedValue({ revision: 1, status: 'cancelled' });
    modelMocks.bumpRevision.mockResolvedValue({ revision: 1, status: 'cancelled' });
    modelMocks.finalizeActive.mockResolvedValue({ revision: 1, status: 'cancelled' });
    modelMocks.insertEvent.mockResolvedValue({ id: 1 });
    modelMocks.isSupersededByLaneGeneration.mockResolvedValue(false);
    modelMocks.touchHeartbeat.mockResolvedValue({ status: 'processing' });
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({ messages: [], topics: [] });
    topicMocks.findById.mockResolvedValue(undefined);
    topicMocks.update.mockResolvedValue(undefined);
    messageMocks.findById.mockResolvedValue(undefined);
    messageMocks.update.mockResolvedValue(undefined);
    messageMocks.updateMetadata.mockResolvedValue(undefined);
    messageMocks.create.mockResolvedValue({ id: 'msg-new', content: '...' });
    runtimeMocks.chat.mockResolvedValue(new Response());
    runtimeMocks.generateObject.mockResolvedValue([]);
  });

  it('finalizes cancelled operations before claiming a worker slot', async () => {
    modelMocks.findById.mockResolvedValue({
      cancelRequestedAt: new Date('2026-08-17T00:00:00.000Z'),
      id: 'cgo_cancelled',
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    });

    await executeConversationGeneration({
      db: {} as any,
      operationId: 'cgo_cancelled',
      userId: 'user-1',
    });

    expect(modelMocks.claimForProcessing).not.toHaveBeenCalled();
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      'cgo_cancelled',
      'cancelled',
      undefined,
      expect.objectContaining({ attempt: undefined }),
    );
    expect(modelMocks.insertEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: 'cgo_cancelled',
        type: 'done',
      }),
    );
  });

  it('returns without claiming when the operation is already terminal', async () => {
    modelMocks.findById.mockResolvedValue({
      id: 'cgo_done',
      status: 'succeeded',
      userId: 'user-1',
    });

    await executeConversationGeneration({
      db: {} as any,
      operationId: 'cgo_done',
      userId: 'user-1',
    });

    expect(modelMocks.claimForProcessing).not.toHaveBeenCalled();
    expect(modelMocks.finalizeActive).not.toHaveBeenCalled();
  });

  it('finalizes a cancelling row when claim loses the race', async () => {
    modelMocks.findById
      .mockResolvedValueOnce({
        id: 'cgo_claim_race',
        revision: 0,
        status: 'pending',
        userId: 'user-1',
      })
      .mockResolvedValueOnce({
        cancelRequestedAt: new Date('2026-08-18T00:00:00.000Z'),
        id: 'cgo_claim_race',
        revision: 1,
        status: 'cancelling',
        userId: 'user-1',
      });
    modelMocks.claimForProcessing.mockResolvedValue(undefined);

    await executeConversationGeneration({
      db: {} as any,
      operationId: 'cgo_claim_race',
      userId: 'user-1',
    });

    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      'cgo_claim_race',
      'cancelled',
      undefined,
      expect.objectContaining({ attempt: undefined }),
    );
  });

  it('clears tracked supervisor children when cancelling before claim', async () => {
    const child = { content: LOADING_FLAT, id: 'child-pending' };
    messageMocks.findById.mockImplementation(async (id) => (id === child.id ? child : undefined));
    messageMocks.update.mockImplementation(async (id, value) => {
      if (id === child.id) Object.assign(child, value);
    });
    modelMocks.findById.mockResolvedValue({
      cancelRequestedAt: new Date('2026-08-17T00:00:00.000Z'),
      config: {
        model: 'test-model',
        provider: 'test-provider',
        supervisorChildMessageIds: [child.id],
      },
      id: 'cgo_cancelled_children',
      revision: 0,
      status: 'cancelling',
      userId: 'user-1',
    });

    await executeConversationGeneration({
      db: {} as any,
      operationId: 'cgo_cancelled_children',
      userId: 'user-1',
    });

    expect(child.content).toBe('');
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      'cgo_cancelled_children',
      'cancelled',
      undefined,
      expect.anything(),
    );
  });

  it('finalizes superseded operations without executing', async () => {
    modelMocks.findById.mockResolvedValue({
      id: 'cgo_old',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    });
    modelMocks.claimForProcessing.mockResolvedValue({
      id: 'cgo_old',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'processing',
      userId: 'user-1',
    });
    modelMocks.isSupersededByLaneGeneration.mockResolvedValue(true);

    await executeConversationGeneration({
      db: {} as any,
      operationId: 'cgo_old',
      userId: 'user-1',
    });

    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      'cgo_old',
      'cancelled',
      expect.objectContaining({ type: 'Superseded' }),
      expect.objectContaining({ attempt: undefined, laneGeneration: 1 }),
    );
  });

  it('returns retryable failures to pending and rethrows for Graphile backoff', async () => {
    const pending = {
      attempt: 0,
      config: { model: 'test-model', provider: 'test-provider', title: { topicId: 'topic-1' } },
      id: 'cgo_retry',
      kind: 'topic_title',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      topicId: 'topic-1',
      userId: 'user-1',
    };
    const processing = { ...pending, attempt: 1, status: 'processing' };
    modelMocks.findById
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(processing)
      .mockResolvedValueOnce(processing);
    modelMocks.claimForProcessing.mockResolvedValue(processing);
    modelMocks.markForRetry.mockResolvedValue({
      ...processing,
      revision: 2,
      status: 'pending',
    });
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: [{ content: 'hello there', id: 'msg-user-1', role: 'user' }],
      topics: [],
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: '',
      error: { message: 'upstream rejected the request', type: 'StreamChunkError' },
    });

    await expect(
      executeConversationGeneration({
        db: {} as any,
        operationId: pending.id,
        userId: pending.userId,
      }),
    ).rejects.toThrow();

    expect(modelMocks.markForRetry).toHaveBeenCalledWith(
      pending.id,
      expect.objectContaining({ type: 'GenerationError' }),
      1,
    );
    expect(modelMocks.insertEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: pending.id,
        payload: expect.objectContaining({ status: 'pending' }),
        revision: 2,
        type: 'status',
      }),
    );
  });

  it('keeps the provider message when a runtime throws a plain error payload', async () => {
    const pending = {
      attempt: 0,
      config: { model: 'claude-sonnet-5-5', provider: 'anthropic', title: { topicId: 'topic-1' } },
      id: 'cgo_payload_error',
      kind: 'topic_title',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      topicId: 'topic-1',
      userId: 'user-1',
    };
    const processing = { ...pending, attempt: 1, status: 'processing' };
    modelMocks.findById
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(processing)
      .mockResolvedValueOnce(processing);
    modelMocks.claimForProcessing.mockResolvedValue(processing);
    modelMocks.markForRetry.mockResolvedValue({ ...processing, revision: 2, status: 'pending' });
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: [{ content: 'hello there', id: 'msg-user-1', role: 'user' }],
      topics: [],
    });
    const providerError = {
      endpoint: 'https://api.anthropic.com',
      error: {
        message: 'messages.1.content.0: Invalid `signature` in `thinking` block.',
        type: 'invalid_request_error',
      },
      errorType: 'ProviderBizError',
      provider: 'anthropic',
    };
    runtimeMocks.chat.mockRejectedValueOnce(providerError);

    await expect(
      executeConversationGeneration({
        db: {} as any,
        operationId: pending.id,
        userId: pending.userId,
      }),
    ).rejects.toThrow('anthropic: messages.1.content.0: Invalid `signature` in `thinking` block.');

    expect(modelMocks.markForRetry).toHaveBeenCalledWith(
      pending.id,
      {
        body: providerError,
        message: 'anthropic: messages.1.content.0: Invalid `signature` in `thinking` block.',
        type: 'GenerationError',
      },
      1,
    );
  });

  it('finalizes a failure after the configured final attempt', async () => {
    const pending = {
      attempt: 7,
      config: { model: 'test-model', provider: 'test-provider', title: { topicId: 'topic-1' } },
      id: 'cgo_final_attempt',
      kind: 'topic_title',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      topicId: 'topic-1',
      userId: 'user-1',
    };
    const processing = { ...pending, attempt: 8, status: 'processing' };
    modelMocks.findById
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(processing)
      .mockResolvedValueOnce(processing);
    modelMocks.claimForProcessing.mockResolvedValue(processing);
    modelMocks.finalizeActive.mockResolvedValue({
      ...processing,
      revision: 2,
      status: 'failed',
    });
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: [{ content: 'hello there', id: 'msg-user-1', role: 'user' }],
      topics: [],
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: '',
      error: { message: 'upstream rejected the request', type: 'StreamChunkError' },
    });

    await executeConversationGeneration({
      db: {} as any,
      operationId: pending.id,
      userId: pending.userId,
    });

    expect(modelMocks.markForRetry).not.toHaveBeenCalled();
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      pending.id,
      'failed',
      expect.objectContaining({ type: 'GenerationError' }),
      { attempt: 8, laneGeneration: 1 },
    );
  });

  it('retries title generation without calling the model when the scoped transcript is empty', async () => {
    const pending = {
      attempt: 0,
      config: { model: 'test-model', provider: 'test-provider', title: { topicId: 'topic-1' } },
      id: 'cgo_empty_title',
      kind: 'topic_title',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      topicId: 'topic-1',
      userId: 'user-1',
    };
    const processing = { ...pending, attempt: 1, status: 'processing' };
    modelMocks.findById
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(processing)
      .mockResolvedValueOnce(processing);
    modelMocks.claimForProcessing.mockResolvedValue(processing);
    modelMocks.markForRetry.mockResolvedValue({
      ...processing,
      revision: 2,
      status: 'pending',
    });
    topicMocks.findById.mockResolvedValue({ id: 'topic-1', title: '' });
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({ messages: [], topics: [] });

    await executeConversationGeneration({
      db: {} as any,
      operationId: pending.id,
      userId: pending.userId,
    });

    expect(runtimeMocks.chat).not.toHaveBeenCalled();
    expect(modelMocks.finalizeActive).not.toHaveBeenCalled();
    expect(aiChatMocks.getMessagesAndTopics).toHaveBeenCalledWith(
      expect.objectContaining({
        omitSessionFilter: true,
        topicId: 'topic-1',
      }),
    );
    expect(modelMocks.markForRetry).toHaveBeenCalledWith(
      pending.id,
      expect.objectContaining({
        message: expect.stringContaining('Topic transcript is empty'),
        type: 'GenerationError',
      }),
      1,
    );
    expect(serviceMocks.enqueueConversationGenerationJob).toHaveBeenCalledWith(
      expect.anything(),
      { operationId: pending.id, userId: pending.userId },
      expect.objectContaining({
        jobKey: `${pending.id}:title-empty:1`,
        runAt: expect.any(Date),
      }),
    );
    expect(modelMocks.update).toHaveBeenCalledWith(pending.id, { workerJobId: 'job-delayed' });
    expect(generationDebugMocks.logGenerationDebugSafe).toHaveBeenCalledWith(
      'execute_transcript_loaded',
      expect.objectContaining({
        hasTopicId: true,
        kind: 'topic_title',
        omitSessionFilter: true,
        persistedSessionNull: true,
        transcriptCount: 0,
      }),
    );
    expect(generationDebugMocks.logGenerationDebugSafe).toHaveBeenCalledWith(
      'execute_retrying',
      expect.objectContaining({
        attempt: 1,
        errorClass: 'TitleTranscriptEmptyError',
        kind: 'topic_title',
      }),
    );
  });

  it('retries title generation when scoped messages only contain blank content', async () => {
    const pending = {
      attempt: 0,
      config: { model: 'test-model', provider: 'test-provider', title: { topicId: 'topic-1' } },
      id: 'cgo_blank_title',
      kind: 'topic_title',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      topicId: 'topic-1',
      userId: 'user-1',
    };
    const processing = { ...pending, attempt: 1, status: 'processing' };
    modelMocks.findById
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(processing)
      .mockResolvedValueOnce(processing);
    modelMocks.claimForProcessing.mockResolvedValue(processing);
    modelMocks.markForRetry.mockResolvedValue({
      ...processing,
      revision: 2,
      status: 'pending',
    });
    topicMocks.findById.mockResolvedValue({ id: 'topic-1', title: '' });
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: [{ content: '   ', id: 'msg-user-1', role: 'user' }],
      topics: [],
    });

    await executeConversationGeneration({
      db: {} as any,
      operationId: pending.id,
      userId: pending.userId,
    });

    expect(runtimeMocks.chat).not.toHaveBeenCalled();
    expect(modelMocks.finalizeActive).not.toHaveBeenCalled();
    expect(modelMocks.markForRetry).toHaveBeenCalledWith(
      pending.id,
      expect.objectContaining({ type: 'GenerationError' }),
      1,
    );
    expect(serviceMocks.enqueueConversationGenerationJob).toHaveBeenCalledWith(
      expect.anything(),
      { operationId: pending.id, userId: pending.userId },
      expect.objectContaining({
        jobKey: `${pending.id}:title-empty:1`,
        runAt: expect.any(Date),
      }),
    );
  });

  it('surfaces the upstream error type in the persisted title failure', async () => {
    const pending = {
      attempt: 0,
      config: { model: 'test-model', provider: 'test-provider', title: { topicId: 'topic-1' } },
      id: 'cgo_error_type',
      kind: 'topic_title',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      topicId: 'topic-1',
      userId: 'user-1',
    };
    const processing = { ...pending, attempt: 1, status: 'processing' };
    modelMocks.findById
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(processing)
      .mockResolvedValueOnce(processing);
    modelMocks.claimForProcessing.mockResolvedValue(processing);
    modelMocks.markForRetry.mockResolvedValue({
      ...processing,
      revision: 2,
      status: 'pending',
    });
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: [{ content: 'hello there', id: 'msg-user-1', role: 'user' }],
      topics: [],
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: '',
      error: {
        message: "the message at position 1 with role 'user' must not be empty",
        type: 'InvalidRequestError',
      },
    });

    await expect(
      executeConversationGeneration({
        db: {} as any,
        operationId: pending.id,
        userId: pending.userId,
      }),
    ).rejects.toThrow(
      "the message at position 1 with role 'user' must not be empty [InvalidRequestError]",
    );

    expect(modelMocks.markForRetry).toHaveBeenCalledWith(
      pending.id,
      expect.objectContaining({
        message:
          "the message at position 1 with role 'user' must not be empty [InvalidRequestError]",
        type: 'GenerationError',
      }),
      1,
    );
  });

  it('does not double-encode the error type when it is already in the message', async () => {
    const pending = {
      attempt: 0,
      config: { model: 'test-model', provider: 'test-provider', title: { topicId: 'topic-1' } },
      id: 'cgo_error_dedupe',
      kind: 'topic_title',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      topicId: 'topic-1',
      userId: 'user-1',
    };
    const processing = { ...pending, attempt: 1, status: 'processing' };
    modelMocks.findById
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(processing)
      .mockResolvedValueOnce(processing);
    modelMocks.claimForProcessing.mockResolvedValue(processing);
    modelMocks.markForRetry.mockResolvedValue({
      ...processing,
      revision: 2,
      status: 'pending',
    });
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: [{ content: 'hello there', id: 'msg-user-1', role: 'user' }],
      topics: [],
    });
    // Resolver fallback shape: the type is already embedded in the message.
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: '',
      error: { message: 'moonshot: ProviderBizError', type: 'ProviderBizError' },
    });

    await expect(
      executeConversationGeneration({
        db: {} as any,
        operationId: pending.id,
        userId: pending.userId,
      }),
    ).rejects.toThrow('moonshot: ProviderBizError');

    expect(modelMocks.markForRetry).toHaveBeenCalledWith(
      pending.id,
      expect.objectContaining({
        message: 'moonshot: ProviderBizError',
        type: 'GenerationError',
      }),
      1,
    );
  });

  it('rethrows when claim misses a stale processing row', async () => {
    const stale = {
      heartbeatAt: new Date('2020-01-01T00:00:00.000Z'),
      id: 'cgo_stale',
      status: 'processing',
      userId: 'user-1',
    };
    modelMocks.findById.mockResolvedValue(stale);
    modelMocks.claimForProcessing.mockResolvedValue(undefined);

    await expect(
      executeConversationGeneration({
        db: {} as any,
        operationId: stale.id,
        userId: stale.userId,
      }),
    ).rejects.toThrow('Stale conversation generation is still marked processing.');
  });
});

const runOperation = async (
  row: Record<string, unknown>,
  options?: { preserveUpdate?: boolean },
) => {
  row.status = 'processing';
  row.attempt = (row.attempt as number) || 1;
  modelMocks.findById.mockImplementation(async () => ({ ...row }));
  modelMocks.claimForProcessing.mockResolvedValue(row);
  if (!options?.preserveUpdate) {
    modelMocks.update.mockImplementation(async (_id, value) => {
      Object.assign(row, value);
      if (value?.config) row.config = value.config;
      return { ...row, revision: ((row.revision as number) || 0) + 1, status: 'processing' };
    });
  }
  modelMocks.bumpRevision.mockResolvedValue({
    ...row,
    revision: ((row.revision as number) || 0) + 1,
    status: 'processing',
  });
  await executeConversationGeneration({
    db: {} as any,
    operationId: String(row.id),
    userId: String(row.userId),
  });
  return row;
};

describe('executeConversationGeneration chat resume', () => {
  const assistant = {
    content: '...',
    error: undefined as unknown,
    id: 'asst-1',
    metadata: {} as Record<string, unknown>,
    role: 'assistant',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    assistant.content = '...';
    assistant.error = undefined;
    assistant.metadata = {};
    modelMocks.insertEvent.mockResolvedValue({ id: 1 });
    modelMocks.isSupersededByLaneGeneration.mockResolvedValue(false);
    modelMocks.touchHeartbeat.mockResolvedValue({ status: 'processing' });
    modelMocks.markForRetry.mockImplementation(async (id, error, attempt) => ({
      attempt,
      error,
      id,
      revision: 4,
      status: 'pending',
    }));
    modelMocks.finalizeActive.mockImplementation(async (id, status) => ({
      id,
      revision: 5,
      status,
    }));
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: [{ content: 'hi', id: 'user-1', role: 'user' }],
      topics: [],
    });
    messageMocks.findById.mockImplementation(async (id) =>
      id === assistant.id ? { ...assistant, metadata: { ...assistant.metadata } } : undefined,
    );
    messageMocks.update.mockImplementation(async (id, value) => {
      if (id === assistant.id) Object.assign(assistant, value);
    });
    messageMocks.updateMetadata.mockImplementation(async (id, value) => {
      if (id === assistant.id) assistant.metadata = { ...assistant.metadata, ...value };
    });
    runtimeMocks.chat.mockResolvedValue(new Response());
  });

  const buildOperation = (overrides: Record<string, unknown> = {}) => ({
    assistantMessageId: assistant.id,
    attempt: 0,
    config: { model: 'test-model', provider: 'test-provider' },
    id: 'cgo_test_operation',
    kind: 'chat',
    lane: 'lane-1',
    laneGeneration: 1,
    revision: 0,
    sessionId: 'session-1',
    status: 'pending',
    userId: 'user-1',
    ...overrides,
  });

  it('rejects a chat missing its saved user message before calling the model', async () => {
    const row = buildOperation({ userMessageId: 'missing-user' });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({ content: 'answer to an older prompt' });
    await runOperation(row);

    expect(runtimeMocks.chat).not.toHaveBeenCalled();
    expect(modelMocks.markForRetry).not.toHaveBeenCalled();
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({ message: expect.stringContaining('user message') }),
      expect.anything(),
    );
  });

  it('aborts an in-flight image retry when its operation is cancelled', async () => {
    vi.useFakeTimers();
    const row = buildOperation({
      config: {
        imageRetry: { messageId: 'tool-1', toolCallId: 'call-1' },
        model: 'test-model',
        provider: 'test-provider',
      },
      id: 'cgo_image_retry_cancel',
    });
    messageMocks.findById.mockImplementation(async (id) =>
      id === 'tool-1'
        ? { id, metadata: { chatImage: {} }, parentId: assistant.id, role: 'tool' }
        : id === assistant.id
          ? { ...assistant }
          : undefined,
    );
    let retrySignal: AbortSignal | undefined;
    vi.mocked(executeConversationToolStep).mockImplementationOnce(async ({ signal }) => {
      retrySignal = signal;
      row.status = 'cancelling';
      await new Promise<void>((resolve) => {
        signal!.addEventListener('abort', () => resolve(), { once: true });
      });
      return {
        content: '',
        inputHash: 'hash',
        messageId: 'tool-1',
        shouldContinue: false,
        success: false,
      };
    });

    try {
      const pending = runOperation(row);
      await vi.advanceTimersByTimeAsync(500);
      await pending;
    } finally {
      vi.useRealTimers();
    }

    expect(retrySignal?.aborted).toBe(true);
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'cancelled',
      undefined,
      expect.anything(),
    );
    expect(modelMocks.finalizeActive).not.toHaveBeenCalledWith(
      row.id,
      'succeeded',
      undefined,
      expect.anything(),
    );
  });

  it('does not start an image retry cancelled after the worker claim', async () => {
    const row = buildOperation({
      config: {
        imageRetry: { messageId: 'tool-1', toolCallId: 'call-1' },
        model: 'test-model',
        provider: 'test-provider',
      },
      id: 'cgo_image_retry_pre_cancel',
      status: 'pending',
    });
    modelMocks.findById.mockResolvedValue(row);
    modelMocks.claimForProcessing.mockResolvedValue(row);
    modelMocks.isSupersededByLaneGeneration.mockImplementationOnce(async () => {
      row.status = 'cancelling';
      return false;
    });

    await executeConversationGeneration({
      db: {} as any,
      operationId: row.id,
      userId: row.userId,
    });

    expect(executeConversationToolStep).not.toHaveBeenCalled();
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'cancelled',
      undefined,
      expect.anything(),
    );
  });

  it('does not annotate the finished parent assistant when an image retry tool step fails', async () => {
    const row = buildOperation({
      assistantMessageId: undefined,
      config: {
        imageRetry: { messageId: 'tool-1', toolCallId: 'call-1' },
        model: 'test-model',
        provider: 'test-provider',
      },
      id: 'cgo_image_retry_failure',
    });
    messageMocks.findById.mockImplementation(async (id) =>
      id === 'tool-1'
        ? { id, metadata: { chatImage: {} }, parentId: assistant.id, role: 'tool' }
        : id === assistant.id
          ? { ...assistant }
          : undefined,
    );
    vi.mocked(executeConversationToolStep).mockRejectedValueOnce(new Error('image retry failed'));
    modelMocks.markForRetry.mockResolvedValueOnce(undefined);

    await runOperation(row);

    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({ message: 'image retry failed' }),
      expect.anything(),
    );
    expect(messageMocks.update).not.toHaveBeenCalledWith(
      assistant.id,
      expect.objectContaining({ error: expect.anything() }),
    );
    expect(assistant.error).toBeUndefined();
  });

  it('does not treat a checkpointed partial as success and calls the model again', async () => {
    const row = {
      assistantMessageId: assistant.id,
      attempt: 0,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_partial',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    vi.mocked(consumeProtocolResponse)
      .mockImplementationOnce(async (_response, handlers) => {
        await handlers?.onText?.('x'.repeat(40), 'x'.repeat(40));
        throw new Error('stream dropped');
      })
      .mockResolvedValueOnce({ content: 'completed answer' });

    await expect(runOperation(row)).rejects.toThrow('stream dropped');
    expect(runtimeMocks.chat).toHaveBeenCalledTimes(1);
    expect(modelMocks.finalizeActive).not.toHaveBeenCalledWith(
      row.id,
      'succeeded',
      undefined,
      expect.anything(),
    );

    row.attempt = 1;
    assistant.content = 'x'.repeat(40);
    await runOperation(row);

    expect(runtimeMocks.chat).toHaveBeenCalledTimes(2);
    expect(assistant.metadata[CONVERSATION_GENERATION_TURN_COMPLETE]).toBe(true);
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'succeeded',
      undefined,
      expect.objectContaining({ attempt: 1 }),
    );
  });

  it('fails a silent empty completion that filled the listed context window', async () => {
    const row = buildOperation({
      config: { model: 'deepseek-v4-flash', provider: 'deepseek' },
      id: 'cgo_empty_ceiling',
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: '',
      usage: { totalInputTokens: 1_048_570, totalOutputTokens: 0 },
    });

    await runOperation(row);

    expect(assistant.error).toMatchObject({
      type: 'ExceededContextWindow',
    });
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({ type: 'ExceededContextWindow' }),
      expect.anything(),
    );
    expect(modelMocks.markForRetry).not.toHaveBeenCalled();
  });

  it('skips a second model call after the completion marker is persisted', async () => {
    const row = {
      assistantMessageId: assistant.id,
      attempt: 0,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_complete',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    vi.mocked(consumeProtocolResponse).mockResolvedValue({ content: 'complete answer' });
    modelMocks.finalizeActive
      .mockRejectedValueOnce(new Error('disk full'))
      .mockResolvedValueOnce({ id: row.id, revision: 5, status: 'succeeded' });

    await expect(runOperation(row)).rejects.toThrow('disk full');
    expect(runtimeMocks.chat).toHaveBeenCalledTimes(1);
    expect(assistant.metadata[CONVERSATION_GENERATION_TURN_COMPLETE]).toBe(true);

    row.attempt = 1;
    assistant.content = 'complete answer';
    await runOperation(row);

    expect(runtimeMocks.chat).toHaveBeenCalledTimes(1);
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'succeeded',
      undefined,
      expect.objectContaining({ attempt: 1 }),
    );
  });

  it('persists provider usage as flat message metadata', async () => {
    const usage = {
      inputCachedTokens: 18_688,
      inputCacheMissTokens: 100,
      totalInputTokens: 18_788,
      totalTokens: 18_869,
    };
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: 'cached answer',
      usage,
    });

    await runOperation(buildOperation({ id: 'cgo_usage' }));

    expect(messageMocks.update).toHaveBeenCalledWith(
      assistant.id,
      expect.objectContaining({
        metadata: expect.objectContaining({
          ...usage,
          latency: expect.any(Number),
        }),
      }),
    );
    expect(assistant.metadata).toEqual(
      expect.objectContaining({
        ...usage,
        latency: expect.any(Number),
        [CONVERSATION_GENERATION_TURN_COMPLETE]: true,
      }),
    );
    expect(assistant.metadata).not.toHaveProperty('usage');
    expect(assistant.metadata).not.toHaveProperty('ttft');
    expect(assistant.metadata).not.toHaveProperty('duration');
    expect(assistant.metadata).not.toHaveProperty('tps');
  });

  it('persists stream performance with flat usage metadata', async () => {
    const usage = {
      totalInputTokens: 18_788,
      totalTokens: 18_869,
    };
    const performance = {
      duration: 12_000,
      latency: 40_100,
      tps: 1.7,
      ttft: 800,
    };
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: 'timed answer',
      performance,
      usage,
    });

    await runOperation(buildOperation({ id: 'cgo_usage_speed' }));

    expect(messageMocks.update).toHaveBeenCalledWith(
      assistant.id,
      expect.objectContaining({
        metadata: { ...usage, ...performance },
      }),
    );
    expect(assistant.metadata).toEqual(
      expect.objectContaining({
        ...usage,
        ...performance,
        [CONVERSATION_GENERATION_TURN_COMPLETE]: true,
      }),
    );
  });

  it('rewrites local generated-file links and leaves external citations', async () => {
    const stored = 'https://cdn.example/files/scope/1/report.pdf';
    const previousAppUrl = process.env.APP_URL;
    process.env.APP_URL = 'https://ai.aksg.net';
    const origin = 'https://ai.aksg.net';
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: [
        { content: 'make a pdf', id: 'user-1', role: 'user' },
        {
          content: JSON.stringify({
            files: [{ filename: 'report.pdf', url: stored }],
            success: true,
          }),
          id: 'tool-1',
          plugin: { identifier: SandboxIdentifier },
          role: 'tool',
        },
      ],
      topics: [],
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: [
        '[local](report.pdf)',
        `[host](${origin}/report.pdf)`,
        '[**report.pdf**](report.pdf)',
        '',
        'Keep this paragraph.',
        '[Source report](https://publisher.example/report.pdf)',
        'https://publisher.example/download?filename=report.pdf',
        '~~~',
        'open("report.pdf", "wb")',
        '~~~',
      ].join('\n'),
    });

    try {
      await runOperation(buildOperation({ id: 'cgo_pdf_links' }));
      expect(assistant.content).toBe(
        [
          `[local](${stored})`,
          `[host](${stored})`,
          `[**report.pdf**](${stored})`,
          '',
          'Keep this paragraph.',
          '[Source report](https://publisher.example/report.pdf)',
          'https://publisher.example/download?filename=report.pdf',
          '~~~',
          'open("report.pdf", "wb")',
          '~~~',
        ].join('\n'),
      );
    } finally {
      if (previousAppUrl === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = previousAppUrl;
    }
  });

  it('emits planning before the first model call and logs model_stop on success', async () => {
    vi.mocked(consumeProtocolResponse).mockResolvedValue({ content: 'hello' });

    await runOperation(buildOperation({ id: 'cgo_planning' }));

    expect(modelMocks.update).toHaveBeenCalledWith(
      'cgo_planning',
      expect.objectContaining({
        config: expect.objectContaining({
          planningPhaseEnteredAt: expect.any(String),
        }),
        phase: 'planning',
      }),
      expect.anything(),
    );
    expect(modelMocks.insertEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          assistantMessageId: assistant.id,
          phase: 'planning',
          phaseEnteredAt: expect.any(String),
        }),
        type: 'snapshot',
      }),
    );
    const settled = generationDebugMocks.logGenerationDebugSafe.mock.calls.find(
      (call: unknown[]) => call[0] === 'execute_settled',
    );
    expect(settled?.[1]).toEqual(
      expect.objectContaining({
        outcome: 'succeeded',
        stopReason: 'model_stop',
      }),
    );
  });

  it('logs Xiaomi error.param on execute_settled when chat fails with a nested provider body', async () => {
    const xiaomiParam = 'web search tool found in the request body, but webSearchEnabled is false';
    const row = buildOperation({
      config: { model: 'mimo-v2.5-pro', provider: 'mimo' },
      id: 'cgo_mimo_param',
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: '',
      error: {
        body: {
          body: {
            error: {
              code: '400',
              message: 'Param Incorrect',
              param: xiaomiParam,
              type: '',
            },
            errorType: 'ProviderBizError',
            provider: 'mimo',
          },
          message: `Param Incorrect: ${xiaomiParam}`,
          type: 'ProviderBizError',
        },
        message: `Param Incorrect: ${xiaomiParam}`,
        type: 'ProviderBizError',
      },
    });

    await runOperation(row);

    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({ type: 'ProviderBizError' }),
      expect.objectContaining({ attempt: 1 }),
    );
    expect(generationDebugMocks.logGenerationDebugSafe).toHaveBeenCalledWith(
      'execute_settled',
      expect.objectContaining({
        errorParamClass: 'web_search_disabled',
        errorType: 'ProviderBizError',
        kind: 'chat',
        model: 'mimo-v2.5-pro',
        outcome: 'failed',
        provider: 'mimo',
      }),
    );
    const settled = generationDebugMocks.logGenerationDebugSafe.mock.calls.find(
      (call: unknown[]) => call[0] === 'execute_settled',
    );
    expect(settled?.[1]).not.toHaveProperty('errorParam');
    expect(settled?.[1]).toEqual(
      expect.objectContaining({
        errorParamClass: 'web_search_disabled',
        errorParamHash: expect.stringMatching(/^hash:/),
      }),
    );
  });

  it('hands off a failed inline title to a dedicated topic_title operation without failing the chat', async () => {
    const row = {
      assistantMessageId: assistant.id,
      attempt: 0,
      config: {
        model: 'test-model',
        provider: 'test-provider',
        title: { force: true, topicId: 'topic-1' },
      },
      id: 'cgo_chat_title_handoff',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      sessionId: 'session-1',
      status: 'pending',
      userId: 'user-1',
    };
    vi.mocked(consumeProtocolResponse).mockResolvedValue({ content: 'the answer' });
    // The title scope has no transcript yet (message-binding race).
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({ messages: [], topics: [] });
    topicMocks.findById.mockResolvedValue({ id: 'topic-1', title: '' });
    serviceMocks.enqueue.mockResolvedValue({ id: 'cgo_title_handoff' });

    await runOperation(row);

    // The chat reply still succeeds even though the inline title could not run.
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'succeeded',
      undefined,
      expect.objectContaining({ attempt: 1 }),
    );
    expect(modelMocks.markForRetry).not.toHaveBeenCalled();
    // The title is handed off through the public, version-locked enqueue path.
    expect(serviceMocks.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          model: 'test-model',
          provider: 'test-provider',
          title: { force: true, topicId: 'topic-1' },
        }),
        idempotencyKey: `${row.id}:title-handoff`,
        kind: 'topic_title',
        sessionId: 'session-1',
        topicId: 'topic-1',
      }),
    );
  });

  it('persists a pending title marker when the handoff enqueue fails, so the sweeper retries it', async () => {
    const row = buildOperation({
      config: {
        model: 'test-model',
        provider: 'test-provider',
        title: { force: true, topicId: 'topic-1' },
      },
      kind: 'chat',
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({ content: 'the answer' });
    // Empty transcript makes the inline title throw, triggering the handoff.
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({ messages: [], topics: [] });
    topicMocks.findById.mockResolvedValue({ id: 'topic-1', title: '' });
    serviceMocks.enqueue.mockRejectedValueOnce(new Error('worker queue unavailable'));
    vi.mocked(withConversationWriteLockOrThrow).mockImplementationOnce(
      async (_db, _userId, callback) => callback({} as any),
    );
    modelMocks.findMaxLaneGeneration.mockResolvedValue(0);

    await runOperation(row);

    // The chat reply still succeeds; the title must not be silently lost.
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'succeeded',
      undefined,
      expect.objectContaining({ attempt: 1 }),
    );
    // A durable pending marker is created so the pending sweeper re-enqueues it.
    expect(modelMocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: `${row.id}:title-handoff`,
        kind: 'topic_title',
        laneGeneration: 1,
        topicId: 'topic-1',
      }),
    );
  });

  it('skips the handoff marker when a CONFLICT means an active topic_title already covers the lane', async () => {
    const row = buildOperation({
      config: {
        model: 'test-model',
        provider: 'test-provider',
        title: { force: true, topicId: 'topic-1' },
      },
      kind: 'chat',
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({ content: 'the answer' });
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({ messages: [], topics: [] });
    topicMocks.findById.mockResolvedValue({ id: 'topic-1', title: '' });
    serviceMocks.enqueue.mockRejectedValueOnce(
      new TRPCError({ code: 'CONFLICT', message: 'active operation exists' }),
    );
    modelMocks.findActiveByLane.mockResolvedValueOnce(buildOperation({ kind: 'topic_title' }));

    await runOperation(row);

    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'succeeded',
      undefined,
      expect.objectContaining({ attempt: 1 }),
    );
    // The title is already covered by an active operation: no marker needed.
    expect(modelMocks.create).not.toHaveBeenCalled();
  });

  it('persists the handoff marker when a CONFLICT active operation is not a topic_title', async () => {
    const row = buildOperation({
      config: {
        model: 'test-model',
        provider: 'test-provider',
        title: { force: true, topicId: 'topic-1' },
      },
      kind: 'chat',
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({ content: 'the answer' });
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({ messages: [], topics: [] });
    topicMocks.findById.mockResolvedValue({ id: 'topic-1', title: '' });
    serviceMocks.enqueue.mockRejectedValueOnce(
      new TRPCError({ code: 'CONFLICT', message: 'active operation exists' }),
    );
    // First findActiveByLane call (CONFLICT verification) sees a non-title owner;
    // the marker's own lane check then finds no active title operation.
    modelMocks.findActiveByLane
      .mockResolvedValueOnce(buildOperation({ kind: 'chat' }))
      .mockResolvedValueOnce(undefined);
    vi.mocked(withConversationWriteLockOrThrow).mockImplementationOnce(
      async (_db, _userId, callback) => callback({} as any),
    );
    modelMocks.findMaxLaneGeneration.mockResolvedValue(0);

    await runOperation(row);

    expect(modelMocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: `${row.id}:title-handoff`,
        kind: 'topic_title',
      }),
    );
  });

  it('does not persist a handoff marker when the conversation was cleared', async () => {
    const row = buildOperation({
      config: {
        model: 'test-model',
        provider: 'test-provider',
        title: { force: true, topicId: 'topic-1' },
      },
      kind: 'chat',
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({ content: 'the answer' });
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({ messages: [], topics: [] });
    topicMocks.findById.mockResolvedValue({ id: 'topic-1', title: '' });
    serviceMocks.enqueue.mockRejectedValueOnce(new ConversationWriteRejectedError());

    await runOperation(row);

    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'succeeded',
      undefined,
      expect.objectContaining({ attempt: 1 }),
    );
    expect(modelMocks.create).not.toHaveBeenCalled();
  });

  it('preserves the structured upstream error body when a simple completion fails', async () => {
    const upstreamError = {
      body: { error: { status: 400 }, provider: 'moonshot' },
      message: 'moonshot: empty message rejected',
      type: 'ProviderBizError',
    };
    vi.mocked(consumeProtocolResponse).mockResolvedValueOnce({
      content: '',
      error: upstreamError,
    });
    // A topic_title operation exercises the runSimpleCompletion path.
    const row = buildOperation({
      assistantMessageId: undefined,
      config: {
        model: 'test-model',
        provider: 'test-provider',
        title: { force: true, topicId: 'topic-1' },
      },
      kind: 'topic_title',
      topicId: 'topic-1',
    });
    topicMocks.findById.mockResolvedValue({ id: 'topic-1', title: '' });
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: [{ content: 'hello there', id: 'msg-user-1', role: 'user' }],
      topics: [],
    });

    // The retryable upstream failure is rethrown for Graphile backoff.
    await expect(runOperation(row)).rejects.toThrow();

    expect(modelMocks.markForRetry).toHaveBeenCalledWith(
      row.id,
      expect.objectContaining({
        body: upstreamError.body,
        message: 'moonshot: empty message rejected [ProviderBizError]',
        type: 'GenerationError',
      }),
      1,
    );
  });

  it('passes cache diagnostics and a trusted prompt-cache key into ModelRuntime', async () => {
    vi.stubEnv('DEBUG_OPENAI_CACHE', '1');
    vi.stubEnv('KEY_VAULTS_SECRET', 'conversation-cache-fingerprint-secret');
    try {
      const row = {
        assistantMessageId: assistant.id,
        attempt: 0,
        config: { model: 'gpt-5.6', provider: 'openai' },
        id: 'cgo_cache_debug',
        kind: 'chat',
        lane: 'lane-1',
        laneGeneration: 1,
        revision: 0,
        sessionId: 'session-1',
        status: 'pending',
        topicId: 'topic-1',
        userId: 'user-1',
      };
      vi.mocked(consumeProtocolResponse).mockResolvedValue({ content: 'complete answer' });

      await runOperation(row);

      expect(runtimeMocks.chat).toHaveBeenCalledTimes(1);
      expect(runtimeMocks.chat.mock.calls[0][1]).toMatchObject({
        cacheDiagnostics: {
          provider: 'openai',
          runtimeFamily: 'openai',
        },
        runtimeProvider: 'openai',
        trustedPromptCacheKey: expect.stringMatching(/^ch_[\da-f]{32}$/),
        user: 'user-1',
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('uses resolved runtimeProvider for cache diagnostics on custom gateways', async () => {
    const { resolveConversationRuntimePayload } = await import('./credentials');
    vi.mocked(resolveConversationRuntimePayload).mockResolvedValue({
      apiKey: 'test-key',
      runtimeProvider: 'openai',
    } as any);
    vi.stubEnv('DEBUG_OPENAI_CACHE', '1');
    vi.stubEnv('KEY_VAULTS_SECRET', 'conversation-cache-fingerprint-secret');
    try {
      const row = {
        assistantMessageId: assistant.id,
        attempt: 0,
        config: { model: 'gpt-5.6', provider: 'gateway' },
        id: 'cgo_gateway_cache',
        kind: 'chat',
        lane: 'lane-1',
        laneGeneration: 1,
        revision: 0,
        sessionId: 'session-1',
        status: 'pending',
        topicId: 'topic-1',
        userId: 'user-1',
      };
      vi.mocked(consumeProtocolResponse).mockResolvedValue({ content: 'complete answer' });

      await runOperation(row);

      expect(runtimeMocks.chat).toHaveBeenCalledTimes(1);
      expect(runtimeMocks.chat.mock.calls[0][1]).toMatchObject({
        cacheDiagnostics: {
          provider: 'openai',
          runtimeFamily: 'openai',
        },
        runtimeProvider: 'openai',
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('executeConversationGeneration supervisor children', () => {
  const children: Array<{
    content: string;
    error?: unknown;
    id: string;
    metadata?: Record<string, unknown>;
  }> = [];
  const row = {
    attempt: 0,
    config: { model: 'test-model', provider: 'test-provider' } as Record<string, unknown>,
    groupId: 'group-1',
    id: 'cgo_supervisor',
    kind: 'group_supervisor',
    lane: 'lane-supervisor',
    laneGeneration: 1,
    revision: 0,
    status: 'pending',
    userId: 'user-1',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadConversationRuntimeState).mockResolvedValue({} as any);
    children.length = 0;
    row.attempt = 0;
    row.status = 'pending';
    row.config = { model: 'test-model', provider: 'test-provider' };
    delete (row as { cancelRequestedAt?: Date }).cancelRequestedAt;
    modelMocks.insertEvent.mockResolvedValue({ id: 1 });
    modelMocks.isSupersededByLaneGeneration.mockResolvedValue(false);
    modelMocks.touchHeartbeat.mockResolvedValue({ status: 'processing' });
    modelMocks.update.mockImplementation(async (_id, value) => {
      Object.assign(row, value);
      if (value.config) row.config = value.config;
      return { ...row, revision: 2, status: row.status === 'pending' ? 'processing' : row.status };
    });
    modelMocks.appendSupervisorChildMessageId.mockImplementation(async (_id, childId) => {
      const config = row.config as { supervisorChildMessageIds?: string[] };
      const ids = [...new Set([...(config.supervisorChildMessageIds || []), childId])];
      row.config = { ...config, supervisorChildMessageIds: ids };
      return { ...row };
    });
    modelMocks.bumpRevision.mockResolvedValue({ ...row, revision: 3, status: 'processing' });
    modelMocks.finalizeActive.mockImplementation(async (id, status, error) => ({
      error,
      id,
      revision: 9,
      status,
    }));
    runtimeMocks.chat.mockReset();
    runtimeMocks.chat.mockResolvedValue(new Response());
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: [{ content: 'hello', id: 'user-1', role: 'user' }],
      topics: [],
    });
    vi.mocked(UserModel.findById).mockResolvedValue({ username: 'User' } as any);
    chatGroupMocks.findById.mockResolvedValue({
      config: { allowDM: true, responseOrder: 'sequential' },
      id: 'group-1',
    });
    chatGroupMocks.getEnabledGroupAgents.mockResolvedValue([
      { agentId: 'agent-1', order: 0 },
      { agentId: 'agent-2', order: 1 },
    ]);
    agentMocks.getAgentConfigById.mockImplementation(async (id: string) => ({
      id,
      model: 'member-model',
      provider: 'member-provider',
      title: id,
    }));
    messageMocks.create.mockImplementation(async (params, id) => {
      const created = {
        content: params.content,
        id: id ?? `child-${children.length + 1}`,
      };
      children.push(created);
      return created;
    });
    messageMocks.findById.mockImplementation(async (id) => children.find((item) => item.id === id));
    messageMocks.update.mockImplementation(async (id, value) => {
      const current = children.find((item) => item.id === id);
      if (current) Object.assign(current, value);
    });
    messageMocks.updateMetadata.mockImplementation(async (id, value) => {
      const current = children.find((item) => item.id === id);
      if (current) current.metadata = { ...(current.metadata || {}), ...value };
    });
    vi.mocked(consumeProtocolResponse).mockReset();
    vi.mocked(consumeProtocolResponse).mockResolvedValue({ content: 'member answer' });
    runtimeMocks.generateObject.mockResolvedValue([
      { arguments: { id: 'agent-1' }, name: 'trigger_agent' },
    ]);
  });

  it('does not succeed when generateObject returns no structured selection', async () => {
    runtimeMocks.generateObject.mockResolvedValue(undefined);

    await runOperation({ ...row, attempt: 8 });

    expect(runtimeMocks.chat).not.toHaveBeenCalled();
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({ type: 'GenerationError' }),
      expect.anything(),
    );
  });

  it('does not succeed when generateObject returns an empty selection', async () => {
    runtimeMocks.generateObject.mockResolvedValue([]);

    await runOperation({ ...row, attempt: 8 });

    expect(runtimeMocks.chat).not.toHaveBeenCalled();
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({ type: 'GenerationError' }),
      expect.anything(),
    );
  });

  it('does not succeed when generateObject invents a tool name', async () => {
    runtimeMocks.generateObject.mockResolvedValue([{ arguments: {}, name: 'invented' }]);

    await runOperation({ ...row, attempt: 8 });

    expect(runtimeMocks.chat).not.toHaveBeenCalled();
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({ type: 'GenerationError' }),
      expect.anything(),
    );
  });

  it('finalizes without child agents when the supervisor waits for user input', async () => {
    runtimeMocks.generateObject.mockResolvedValue([{ arguments: {}, name: 'wait_for_user_input' }]);

    await runOperation(row);

    expect(runtimeMocks.chat).not.toHaveBeenCalled();
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'succeeded',
      undefined,
      expect.anything(),
    );
  });

  it('passes responseApi to generateObject when the compatible Responses radio is on', async () => {
    vi.mocked(loadConversationRuntimeState).mockResolvedValue({
      runtimeConfig: {
        openaicompatible: { config: { enableResponseApi: true } },
      },
    } as any);
    runtimeMocks.generateObject.mockResolvedValue([{ arguments: {}, name: 'wait_for_user_input' }]);
    row.config = { model: 'gpt-6-astra', provider: 'openaicompatible' };

    await runOperation(row);

    expect(runtimeMocks.generateObject).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gpt-6-astra', responseApi: true }),
      expect.anything(),
    );
  });

  it('does not pass responseApi when the compatible Responses radio is off', async () => {
    vi.mocked(loadConversationRuntimeState).mockResolvedValue({
      runtimeConfig: {
        openaicompatible: { config: { enableResponseApi: false } },
      },
    } as any);
    runtimeMocks.generateObject.mockResolvedValue([{ arguments: {}, name: 'wait_for_user_input' }]);
    row.config = { model: 'gpt-6-astra', provider: 'openaicompatible' };

    await runOperation(row);

    expect(runtimeMocks.generateObject.mock.calls[0]?.[0]).not.toHaveProperty('responseApi');
  });

  it('clears a sequential child placeholder when Stop arrives before the first token', async () => {
    messageMocks.create.mockImplementation(async (params, id) => {
      const created = {
        content: params.content,
        id: id ?? `child-${children.length + 1}`,
      };
      children.push(created);
      (row as { cancelRequestedAt?: Date }).cancelRequestedAt = new Date();
      row.status = 'cancelling';
      return created;
    });

    await runOperation(row);

    expect(children[0]?.content).toBe('');
    expect(runtimeMocks.chat).not.toHaveBeenCalled();
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'cancelled',
      undefined,
      expect.anything(),
    );
  });

  it('clears every parallel child placeholder when Stop arrives before the first token', async () => {
    chatGroupMocks.findById.mockResolvedValue({
      config: { allowDM: true, responseOrder: 'natural' },
      id: 'group-1',
    });
    runtimeMocks.generateObject.mockResolvedValue([
      { arguments: { id: 'agent-1' }, name: 'trigger_agent' },
      { arguments: { id: 'agent-2' }, name: 'trigger_agent' },
    ]);
    messageMocks.create.mockImplementation(async (params, id) => {
      const created = {
        content: params.content,
        id: id ?? `child-${children.length + 1}`,
      };
      children.push(created);
      if (children.length === 2) {
        (row as { cancelRequestedAt?: Date }).cancelRequestedAt = new Date();
        row.status = 'cancelling';
      }
      return created;
    });

    await runOperation(row);

    expect(children.map((item) => item.content)).toEqual(['', '']);
    expect(runtimeMocks.chat).not.toHaveBeenCalled();
  });

  it('clears child placeholders after a final-attempt runtime failure', async () => {
    row.attempt = 8;
    runtimeMocks.chat.mockRejectedValue(new Error('member runtime failed'));

    await runOperation({ ...row, attempt: 8 });

    expect(children[0]?.content).toBe('');
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({ type: 'GenerationError' }),
      expect.objectContaining({ attempt: 8 }),
    );
  });

  it('does not stamp a sibling failure onto a completed sequential member', async () => {
    runtimeMocks.generateObject.mockResolvedValue([
      { arguments: { id: 'agent-1' }, name: 'trigger_agent' },
      { arguments: { id: 'agent-2' }, name: 'trigger_agent' },
    ]);
    runtimeMocks.chat
      .mockResolvedValueOnce(new Response())
      .mockRejectedValueOnce(new Error('agent 2 failed'));

    await runOperation({ ...row, attempt: 8 });

    expect(children[0]?.content).toBe('member answer');
    expect(children[0]?.error).toBeUndefined();
    expect(children[1]?.content).toBe('');
    expect(children[1]?.error).toMatchObject({ type: 'GenerationError' });
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({ type: 'GenerationError' }),
      expect.anything(),
    );
  });

  it('waits for a delayed parallel sibling before finalizing a failed parent', async () => {
    chatGroupMocks.findById.mockResolvedValue({
      config: { allowDM: true, responseOrder: 'natural' },
      id: 'group-1',
    });
    runtimeMocks.generateObject.mockResolvedValue([
      { arguments: { id: 'agent-1' }, name: 'trigger_agent' },
      { arguments: { id: 'agent-2' }, name: 'trigger_agent' },
    ]);

    let parentFinalized = false;
    let writesAfterFinalize = 0;
    let delayedWriteAt = 0;
    let finalizedAt = 0;
    let resolveChild2 = () => {};
    const child2EnteredChat = new Promise<void>((resolve) => {
      resolveChild2 = resolve;
    });
    modelMocks.finalizeActive.mockImplementation(async (id, status, error) => {
      parentFinalized = true;
      finalizedAt = Date.now();
      return { error, id, revision: 9, status };
    });
    runtimeMocks.chat.mockImplementation(async () => {
      const call = runtimeMocks.chat.mock.calls.length;
      if (call === 1) {
        await child2EnteredChat;
        throw new Error('member 1 failed');
      }
      resolveChild2();
      await new Promise((resolve) => {
        setTimeout(resolve, 40);
      });
      const delayed = children[1] || children.at(-1);
      if (delayed) {
        delayed.content = 'delayed sibling';
        delayedWriteAt = Date.now();
        if (parentFinalized) writesAfterFinalize += 1;
      }
      return new Response();
    });
    vi.mocked(consumeProtocolResponse).mockImplementation(async () => {
      if (parentFinalized) writesAfterFinalize += 1;
      return { content: 'delayed sibling' };
    });

    await runOperation({ ...row, attempt: 8 });

    expect(delayedWriteAt).toBeGreaterThan(0);
    expect(finalizedAt).toBeGreaterThanOrEqual(delayedWriteAt);
    expect(writesAfterFinalize).toBe(0);
    expect(children[1]?.content).toBe('delayed sibling');
    expect(children[1]?.error).toBeUndefined();
    expect(children[0]?.error).toMatchObject({ type: 'GenerationError' });
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({ type: 'GenerationError' }),
      expect.anything(),
    );
  });

  it('creates the child placeholder before assigning the persisted child id', async () => {
    const order: string[] = [];
    modelMocks.update.mockImplementation(async (_id, value) => {
      Object.assign(row, value);
      if (value.config) row.config = value.config;
      return { ...row, revision: 2, status: 'processing' };
    });
    modelMocks.appendSupervisorChildMessageId.mockImplementation(async (_id, childId) => {
      order.push(`persist:${childId}`);
      const config = row.config as { supervisorChildMessageIds?: string[] };
      const ids = [...new Set([...(config.supervisorChildMessageIds || []), childId])];
      row.config = { ...config, supervisorChildMessageIds: ids };
      return { ...row };
    });
    messageMocks.create.mockImplementation(async (params, id) => {
      order.push(`create:${id}`);
      const created = { content: params.content, id };
      children.push(created);
      return created;
    });

    await runOperation(row, { preserveUpdate: true });

    expect(order[0]).toMatch(/^create:/);
    expect(order[1]).toMatch(/^persist:/);
    expect(order[0]?.slice('create:'.length)).toBe(order[1]?.slice('persist:'.length));
  });

  it('clears a child row when id persistence fails after insert', async () => {
    modelMocks.update.mockImplementation(async (_id, value) => {
      Object.assign(row, value);
      return { ...row, revision: 2, status: 'processing' };
    });
    modelMocks.appendSupervisorChildMessageId.mockRejectedValue(new Error('config persist failed'));

    await expect(runOperation(row, { preserveUpdate: true })).rejects.toThrow(
      'config persist failed',
    );
    expect(messageMocks.create).toHaveBeenCalled();
    expect(children[0]?.content).toBe('');
  });

  it('annotates the latest group-agent continuation instead of the original child', async () => {
    row.attempt = 8;
    vi.mocked(executeConversationToolStep).mockResolvedValue({
      content: 'tool result',
      inputHash: 'hash-1',
      messageId: 'tool-1',
      shouldContinue: true,
      success: true,
    });
    let consumeCalls = 0;
    vi.mocked(consumeProtocolResponse).mockImplementation(async () => {
      consumeCalls += 1;
      if (consumeCalls === 1) {
        return {
          content: 'calling tool',
          toolCalls: [{ function: { arguments: '{}', name: 'plugin____search' }, id: 'call-1' }],
        };
      }
      throw new Error('nested continuation failed');
    });

    await runOperation({ ...row, attempt: 8 });

    expect(children).toHaveLength(2);
    expect(children[0]?.error).toBeUndefined();
    expect(children[0]?.content).toBe('calling tool');
    expect(children[1]?.error).toMatchObject({ type: 'GenerationError' });
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({ type: 'GenerationError' }),
      expect.anything(),
    );
  });

  it('keeps the member model and group prompt on a tool continuation', async () => {
    agentMocks.getAgentConfigById.mockImplementation(async (id: string) => ({
      id,
      model: 'member-model',
      plugins: ['lobe-web-browsing'],
      provider: 'member-provider',
      systemRole: 'member-base-role',
      title: id,
    }));
    vi.mocked(executeConversationToolStep).mockResolvedValue({
      content: 'tool result',
      inputHash: 'hash-1',
      messageId: 'tool-1',
      shouldContinue: true,
      success: true,
    });
    let consumeCalls = 0;
    vi.mocked(consumeProtocolResponse).mockImplementation(async () => {
      consumeCalls += 1;
      if (consumeCalls === 1) {
        return {
          content: 'calling tool',
          toolCalls: [{ function: { arguments: '{}', name: 'plugin____search' }, id: 'call-1' }],
        };
      }
      return { content: 'member continuation' };
    });

    await runOperation({ ...row, attempt: 8 });

    const continuationConfig = vi
      .mocked(buildConversationChatPayload)
      .mock.calls.at(-1)?.[0]?.config;
    expect(vi.mocked(buildConversationChatPayload).mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(continuationConfig).toMatchObject({
      model: 'member-model',
      plugins: ['lobe-web-browsing'],
      provider: 'member-provider',
    });
    expect(continuationConfig?.systemRole).toContain('Stay in character as agent-1');
    expect(continuationConfig?.model).not.toBe(row.config.model);
  });
});

describe('executeConversationGeneration tool continuation ids', () => {
  const assistant = {
    content: LOADING_FLAT,
    id: 'asst-1',
    metadata: {} as Record<string, unknown>,
    role: 'assistant',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    assistant.content = LOADING_FLAT;
    assistant.metadata = {};
    delete (assistant as { error?: unknown }).error;
    delete (assistant as { tools?: unknown }).tools;
    modelMocks.insertEvent.mockResolvedValue({ id: 1 });
    modelMocks.isSupersededByLaneGeneration.mockResolvedValue(false);
    modelMocks.touchHeartbeat.mockResolvedValue({ status: 'processing' });
    modelMocks.finalizeActive.mockImplementation(async (id, status) => ({
      id,
      revision: 5,
      status,
    }));
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: [{ content: 'hi', id: 'user-1', role: 'user' }],
      topics: [],
    });
    const createdRows = new Map<
      string,
      { content?: string; id: string; metadata?: Record<string, unknown> }
    >();
    messageMocks.create.mockImplementation(async (params, id) => {
      const next = {
        content: params?.content,
        id,
        metadata: { ...(params?.metadata || {}) },
      };
      createdRows.set(id, next);
      return next;
    });
    messageMocks.findById.mockImplementation(async (id) => {
      if (id === assistant.id) return { ...assistant, metadata: { ...assistant.metadata } };
      return createdRows.get(id);
    });
    messageMocks.update.mockImplementation(async (id, value) => {
      if (id === assistant.id) Object.assign(assistant, value);
    });
    messageMocks.updateMetadata.mockImplementation(async (id, value) => {
      if (id === assistant.id) assistant.metadata = { ...assistant.metadata, ...value };
    });
    runtimeMocks.chat.mockReset();
    runtimeMocks.chat.mockResolvedValue(new Response());
    vi.mocked(executeConversationToolStep).mockReset();
    vi.mocked(executeConversationToolStep).mockResolvedValue({
      content: 'tool result',
      inputHash: 'hash-1',
      messageId: 'tool-1',
      shouldContinue: true,
      success: true,
    });
    vi.mocked(getConversationVersion).mockReset();
    vi.mocked(getConversationVersion).mockResolvedValue(1);
    vi.mocked(consumeProtocolResponse).mockReset();
  });

  it('creates the continuation placeholder before assigning the next assistant id', async () => {
    const created: Array<{ content: string; id: string }> = [];
    const order: string[] = [];
    const row = {
      assistantMessageId: assistant.id,
      attempt: 0,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_continue',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    modelMocks.update.mockImplementation(async (_id, value) => {
      if (value.assistantMessageId && value.assistantMessageId !== assistant.id) {
        order.push(`persist:${value.assistantMessageId}`);
      }
      Object.assign(row, value);
      return { ...row, revision: 2, status: 'processing' };
    });
    messageMocks.create.mockImplementation(async (params, id) => {
      order.push(`create:${id}`);
      const next = { content: params.content, id };
      created.push(next);
      messageMocks.findById.mockImplementation(async (messageId) => {
        if (messageId === assistant.id) return { ...assistant };
        return created.find((item) => item.id === messageId);
      });
      return next;
    });
    vi.mocked(consumeProtocolResponse)
      .mockResolvedValueOnce({
        content: 'calling tool',
        toolCalls: [{ function: { arguments: '{}', name: 'plugin____search' }, id: 'call-1' }],
      })
      .mockResolvedValueOnce({ content: 'final answer' });

    await runOperation(row, { preserveUpdate: true });

    expect(order[0]).toMatch(/^create:/);
    expect(order[1]).toMatch(/^persist:/);
    expect(order[0]?.slice('create:'.length)).toBe(order[1]?.slice('persist:'.length));

    const planningEvents = modelMocks.insertEvent.mock.calls.filter(
      (call) => (call[0] as { payload?: { phase?: string } })?.payload?.phase === 'planning',
    );
    expect(planningEvents.length).toBeGreaterThanOrEqual(2);
    expect(
      (planningEvents.at(-1)?.[0] as { payload?: { assistantMessageId?: string } })?.payload
        ?.assistantMessageId,
    ).not.toBe(assistant.id);
  });

  it('writes tool_cap when the continuation budget is exhausted', async () => {
    const created: Array<{ content: string; id: string; metadata: Record<string, unknown> }> = [];
    const row = {
      assistantMessageId: assistant.id,
      attempt: 0,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_tool_cap',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    modelMocks.update.mockImplementation(async (_id, value) => {
      Object.assign(row, value);
      return { ...row, revision: 2, status: 'processing' };
    });
    messageMocks.create.mockImplementation(async (params, id) => {
      const next = {
        content: params.content,
        id,
        metadata: { ...(params.metadata || {}) } as Record<string, unknown>,
      };
      created.push(next);
      messageMocks.findById.mockImplementation(async (messageId) => {
        if (messageId === assistant.id) return { ...assistant, metadata: { ...assistant.metadata } };
        return created.find((item) => item.id === messageId);
      });
      messageMocks.updateMetadata.mockImplementation(async (messageId, value) => {
        if (messageId === assistant.id) assistant.metadata = { ...assistant.metadata, ...value };
        const found = created.find((item) => item.id === messageId);
        if (found) found.metadata = { ...found.metadata, ...value };
      });
      return next;
    });
    let round = 0;
    vi.mocked(consumeProtocolResponse).mockImplementation(async () => {
      round += 1;
      return {
        content: `round ${round}`,
        toolCalls: [
          {
            function: {
              arguments: JSON.stringify({ q: round }),
              name: 'plugin____search',
            },
            id: `call-${round}`,
          },
        ],
      };
    });
    vi.mocked(buildConversationChatPayload).mockResolvedValue({
      payload: {
        messages: [{ content: 'hi', role: 'user' }],
        model: 'test-model',
        tool_choice: 'auto',
        tools: [{ type: 'function' }],
      },
    } as never);

    try {
      await runOperation(row, { preserveUpdate: true });
    } finally {
      vi.mocked(buildConversationChatPayload).mockResolvedValue({ payload: { messages: [] } });
    }

    expect(created).toHaveLength(CONVERSATION_GENERATION_MAX_TOOL_TURNS);
    expect(vi.mocked(executeConversationToolStep)).toHaveBeenCalledTimes(
      CONVERSATION_GENERATION_MAX_TOOL_TURNS,
    );
    expect(runtimeMocks.chat).toHaveBeenCalledTimes(CONVERSATION_GENERATION_MAX_TOOL_TURNS + 1);
    const capped = created[CONVERSATION_GENERATION_MAX_TOOL_TURNS - 2];
    expect(capped?.metadata).toEqual(
      expect.objectContaining({ [CONVERSATION_GENERATION_STOP_REASON]: 'tool_cap' }),
    );
    const closing = created.at(-1);
    expect(closing?.metadata).not.toHaveProperty(CONVERSATION_GENERATION_STOP_REASON);
    expect(closing?.metadata?.[CONVERSATION_GENERATION_TOOL_PAUSE]).toBe('tool_cap');
    const pausePayload = runtimeMocks.chat.mock.calls.at(-1)?.[0] as {
      messages?: Array<{ content?: string; role?: string }>;
      tool_choice?: string;
      tools?: unknown;
    };
    expect(pausePayload.tools).toBeUndefined();
    expect(pausePayload.tool_choice).toBeUndefined();
    expect(pausePayload.messages?.at(-1)).toEqual({
      content: TOOL_PAUSE_INSTRUCTION,
      role: 'user',
    });
    const toolPayload = runtimeMocks.chat.mock.calls.at(-2)?.[0] as { tools?: unknown };
    expect(toolPayload.tools).toBeDefined();
    const settled = generationDebugMocks.logGenerationDebugSafe.mock.calls.find(
      (call: unknown[]) => call[0] === 'execute_settled',
    );
    expect(settled?.[1]).toEqual(
      expect.objectContaining({
        outcome: 'succeeded',
        stopReason: 'tool_cap',
      }),
    );
  });

  it('stops after four identical tool calls and writes the pause reply without tool_cap', async () => {
    const created: Array<{ content: string; id: string; metadata: Record<string, unknown> }> = [];
    const row = {
      assistantMessageId: assistant.id,
      attempt: 0,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_tool_stall',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    modelMocks.update.mockImplementation(async (_id, value) => {
      Object.assign(row, value);
      return { ...row, revision: 2, status: 'processing' };
    });
    messageMocks.create.mockImplementation(async (params, id) => {
      const next = {
        content: params.content,
        id,
        metadata: { ...(params.metadata || {}) } as Record<string, unknown>,
      };
      created.push(next);
      messageMocks.findById.mockImplementation(async (messageId) => {
        if (messageId === assistant.id) return { ...assistant, metadata: { ...assistant.metadata } };
        return created.find((item) => item.id === messageId);
      });
      messageMocks.updateMetadata.mockImplementation(async (messageId, value) => {
        if (messageId === assistant.id) assistant.metadata = { ...assistant.metadata, ...value };
        const found = created.find((item) => item.id === messageId);
        if (found) found.metadata = { ...found.metadata, ...value };
      });
      return next;
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: 'same call',
      toolCalls: [{ function: { arguments: '{"q":"tofu"}', name: 'plugin____search' }, id: 'call-same' }],
    });
    vi.mocked(buildConversationChatPayload).mockResolvedValue({
      payload: {
        messages: [{ content: 'hi', role: 'user' }],
        model: 'test-model',
        tool_choice: 'auto',
        tools: [{ type: 'function' }],
      },
    } as never);

    try {
      await runOperation(row, { preserveUpdate: true });
    } finally {
      vi.mocked(buildConversationChatPayload).mockResolvedValue({ payload: { messages: [] } });
    }

    expect(vi.mocked(executeConversationToolStep)).toHaveBeenCalledTimes(
      CONVERSATION_GENERATION_MAX_IDENTICAL_TOOL_CALLS,
    );
    expect(created).toHaveLength(CONVERSATION_GENERATION_MAX_IDENTICAL_TOOL_CALLS);
    expect(created.every((item) => !item.metadata[CONVERSATION_GENERATION_STOP_REASON])).toBe(true);
    expect(created.at(-1)?.metadata?.[CONVERSATION_GENERATION_TOOL_PAUSE]).toBe('tool_stall');
    expect(assistant.metadata).not.toHaveProperty(CONVERSATION_GENERATION_STOP_REASON);
    const pausePayload = runtimeMocks.chat.mock.calls.at(-1)?.[0] as {
      messages?: Array<{ content?: string }>;
      tools?: unknown;
    };
    expect(pausePayload.tools).toBeUndefined();
    expect(pausePayload.messages?.at(-1)?.content).toBe(TOOL_PAUSE_INSTRUCTION);
    const settled = generationDebugMocks.logGenerationDebugSafe.mock.calls.find(
      (call: unknown[]) => call[0] === 'execute_settled',
    );
    expect(settled?.[1]).toEqual(
      expect.objectContaining({
        outcome: 'succeeded',
        stopReason: 'tool_stall',
      }),
    );
  });

  it('counts several tools in one reply as a single round', async () => {
    const created: Array<{ content: string; id: string; metadata: Record<string, unknown> }> = [];
    const row = {
      assistantMessageId: assistant.id,
      attempt: 0,
      config: {
        debugSpanId: 'gd_0123456789abcdef',
        model: 'test-model',
        provider: 'test-provider',
      },
      id: 'cgo_tool_batch',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    messageMocks.create.mockImplementation(async (params, id) => {
      const next = {
        content: params.content,
        id,
        metadata: { ...(params.metadata || {}) } as Record<string, unknown>,
      };
      created.push(next);
      messageMocks.findById.mockImplementation(async (messageId: string) => {
        if (messageId === assistant.id) return { ...assistant, metadata: { ...assistant.metadata } };
        return created.find((item) => item.id === messageId);
      });
      return next;
    });
    const pair = [
      { function: { arguments: '{"q":"same"}', name: 'plugin____search' }, id: 'call-a' },
      { function: { arguments: '{"code":"print(1)"}', name: 'plugin____python' }, id: 'call-b' },
    ];
    let replies = 0;
    vi.mocked(consumeProtocolResponse).mockImplementation(async () => {
      replies += 1;
      if (replies <= CONVERSATION_GENERATION_MAX_IDENTICAL_TOOL_CALLS) {
        return { content: 'batch', toolCalls: pair };
      }
      return {
        content: 'unexpected extra tool',
        toolCalls: [{ function: { arguments: '{"q":"other"}', name: 'plugin____search' }, id: 'call-extra' }],
      };
    });

    await runOperation(row, { preserveUpdate: true });

    expect(vi.mocked(executeConversationToolStep)).toHaveBeenCalledTimes(
      CONVERSATION_GENERATION_MAX_IDENTICAL_TOOL_CALLS * 2,
    );
    for (const [call] of vi.mocked(executeConversationToolStep).mock.calls) {
      expect(call).toEqual(expect.objectContaining({ debugSpanId: 'gd_0123456789abcdef' }));
    }
    const settled = generationDebugMocks.logGenerationDebugSafe.mock.calls.find(
      (call: unknown[]) => call[0] === 'execute_settled',
    );
    expect(settled?.[1]).toEqual(
      expect.objectContaining({
        outcome: 'succeeded',
        spanId: 'gd_0123456789abcdef',
        stopReason: 'tool_stall',
      }),
    );
  });

  it('keeps a stalled closing reply tool-free after the closing request fails', async () => {
    const row = {
      assistantMessageId: assistant.id,
      attempt: 1,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_pause_retry',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    const persisted = new Map<string, Record<string, any>>([[assistant.id, { ...assistant }]]);
    messageMocks.findById.mockImplementation(async (id: string) => persisted.get(id));
    messageMocks.create.mockImplementation(async (params: Record<string, any>, id: string) => {
      const next = { ...params, id, metadata: { ...(params.metadata || {}) } };
      persisted.set(id, next);
      return next;
    });
    messageMocks.update.mockImplementation(async (id: string, value: Record<string, unknown>) => {
      const current = persisted.get(id);
      if (current) Object.assign(current, value);
    });
    messageMocks.updateMetadata.mockImplementation(async (id: string, value: Record<string, unknown>) => {
      const current = persisted.get(id);
      if (current) current.metadata = { ...current.metadata, ...value };
    });
    aiChatMocks.getMessagesAndTopics.mockImplementation(async () => ({
      messages: [{ content: 'hi', id: 'user-1', role: 'user' }, ...persisted.values()],
      topics: [],
    }));
    modelMocks.markForRetry.mockImplementation(async (_id, error) => {
      Object.assign(row, { error, revision: 4, status: 'pending' });
      return { ...row };
    });
    vi.mocked(buildConversationChatPayload).mockImplementation(async ({ messages }: { messages: unknown[] }) => ({
      payload: {
        messages,
        model: 'test-model',
        tool_choice: 'auto',
        tools: [{ function: { name: 'plugin____search' }, type: 'function' }],
      },
    }) as never);
    let round = 0;
    vi.mocked(consumeProtocolResponse).mockImplementation(async () => ({
      content: 'searching',
      toolCalls: [
        { function: { arguments: '{"q":"same"}', name: 'plugin____search' }, id: `call-${++round}` },
      ],
    }));
    let thrown = false;
    runtimeMocks.chat.mockImplementation(async (payload: { tools?: unknown }) => {
      if (payload.tools === undefined && !thrown) {
        thrown = true;
        throw new Error('transient connection failure during closing reply');
      }
      return new Response();
    });

    try {
      await expect(runOperation(row)).rejects.toThrow('transient connection failure during closing reply');
      expect(vi.mocked(executeConversationToolStep)).toHaveBeenCalledTimes(
        CONVERSATION_GENERATION_MAX_IDENTICAL_TOOL_CALLS,
      );
      const closingId = row.assistantMessageId;
      expect(closingId).not.toBe(assistant.id);
      expect(persisted.get(closingId)?.content).toBe(LOADING_FLAT);
      expect(persisted.get(closingId)?.metadata?.[CONVERSATION_GENERATION_TOOL_PAUSE]).toBe('tool_stall');
      expect(persisted.get(closingId)?.metadata).not.toHaveProperty(CONVERSATION_GENERATION_STOP_REASON);

      row.attempt = 2;
      const retryIndex = runtimeMocks.chat.mock.calls.length;
      await runOperation(row);

      const retryPayload = runtimeMocks.chat.mock.calls[retryIndex]?.[0] as {
        messages?: Array<{ content?: string }>;
        tools?: unknown;
      };
      expect(retryPayload.tools).toBeUndefined();
      expect(retryPayload.messages?.at(-1)?.content).toBe(TOOL_PAUSE_INSTRUCTION);
      expect(vi.mocked(executeConversationToolStep)).toHaveBeenCalledTimes(
        CONVERSATION_GENERATION_MAX_IDENTICAL_TOOL_CALLS,
      );
      expect(row.assistantMessageId).toBe(closingId);
      expect(persisted.get(closingId)?.metadata).not.toHaveProperty(CONVERSATION_GENERATION_STOP_REASON);
      const settled = generationDebugMocks.logGenerationDebugSafe.mock.calls.find(
        (call: unknown[]) => call[0] === 'execute_settled',
      );
      expect(settled?.[1]).toEqual(
        expect.objectContaining({ outcome: 'succeeded', stopReason: 'tool_stall' }),
      );
    } finally {
      vi.mocked(buildConversationChatPayload).mockResolvedValue({ payload: { messages: [] } });
      runtimeMocks.chat.mockReset();
      runtimeMocks.chat.mockResolvedValue(new Response());
    }
  });

  it('keeps a capped closing reply tool-free after a partial closing stream', async () => {
    const row = {
      assistantMessageId: assistant.id,
      attempt: 1,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_cap_retry',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    const persisted = new Map<string, Record<string, any>>([[assistant.id, { ...assistant }]]);
    messageMocks.findById.mockImplementation(async (id: string) => persisted.get(id));
    messageMocks.create.mockImplementation(async (params: Record<string, any>, id: string) => {
      const next = { ...params, id, metadata: { ...(params.metadata || {}) } };
      persisted.set(id, next);
      return next;
    });
    messageMocks.update.mockImplementation(async (id: string, value: Record<string, unknown>) => {
      const current = persisted.get(id);
      if (current) Object.assign(current, value);
    });
    messageMocks.updateMetadata.mockImplementation(async (id: string, value: Record<string, unknown>) => {
      const current = persisted.get(id);
      if (current) current.metadata = { ...current.metadata, ...value };
    });
    aiChatMocks.getMessagesAndTopics.mockImplementation(async () => ({
      messages: [{ content: 'hi', id: 'user-1', role: 'user' }, ...persisted.values()],
      topics: [],
    }));
    modelMocks.markForRetry.mockImplementation(async (_id, error) => {
      Object.assign(row, { error, revision: 4, status: 'pending' });
      return { ...row };
    });
    vi.mocked(buildConversationChatPayload).mockImplementation(async ({ messages }: { messages: unknown[] }) => ({
      payload: {
        messages,
        model: 'test-model',
        tool_choice: 'auto',
        tools: [{ function: { name: 'plugin____search' }, type: 'function' }],
      },
    }) as never);
    let round = 0;
    vi.mocked(consumeProtocolResponse).mockImplementation(async (_response, handlers) => {
      round += 1;
      if (round <= CONVERSATION_GENERATION_MAX_TOOL_TURNS) {
        return {
          content: `round ${round}`,
          toolCalls: [
            { function: { arguments: JSON.stringify({ q: round }), name: 'plugin____search' }, id: `call-${round}` },
          ],
        };
      }
      if (round === CONVERSATION_GENERATION_MAX_TOOL_TURNS + 1) {
        const partial = 'x'.repeat(40);
        await handlers?.onText?.(partial, partial);
        throw new Error('stream dropped during closing reply');
      }
      return {
        content: 'resumed close',
        toolCalls: [
          { function: { arguments: '{"q":"after-retry"}', name: 'plugin____search' }, id: 'call-after-retry' },
        ],
      };
    });

    try {
      await expect(runOperation(row)).rejects.toThrow('stream dropped during closing reply');
      expect(vi.mocked(executeConversationToolStep)).toHaveBeenCalledTimes(
        CONVERSATION_GENERATION_MAX_TOOL_TURNS,
      );
      const closingId = row.assistantMessageId;
      expect(persisted.get(closingId)?.metadata?.[CONVERSATION_GENERATION_TOOL_PAUSE]).toBe('tool_cap');
      expect(persisted.get(closingId)?.content).toBe('x'.repeat(40));

      row.attempt = 2;
      const retryIndex = runtimeMocks.chat.mock.calls.length;
      await runOperation(row);

      const retryPayload = runtimeMocks.chat.mock.calls[retryIndex]?.[0] as { tools?: unknown };
      expect(retryPayload.tools).toBeUndefined();
      expect(vi.mocked(executeConversationToolStep)).toHaveBeenCalledTimes(
        CONVERSATION_GENERATION_MAX_TOOL_TURNS,
      );
      expect(persisted.get(closingId)?.metadata).not.toHaveProperty(CONVERSATION_GENERATION_STOP_REASON);
      const settled = generationDebugMocks.logGenerationDebugSafe.mock.calls.find(
        (call: unknown[]) => call[0] === 'execute_settled',
      );
      expect(settled?.[1]).toEqual(
        expect.objectContaining({ outcome: 'succeeded', stopReason: 'tool_cap' }),
      );
    } finally {
      vi.mocked(buildConversationChatPayload).mockResolvedValue({ payload: { messages: [] } });
    }
  });

  const expectPauseSurvivesGenerationMetadata = async (pause: 'tool_cap' | 'tool_stall') => {
    const toolRounds =
      pause === 'tool_stall'
        ? CONVERSATION_GENERATION_MAX_IDENTICAL_TOOL_CALLS
        : CONVERSATION_GENERATION_MAX_TOOL_TURNS;
    const row = {
      assistantMessageId: assistant.id,
      attempt: 1,
      config: { model: 'test-model', provider: 'test-provider' },
      id: `cgo_meta_${pause}`,
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    const persisted = new Map<string, Record<string, any>>([[assistant.id, { ...assistant }]]);
    messageMocks.findById.mockImplementation(async (id: string) => persisted.get(id));
    messageMocks.create.mockImplementation(async (params: Record<string, any>, id: string) => {
      const next = { ...params, id, metadata: { ...(params.metadata || {}) } };
      persisted.set(id, next);
      return next;
    });
    messageMocks.update.mockImplementation(async (id: string, value: Record<string, any>) => {
      const current = persisted.get(id);
      if (current) Object.assign(current, value);
    });
    let completionWriteFailed = false;
    messageMocks.updateMetadata.mockImplementation(async (id: string, value: Record<string, any>) => {
      const current = persisted.get(id);
      if (
        !completionWriteFailed &&
        value?.[CONVERSATION_GENERATION_TURN_COMPLETE] === true &&
        current?.metadata?.[CONVERSATION_GENERATION_TOOL_PAUSE]
      ) {
        completionWriteFailed = true;
        throw new Error('completion marker write failed');
      }
      if (current) current.metadata = { ...(current.metadata || {}), ...value };
    });
    aiChatMocks.getMessagesAndTopics.mockImplementation(async () => ({
      messages: [{ content: 'hi', id: 'user-1', role: 'user' }, ...persisted.values()],
      topics: [],
    }));
    modelMocks.markForRetry.mockImplementation(async (_id, error) => {
      Object.assign(row, { error, revision: 4, status: 'pending' });
      return { ...row };
    });
    vi.mocked(buildConversationChatPayload).mockImplementation(async ({ messages }: { messages: unknown[] }) => ({
      payload: {
        messages,
        model: 'test-model',
        tool_choice: 'auto',
        tools: [{ function: { name: 'plugin____search' }, type: 'function' }],
      },
    }) as never);
    let round = 0;
    vi.mocked(consumeProtocolResponse).mockImplementation(async () => {
      round += 1;
      if (round <= toolRounds) {
        return {
          content: 'searching',
          toolCalls: [
            {
              function: {
                arguments: pause === 'tool_stall' ? '{"q":"same"}' : JSON.stringify({ q: round }),
                name: 'plugin____search',
              },
              id: `call-${round}`,
            },
          ],
        };
      }
      return {
        content: 'closing',
        toolCalls: [
          { function: { arguments: '{"q":"after"}', name: 'plugin____search' }, id: 'call-after' },
        ],
      };
    });

    await expect(runOperation(row)).rejects.toThrow('completion marker write failed');
    const closingId = row.assistantMessageId;
    const failedMetadata = persisted.get(closingId)?.metadata;
    expect(failedMetadata?.[CONVERSATION_GENERATION_TOOL_PAUSE]).toBe(pause);
    expect(failedMetadata?.latency).toEqual(expect.any(Number));
    expect(failedMetadata).not.toHaveProperty(CONVERSATION_GENERATION_TURN_COMPLETE);
    expect(vi.mocked(executeConversationToolStep)).toHaveBeenCalledTimes(toolRounds);

    row.attempt = 2;
    const retryIndex = runtimeMocks.chat.mock.calls.length;
    await runOperation(row);

    const retryPayload = runtimeMocks.chat.mock.calls[retryIndex]?.[0] as {
      messages?: Array<{ content?: string }>;
      tools?: unknown;
    };
    expect(retryPayload.tools).toBeUndefined();
    expect(retryPayload.messages?.at(-1)?.content).toBe(TOOL_PAUSE_INSTRUCTION);
    expect(vi.mocked(executeConversationToolStep)).toHaveBeenCalledTimes(toolRounds);
    expect(row.assistantMessageId).toBe(closingId);
    const completed = persisted.get(closingId)?.metadata;
    expect(completed?.[CONVERSATION_GENERATION_TOOL_PAUSE]).toBe(pause);
    expect(completed?.[CONVERSATION_GENERATION_TURN_COMPLETE]).toBe(true);
    expect(completed).not.toHaveProperty(CONVERSATION_GENERATION_STOP_REASON);
    const settled = generationDebugMocks.logGenerationDebugSafe.mock.calls.find(
      (call: unknown[]) => call[0] === 'execute_settled',
    );
    expect(settled?.[1]).toEqual(expect.objectContaining({ outcome: 'succeeded', stopReason: pause }));
  };

  it('keeps tool_stall when generation metadata is saved before the completion write fails', async () => {
    try {
      await expectPauseSurvivesGenerationMetadata('tool_stall');
    } finally {
      vi.mocked(buildConversationChatPayload).mockResolvedValue({ payload: { messages: [] } });
    }
  });

  it('keeps tool_cap when generation metadata is saved before the completion write fails', async () => {
    try {
      await expectPauseSurvivesGenerationMetadata('tool_cap');
    } finally {
      vi.mocked(buildConversationChatPayload).mockResolvedValue({ payload: { messages: [] } });
    }
  });

  it('finishes a mixed checklist and question batch without starting a reply', async () => {
    const invoke = vi
      .mocked(executeConversationToolStep)
      .mockImplementation(async ({ payload }) => ({
        content: payload.apiName === 'ask_user' ? '{"status":"pending"}' : '{"todos":[]}',
        inputHash: payload.id,
        messageId: payload.id,
        shouldContinue: payload.apiName !== 'ask_user',
        success: true,
      }));
    vi.mocked(consumeProtocolResponse).mockResolvedValueOnce({
      content: '',
      toolCalls: [
        {
          function: { arguments: '{}', name: 'lobe-ask-user____ask_user____builtin' },
          id: 'ask',
          type: 'function',
        },
        {
          function: { arguments: '{}', name: 'lobe-todo____update_todos____builtin' },
          id: 'list',
          type: 'function',
        },
      ],
    });
    await runOperation({
      assistantMessageId: assistant.id,
      attempt: 0,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_question',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    });
    expect(invoke.mock.calls.map(([{ payload }]) => [payload.type, payload.apiName])).toEqual([
      ['builtin', 'ask_user'],
      ['builtin', 'update_todos'],
    ]);
    expect(messageMocks.create).not.toHaveBeenCalled();
    expect(consumeProtocolResponse).toHaveBeenCalledOnce();
  });

  it('does not write tool_cap when a tool stops the loop', async () => {
    vi.mocked(executeConversationToolStep).mockResolvedValue({
      content: 'tool result',
      inputHash: 'hash-stop',
      messageId: 'tool-stop',
      shouldContinue: false,
      success: true,
    });
    const row = {
      assistantMessageId: assistant.id,
      attempt: 0,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_tool_stop',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    vi.mocked(consumeProtocolResponse).mockResolvedValueOnce({
      content: 'calling tool',
      toolCalls: [{ function: { arguments: '{}', name: 'plugin____search' }, id: 'call-stop' }],
    });

    await runOperation(row, { preserveUpdate: true });

    expect(assistant.metadata).not.toHaveProperty(CONVERSATION_GENERATION_STOP_REASON);
    expect(messageMocks.create).not.toHaveBeenCalled();
    const settled = generationDebugMocks.logGenerationDebugSafe.mock.calls.find(
      (call: unknown[]) => call[0] === 'execute_settled',
    );
    expect(settled?.[1]).toEqual(
      expect.objectContaining({
        outcome: 'succeeded',
        stopReason: 'tool_shouldContinue_false',
      }),
    );
  });

  it.each([true, false])('reports HTTP MCP success=%s and resumes the model', async (success) => {
    const report = vi.spyOn(toolDiagnostics, 'reportConversationToolCompletion');
    const batch = vi.spyOn(toolDiagnostics, 'reportConversationToolBatch');
    vi.mocked(executeConversationToolStep).mockResolvedValue({
      content: success ? 'mcp ok' : 'MCP error -32602: Invalid parameters',
      inputHash: 'hash-mcp',
      isHttpMcp: true,
      messageId: 'tool-mcp',
      shouldContinue: true,
      success,
    });
    const row = {
      assistantMessageId: assistant.id,
      attempt: 0,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_mcp_tool',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    vi.mocked(consumeProtocolResponse)
      .mockResolvedValueOnce({
        content: 'calling tool',
        toolCalls: [
          {
            function: { arguments: '{}', name: 'notion____search' },
            id: 'call-mcp',
            type: 'function',
          },
        ],
      })
      .mockResolvedValueOnce({ content: 'final answer' });

    await runOperation(row, { preserveUpdate: true });

    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({
        identifier: 'notion',
        isHttpMcp: true,
        outcome: success ? 'completed' : 'failed',
        toolCallId: 'call-mcp',
      }),
    );
    expect(batch).toHaveBeenLastCalledWith(
      expect.objectContaining({ failureCount: success ? 0 : 1, resultCount: success ? 1 : 0 }),
      'settled',
    );
    expect(consumeProtocolResponse).toHaveBeenCalledTimes(2);
  });

  it('reports failed tool completions when executeConversationToolStep throws', async () => {
    const report = vi.spyOn(toolDiagnostics, 'reportConversationToolCompletion');
    vi.mocked(executeConversationToolStep).mockRejectedValue(new Error('tool exploded'));
    const row = {
      assistantMessageId: assistant.id,
      attempt: 0,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_tool_throw',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    vi.mocked(consumeProtocolResponse).mockResolvedValueOnce({
      content: 'calling tool',
      toolCalls: [{ function: { arguments: '{}', name: 'plugin____search' }, id: 'call-fail' }],
    });

    await expect(runOperation(row, { preserveUpdate: true })).rejects.toThrow('tool exploded');
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({
        identifier: 'plugin',
        outcome: 'failed',
        toolCallId: 'call-fail',
      }),
    );
  });

  it('reports thrown HTTP MCP tool completions with runtimeType mcp', async () => {
    const report = vi.spyOn(toolDiagnostics, 'reportConversationToolCompletion');
    vi.mocked(resolveConversationToolHttpMcp).mockResolvedValueOnce(true);
    vi.mocked(executeConversationToolStep).mockRejectedValue(new Error('mcp oauth failed'));
    const row = {
      assistantMessageId: assistant.id,
      attempt: 0,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_mcp_throw',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    vi.mocked(consumeProtocolResponse).mockResolvedValueOnce({
      content: 'calling tool',
      toolCalls: [{ function: { arguments: '{}', name: 'plugin____mcp' }, id: 'call-mcp-fail' }],
    });

    await expect(runOperation(row, { preserveUpdate: true })).rejects.toThrow('mcp oauth failed');
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({
        identifier: 'plugin',
        isHttpMcp: true,
        outcome: 'failed',
        toolCallId: 'call-mcp-fail',
      }),
    );
  });

  it('clears the continuation row when id persistence fails after insert', async () => {
    const created: Array<{ content: string; error?: unknown; id: string }> = [];
    const row = {
      assistantMessageId: assistant.id,
      attempt: 0,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_continue_fail',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    modelMocks.update.mockImplementation(async (_id, value) => {
      if (value.assistantMessageId && value.assistantMessageId !== assistant.id) {
        throw new Error('assistant id persist failed');
      }
      Object.assign(row, value);
      return { ...row, revision: 2, status: 'processing' };
    });
    messageMocks.create.mockImplementation(async (params, id) => {
      const next = { content: params.content, id };
      created.push(next);
      messageMocks.findById.mockImplementation(async (messageId) => {
        if (messageId === assistant.id) return { ...assistant };
        return created.find((item) => item.id === messageId);
      });
      return next;
    });
    messageMocks.update.mockImplementation(async (id, value) => {
      if (id === assistant.id) Object.assign(assistant, value);
      const current = created.find((item) => item.id === id);
      if (current) Object.assign(current, value);
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: 'calling tool',
      toolCalls: [{ function: { arguments: '{}', name: 'plugin____search' }, id: 'call-1' }],
    });

    await expect(runOperation(row, { preserveUpdate: true })).rejects.toThrow(
      'assistant id persist failed',
    );
    expect(messageMocks.create).toHaveBeenCalled();
    expect(created[0]?.content).toBe('');
  });

  it('annotates the continuation assistant after a final-attempt failure', async () => {
    const created: Array<{ content: string; error?: unknown; id: string }> = [];
    const row = {
      assistantMessageId: assistant.id,
      attempt: 8,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_continue_fail_latest',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    modelMocks.update.mockImplementation(async (_id, value) => {
      Object.assign(row, value);
      return { ...row, revision: 2, status: 'processing' };
    });
    messageMocks.create.mockImplementation(async (params, id) => {
      const next = { content: params.content, id };
      created.push(next);
      return next;
    });
    messageMocks.findById.mockImplementation(async (messageId) => {
      if (messageId === assistant.id) return assistant;
      return created.find((item) => item.id === messageId);
    });
    messageMocks.update.mockImplementation(async (id, value) => {
      if (id === assistant.id) Object.assign(assistant, value);
      const current = created.find((item) => item.id === id);
      if (current) Object.assign(current, value);
    });
    let consumeCalls = 0;
    vi.mocked(consumeProtocolResponse).mockImplementation(async () => {
      consumeCalls += 1;
      if (consumeCalls === 1) {
        return {
          content: 'calling tool',
          toolCalls: [{ function: { arguments: '{}', name: 'plugin____search' }, id: 'call-1' }],
        };
      }
      throw new Error('continuation failed');
    });

    await runOperation(row, { preserveUpdate: true });

    expect(created[0]?.error).toMatchObject({ type: 'GenerationError' });
    expect(assistant.error).toBeUndefined();
    expect(assistant.tools).toEqual([expect.objectContaining({ id: 'call-1' })]);
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({ type: 'GenerationError' }),
      expect.anything(),
    );
  });

  it('clears the continuation placeholder on cancel without failing the tool-call row', async () => {
    const created: Array<{ content: string; error?: unknown; id: string }> = [];
    const row = {
      assistantMessageId: assistant.id,
      attempt: 1,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_continue_cancel_latest',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    modelMocks.update.mockImplementation(async (_id, value) => {
      Object.assign(row, value);
      return { ...row, revision: 2, status: 'processing' };
    });
    messageMocks.create.mockImplementation(async (params, id) => {
      const next = { content: params.content, id };
      created.push(next);
      (row as { cancelRequestedAt?: Date }).cancelRequestedAt = new Date();
      row.status = 'cancelling';
      return next;
    });
    messageMocks.findById.mockImplementation(async (messageId) => {
      if (messageId === assistant.id) return assistant;
      return created.find((item) => item.id === messageId);
    });
    messageMocks.update.mockImplementation(async (id, value) => {
      if (id === assistant.id) Object.assign(assistant, value);
      const current = created.find((item) => item.id === id);
      if (current) Object.assign(current, value);
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: 'calling tool',
      toolCalls: [{ function: { arguments: '{}', name: 'plugin____search' }, id: 'call-1' }],
    });

    await runOperation(row, { preserveUpdate: true });

    expect(created[0]?.content).toBe('');
    expect(created[0]?.error).toBeUndefined();
    expect(assistant.error).toBeUndefined();
    expect(assistant.content).toBe('calling tool');
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'cancelled',
      undefined,
      expect.anything(),
    );
  });

  it('annotates the continuation assistant when conversation history is cleared', async () => {
    const created: Array<{ content: string; error?: unknown; id: string }> = [];
    const row = {
      assistantMessageId: assistant.id,
      attempt: 8,
      config: { model: 'test-model', provider: 'test-provider' },
      conversationVersion: 1,
      id: 'cgo_continue_cleared_latest',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    vi.mocked(getConversationVersion).mockResolvedValue(1);
    modelMocks.update.mockImplementation(async (_id, value) => {
      Object.assign(row, value);
      return { ...row, revision: 2, status: 'processing' };
    });
    messageMocks.create.mockImplementation(async (params, id) => {
      const next = { content: params.content, id };
      created.push(next);
      vi.mocked(getConversationVersion).mockResolvedValue(2);
      return next;
    });
    messageMocks.findById.mockImplementation(async (messageId) => {
      if (messageId === assistant.id) return assistant;
      return created.find((item) => item.id === messageId);
    });
    messageMocks.update.mockImplementation(async (id, value) => {
      if (id === assistant.id) Object.assign(assistant, value);
      const current = created.find((item) => item.id === id);
      if (current) Object.assign(current, value);
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: 'calling tool',
      toolCalls: [{ function: { arguments: '{}', name: 'plugin____search' }, id: 'call-1' }],
    });

    await runOperation(row, { preserveUpdate: true });

    expect(created[0]?.error).toMatchObject({ type: 'ConversationCleared' });
    expect(assistant.error).toBeUndefined();
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'interrupted',
      expect.objectContaining({ type: 'ConversationCleared' }),
      expect.anything(),
    );
  });
});

describe('executeConversationGeneration dangling assistant pointer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    modelMocks.insertEvent.mockResolvedValue({ id: 1 });
    modelMocks.isSupersededByLaneGeneration.mockResolvedValue(false);
    modelMocks.touchHeartbeat.mockResolvedValue({ status: 'processing' });
    modelMocks.finalizeActive.mockImplementation(async (id, status) => ({
      id,
      revision: 5,
      status,
    }));
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: [{ content: 'hi', id: 'user-1', role: 'user' }],
      topics: [],
    });
    runtimeMocks.chat.mockResolvedValue(new Response());
    vi.mocked(consumeProtocolResponse).mockReset();
    vi.mocked(consumeProtocolResponse).mockResolvedValue({ content: 'recovered answer' });
  });

  it('recreates a missing owned assistant and stores the recovered response', async () => {
    const ghost = {
      content: LOADING_FLAT,
      id: 'ghost-asst',
      metadata: {} as Record<string, unknown>,
      role: 'assistant',
    };
    let created = false;
    const row = {
      assistantMessageId: ghost.id,
      attempt: 1,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_ghost',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    messageMocks.findById.mockImplementation(async (id) =>
      id === ghost.id && created ? ghost : undefined,
    );
    messageMocks.create.mockImplementation(async (params, id) => {
      created = true;
      ghost.content = params.content;
      return { ...ghost, id, content: params.content };
    });
    messageMocks.update.mockImplementation(async (id, value) => {
      if (id === ghost.id) Object.assign(ghost, value);
    });
    messageMocks.updateMetadata.mockImplementation(async (id, value) => {
      if (id === ghost.id) ghost.metadata = { ...ghost.metadata, ...value };
    });

    await runOperation(row);

    expect(messageMocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ content: LOADING_FLAT, role: 'assistant' }),
      'ghost-asst',
    );
    expect(ghost.content).toBe('recovered answer');
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'succeeded',
      undefined,
      expect.anything(),
    );
  });

  it('refuses to mark success when the assistant row is missing after generation', async () => {
    const ghost = {
      content: LOADING_FLAT,
      id: 'ghost-asst',
      metadata: {} as Record<string, unknown>,
      role: 'assistant',
    };
    let created = false;
    let vanished = false;
    const row = {
      assistantMessageId: ghost.id,
      attempt: 8,
      config: { model: 'test-model', provider: 'test-provider' },
      id: 'cgo_ghost_missing',
      kind: 'chat',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    messageMocks.findById.mockImplementation(async (id) => {
      if (id !== ghost.id || vanished || !created) return undefined;
      return ghost;
    });
    messageMocks.create.mockImplementation(async (params, id) => {
      created = true;
      ghost.content = params.content;
      return { ...ghost, id, content: params.content };
    });
    messageMocks.update.mockResolvedValue(undefined);
    messageMocks.updateMetadata.mockResolvedValue(undefined);
    vi.mocked(consumeProtocolResponse).mockImplementation(async () => {
      vanished = true;
      return { content: 'secret answer' };
    });

    await runOperation(row);

    expect(modelMocks.finalizeActive).not.toHaveBeenCalledWith(
      row.id,
      'succeeded',
      expect.anything(),
      expect.anything(),
    );
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({
        message: 'Assistant message is missing after generation.',
      }),
      expect.anything(),
    );
  });
});

describe('executeConversationGeneration memory compaction', () => {
  beforeEach(() => {
    vi.stubEnv('KEY_VAULTS_SECRET', 'test-compaction-key');
    vi.clearAllMocks();
    modelMocks.insertEvent.mockResolvedValue({ id: 1 });
    modelMocks.isSupersededByLaneGeneration.mockResolvedValue(false);
    modelMocks.touchHeartbeat.mockResolvedValue({ status: 'processing' });
    modelMocks.finalizeActive.mockImplementation(async (id, status) => ({
      id,
      revision: 5,
      status,
    }));
    runtimeMocks.chat.mockResolvedValue(new Response());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('summarizes the stored tool body before an optimistic send and rejects a stale plan', async () => {
    const rows = [
      { content: 'look up my tier', id: 'u1', role: 'user', topicId: 'topic-1' },
      {
        content: '{"tier":"silver"}',
        id: 't1',
        metadata: { serverExecuted: true, serverToolSuccess: true },
        role: 'tool',
        topicId: 'topic-1',
      },
      { content: 'done', id: 'a1', role: 'assistant', topicId: 'topic-1' },
    ] as UIChatMessage[];
    const client = sanitizeServerToolMessagesForClient(rows);
    const input = {
      expectedFingerprint: compactionHelpers.createCompactionFingerprint({ messages: client }),
      messageCount: rows.length,
      preSend: true,
      topicId: 'topic-1',
    };
    const topics = [{ id: input.topicId, sessionId: 'session-1' }];
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({ messages: rows, topics });
    userMocks.getUserState.mockResolvedValueOnce({
      settings: { systemAgent: { historyCompress: { model: 'gpt-5-mini', provider: 'openai' } } },
    });
    vi.mocked(loadConversationRuntimeState).mockResolvedValueOnce({} as any);
    vi.mocked(consumeProtocolResponse).mockResolvedValueOnce({ content: 'tier is silver' });
    const result = await summarizeInlineCompaction({} as any, 'user-1', input);
    expect(result).toEqual({ historySummary: 'tier is silver', messageCountIncluded: 3 });
    expect(client[1].content).toBe('');
    expect(runtimeMocks.chat.mock.calls[0][0].model).toBe('gpt-5-mini');
    expect(runtimeMocks.chat.mock.calls[0][0].messages[1].content).toContain(rows[1].content);

    const save = () => persistMemoryCompactionIfCurrent({
      candidateMessageIds: client.map(({ id }) => id),
      compactedThroughMessageId: client[result!.messageCountIncluded - 1].id,
      expectedFingerprint: input.expectedFingerprint,
      expectedHistorySummary: '',
      historySummary: result!.historySummary,
      messageModel: {
        lockCompactionCandidateRows: messageMocks.lockCompactionCandidateRows,
        queryMainTopicBoundaryRows: messageMocks.queryMainTopicBoundaryRows,
      },
      metadata: {},
      topicId: input.topicId,
      topicModel: { findById: topicMocks.findById, update: topicMocks.update },
    });
    topicMocks.findById.mockResolvedValue(topics[0]);
    messageMocks.lockCompactionCandidateRows.mockResolvedValue(rows);
    messageMocks.queryMainTopicBoundaryRows.mockResolvedValue(rows);
    rows[1].content = '{"tier":"bronze"}';
    await expect(save()).resolves.toEqual({ accepted: false });
    await expect(summarizeInlineCompaction({} as any, 'user-1', input)).resolves.toBeNull();
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({ messages: [], topics });
    await expect(summarizeInlineCompaction({} as any, 'user-1', input)).resolves.toBeNull();
    expect(runtimeMocks.chat).toHaveBeenCalledTimes(1);
    expect(topicMocks.update).not.toHaveBeenCalled();

    rows[1].content = '{"tier":"silver"}';
    await expect(save()).resolves.toMatchObject({
      accepted: true,
      metadata: { historySummaryLastMessageId: 'a1' },
    });
    expect(topicMocks.update).toHaveBeenCalledTimes(1);
  });

  it('limits the stored pre-send prefix to three complete batches and honors Stop', async () => {
    const rows = Array.from({ length: 61 }, (_, index) => [
      { content: 'question', id: 'u' + index, role: 'user', topicId: 't' },
      {
        content: 'result',
        id: 'r' + index,
        metadata: { serverExecuted: true },
        role: 'tool',
        topicId: 't',
      },
    ]).flat() as UIChatMessage[];
    const input = {
      expectedFingerprint: compactionHelpers.createCompactionFingerprint({
        messages: sanitizeServerToolMessagesForClient(rows),
      }),
      messageCount: rows.length,
      preSend: true,
      topicId: 't',
    };
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({ messages: rows, topics: [{ id: 't' }] });
    vi.mocked(loadConversationRuntimeState).mockResolvedValue({} as any);
    vi.mocked(consumeProtocolResponse).mockResolvedValue({ content: 'merged' });
    await expect(summarizeInlineCompaction({} as any, 'user-1', input)).resolves.toEqual({
      historySummary: 'merged',
      messageCountIncluded: 120,
    });
    expect(runtimeMocks.chat).toHaveBeenCalledTimes(3);

    const controller = new AbortController();
    vi.mocked(consumeProtocolResponse).mockImplementationOnce(async () => {
      controller.abort();
      return { content: 'interrupted' };
    });
    await expect(
      summarizeInlineCompaction({} as any, 'user-1', input, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(runtimeMocks.chat).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['token_threshold', 'unchanged'],
    ['manual', 'unchanged'],
    ['token_threshold', 'before summary'],
    ['manual', 'before persist'],
  ] as const)('validates hidden tool output for %s (edit: %s)', async (trigger, edit) => {
    const tool = {
      content: '{"tier":"silver"}',
      id: 'tool-1',
      metadata: { serverExecuted: true, serverToolSuccess: true },
      role: 'tool',
    } as UIChatMessage;
    const original = [
      { content: 'look this up', id: 'u1', role: 'user' },
      // An assistant that only calls a tool can have SQL NULL content.
      { content: null, id: 'a1', role: 'assistant' },
      tool,
      {
        content: 'legacy MCP result',
        id: 'legacy',
        plugin: { identifier: 'legacy-mcp' },
        pluginState: { chathubMcpResultRecovery: { status: 'persisted' } },
        role: 'tool',
      },
      { content: 'browser result', id: 'browser', role: 'tool' },
      { content: 'done', id: 'a2', role: 'assistant' },
    ] as UIChatMessage[];
    const client = sanitizeServerToolMessagesForClient(original);
    expect(client[2].content).toBe('');
    expect(client[3].content).toBe('');
    expect(client[3].compactionToolDigest).toMatch(/^[\da-f]{64}$/);
    expect(client[4].content).toBe('browser result');
    expect(client[4].compactionToolDigest).toBeUndefined();
    expect(JSON.stringify(client)).not.toContain(tool.content);
    const plan = {
      candidateMessageIds: client.map(({ id }) => id),
      expectedFingerprint: compactionHelpers.createCompactionFingerprint({ messages: client }),
      expectedHistorySummary: '',
      trigger,
    };
    const edited = original.map((message) =>
      message === tool ? { ...message, content: '{"tier":"bronze"}' } : message,
    );
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: edit === 'before summary' ? edited : original,
    });
    topicMocks.findById.mockResolvedValue({ id: 'topic-1', metadata: {} });
    messageMocks.lockCompactionCandidateRows.mockResolvedValue(
      (edit === 'before persist' ? edited : original).map((message) => ({
        ...message,
        threadId: null,
      })),
    );
    messageMocks.queryMainTopicBoundaryRows.mockResolvedValue(original);
    vi.mocked(withConversationWriteLockOrThrow).mockImplementation(async (_db, _userId, work) =>
      work({} as any),
    );
    vi.mocked(consumeProtocolResponse).mockResolvedValue({ content: 'fresh summary' });

    await runOperation({
      config: { compaction: plan, model: 'gpt-5-mini', provider: 'openai' },
      id: 'cgo_tool_compaction',
      kind: 'memory_compaction',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      sessionId: 'session-1',
      topicId: 'topic-1',
      userId: 'user-1',
    });

    expect(runtimeMocks.chat).toHaveBeenCalledTimes(edit === 'before summary' ? 0 : 1);
    if (edit !== 'before summary') {
      expect(runtimeMocks.chat.mock.calls[0][0].messages[1].content).toContain(tool.content);
    }
    if (edit === 'unchanged') {
      expect(topicMocks.update).toHaveBeenCalledWith(
        'topic-1',
        expect.objectContaining({
          historySummary: 'fresh summary',
          metadata: expect.objectContaining({ historySummaryLastMessageId: 'a2' }),
        }),
      );
    } else {
      expect(topicMocks.update).not.toHaveBeenCalled();
      expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
        'cgo_tool_compaction',
        'interrupted',
        expect.objectContaining({ type: 'CompactionInvalidated' }),
        expect.anything(),
      );
    }
  });

  it('fails empty summaries once instead of Graphile-retrying a thinking-only reply', async () => {
    const candidateMessages = [
      { content: 'hello', id: 'u1', role: 'user', updatedAt: 1 },
      { content: 'world', id: 'a1', role: 'assistant', updatedAt: 1 },
    ];
    const expectedHistorySummary = '';
    const expectedFingerprint = compactionHelpers.createCompactionFingerprint({
      messages: candidateMessages as any,
      summary: expectedHistorySummary,
    });
    const row = {
      attempt: 0,
      config: {
        compaction: {
          candidateMessageIds: ['u1', 'a1'],
          debugSpanId: 'cd_0123456789abcdef',
          expectedFingerprint,
          expectedHistorySummary,
          trigger: 'manual',
        },
        model: 'gpt-5-mini',
        provider: 'openai',
      },
      id: 'cgo_empty_compaction',
      kind: 'memory_compaction',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      sessionId: 'session-1',
      status: 'pending',
      topicId: 'topic-1',
      userId: 'user-1',
    };
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: candidateMessages,
      topics: [],
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: '   ',
      reasoning: { content: 'hidden thoughts' },
    });

    await runOperation(row);

    expect(runtimeMocks.chat).toHaveBeenCalledWith(
      expect.objectContaining({
        max_tokens: 2648,
        model: 'gpt-5-mini',
        reasoning_effort: 'minimal',
        stream: true,
      }),
      expect.anything(),
    );
    const compactionPayload = runtimeMocks.chat.mock.calls[0][0] as {
      messages: Array<{ content: string; role: string }>;
    };
    expect(compactionPayload.messages[0].content).toContain('limited to 600 tokens');
    expect(modelMocks.markForRetry).not.toHaveBeenCalled();
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({
        body: {
          contentChars: 0,
          name: 'EmptyCompactionSummaryError',
          reasoningChars: 15,
        },
        message: 'Memory compaction returned an empty summary.',
        type: 'GenerationError',
      }),
      expect.objectContaining({ attempt: 1, laneGeneration: 1 }),
    );
    expect(generationDebugMocks.logGenerationDebugSafe).toHaveBeenCalledWith(
      'execute_started',
      expect.objectContaining({
        kind: 'memory_compaction',
        model: 'gpt-5-mini',
        provider: 'openai',
      }),
    );
    expect(generationDebugMocks.logGenerationDebugSafe).toHaveBeenCalledWith(
      'execute_settled',
      expect.objectContaining({
        contentChars: 0,
        kind: 'memory_compaction',
        model: 'gpt-5-mini',
        outcome: 'failed',
        provider: 'openai',
        reasoningChars: 15,
      }),
    );
    expect(compactionDebugMocks.logCompactionDebugSafe).toHaveBeenCalledWith(
      'worker_settled',
      expect.objectContaining({
        candidateCount: 2,
        contentChars: 0,
        model: 'gpt-5-mini',
        outcome: 'failed',
        provider: 'openai',
        reasoningChars: 15,
        spanId: 'cd_0123456789abcdef',
        trigger: 'manual',
      }),
    );
  });

  it('fails a context-length overflow once instead of Graphile-retrying the same prompt', async () => {
    const candidateMessages = [
      { content: 'hello', id: 'u1', role: 'user', updatedAt: 1 },
      { content: 'world', id: 'a1', role: 'assistant', updatedAt: 1 },
    ];
    const expectedHistorySummary = '';
    const expectedFingerprint = compactionHelpers.createCompactionFingerprint({
      messages: candidateMessages as any,
      summary: expectedHistorySummary,
    });
    const row = {
      attempt: 0,
      config: {
        compaction: {
          candidateMessageIds: ['u1', 'a1'],
          debugSpanId: 'cd_0123456789abcdef',
          expectedFingerprint,
          expectedHistorySummary,
          trigger: 'manual',
        },
        model: 'deepseek-v4-flash',
        provider: 'deepseek',
      },
      id: 'cgo_overflow_compaction',
      kind: 'memory_compaction',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      sessionId: 'session-1',
      status: 'pending',
      topicId: 'topic-1',
      userId: 'user-1',
    };
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: candidateMessages,
      topics: [],
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: '',
      error: {
        message:
          "This model's maximum context length is 1048576 tokens. However, you requested 1832697 tokens (1830049 in the messages, 2648 in the completion).",
        type: 'ProviderBizError',
      },
    });

    await runOperation(row);

    expect(modelMocks.markForRetry).not.toHaveBeenCalled();
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({
        message: expect.stringContaining('maximum context length'),
        type: 'GenerationError',
      }),
      expect.objectContaining({ attempt: 1, laneGeneration: 1 }),
    );
  });

  it('soft-stubs oversized turns using the snapshot summarizer window instead of failing the job', async () => {
    const candidateMessages = [
      { content: '汉'.repeat(20_000), id: 'u1', role: 'user', updatedAt: 1 },
      { content: '汉'.repeat(20_000), id: 'a1', role: 'assistant', updatedAt: 1 },
    ];
    const expectedHistorySummary = '';
    const expectedFingerprint = compactionHelpers.createCompactionFingerprint({
      messages: candidateMessages as any,
      summary: expectedHistorySummary,
    });
    const row = {
      attempt: 0,
      config: {
        compaction: {
          candidateMessageIds: ['u1', 'a1'],
          expectedFingerprint,
          expectedHistorySummary,
          summarizerContextWindow: 8192,
          trigger: 'manual',
        },
        model: 'custom-8k-summarizer',
        provider: 'ollama',
      },
      id: 'cgo_custom_window_compaction',
      kind: 'memory_compaction',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      sessionId: 'session-1',
      status: 'pending',
      topicId: 'topic-1',
      userId: 'user-1',
    };
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: candidateMessages,
      topics: [],
    });
    topicMocks.findById.mockResolvedValue({
      historySummary: expectedHistorySummary,
      id: 'topic-1',
      metadata: {},
    });
    messageMocks.lockCompactionCandidateRows.mockImplementation(async (ids: string[]) =>
      ids
        .map((id) => candidateMessages.find((message) => message.id === id))
        .filter(Boolean)
        .map((message) => ({ ...message, threadId: null })),
    );
    messageMocks.queryMainTopicBoundaryRows.mockResolvedValue(
      candidateMessages.map(({ id, role }) => ({ id, role })),
    );
    topicMocks.update.mockResolvedValue({ id: 'topic-1' });
    vi.mocked(withConversationWriteLockOrThrow).mockImplementation(async (_db, _userId, work) =>
      work({} as any),
    );

    await runOperation(row);

    expect(runtimeMocks.chat).not.toHaveBeenCalled();
    expect(modelMocks.markForRetry).not.toHaveBeenCalled();
    expect(topicMocks.update).toHaveBeenCalledWith(
      'topic-1',
      expect.objectContaining({
        historySummary: expect.stringContaining('oversized message'),
        metadata: expect.objectContaining({
          historySummaryLastMessageId: 'a1',
        }),
      }),
    );
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'succeeded',
      undefined,
      expect.anything(),
    );
  });

  it.each([
    ['minimal', 400, 2448],
    ['balanced', 600, 2648],
    ['rich', 800, 2848],
  ] as const)(
    'embeds the %s summary cap in the durable prompt and completion budget',
    async (level, summaryCap, maxTokens) => {
      const candidateMessages = [
        { content: 'hello', id: 'u1', role: 'user', updatedAt: 1 },
        { content: 'world', id: 'a1', role: 'assistant', updatedAt: 1 },
      ];
      const expectedHistorySummary = '';
      const expectedFingerprint = compactionHelpers.createCompactionFingerprint({
        messages: candidateMessages as any,
        summary: expectedHistorySummary,
      });
      aiChatMocks.getMessagesAndTopics.mockResolvedValue({
        messages: candidateMessages,
        topics: [],
      });
      vi.mocked(consumeProtocolResponse).mockResolvedValue({
        content: '   ',
        reasoning: { content: 'hidden thoughts' },
      });

      await runOperation({
        attempt: 0,
        config: {
          chatConfig: { assistanceLevel: level },
          compaction: {
            candidateMessageIds: ['u1', 'a1'],
            debugSpanId: 'cd_0123456789abcdef',
            expectedFingerprint,
            expectedHistorySummary,
            trigger: 'manual',
          },
          model: 'gpt-5-mini',
          provider: 'openai',
        },
        id: `cgo_cap_${level}`,
        kind: 'memory_compaction',
        lane: 'lane-1',
        laneGeneration: 1,
        revision: 0,
        sessionId: 'session-1',
        status: 'pending',
        topicId: 'topic-1',
        userId: 'user-1',
      });

      const compactionPayload = runtimeMocks.chat.mock.calls[0][0] as {
        max_tokens?: number;
        messages: Array<{ content: string }>;
      };
      expect(compactionPayload.messages[0].content).toContain(`limited to ${summaryCap} tokens`);
      expect(compactionPayload.max_tokens).toBe(maxTokens);
    },
  );
});

describe('executeConversationGeneration context overflow self-healing', () => {
  const topicMessages = [
    { content: 'first question', id: 'u1', role: 'user', updatedAt: 1 },
    { content: 'first answer', id: 'a1', role: 'assistant', updatedAt: 1 },
    { content: 'current question', id: 'u2', role: 'user', updatedAt: 1 },
  ];
  const assistant = {
    content: LOADING_FLAT,
    error: undefined as unknown,
    id: 'asst-1',
    metadata: {} as Record<string, unknown>,
    role: 'assistant',
    tools: [] as unknown[],
  };

  const buildChatOperation = (overrides: Record<string, unknown> = {}) => ({
    assistantMessageId: assistant.id,
    attempt: 0,
    config: { model: 'test-model', provider: 'test-provider' },
    id: 'cgo_overflow_chat',
    kind: 'chat',
    lane: 'lane-1',
    laneGeneration: 1,
    parentMessageId: 'u2',
    revision: 0,
    sessionId: 'session-1',
    status: 'pending',
    topicId: 'topic-1',
    userId: 'user-1',
    ...overrides,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    modelMocks.insertEvent.mockResolvedValue({ id: 1 });
    modelMocks.isSupersededByLaneGeneration.mockResolvedValue(false);
    modelMocks.touchHeartbeat.mockResolvedValue({ status: 'processing' });
    modelMocks.finalizeActive.mockImplementation(async (id, status) => ({
      id,
      revision: 5,
      status,
    }));
    assistant.content = LOADING_FLAT;
    assistant.error = undefined;
    assistant.metadata = {};
    assistant.tools = [];
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: [...topicMessages, { ...assistant, parentId: 'u2', updatedAt: 1 }],
      topics: [],
    });
    topicMocks.findById.mockResolvedValue({
      historySummary: '',
      id: 'topic-1',
      metadata: {},
    });
    topicMocks.update.mockResolvedValue({ id: 'topic-1' });
    messageMocks.findById.mockImplementation(async (id) =>
      id === assistant.id ? { ...assistant, metadata: { ...assistant.metadata } } : undefined,
    );
    messageMocks.update.mockImplementation(async (id, value) => {
      if (id === assistant.id) Object.assign(assistant, value);
    });
    messageMocks.updateMetadata.mockImplementation(async (id, value) => {
      if (id === assistant.id) assistant.metadata = { ...assistant.metadata, ...value };
    });
    messageMocks.lockCompactionCandidateRows.mockImplementation(async (ids: string[]) =>
      ids
        .map((id) => topicMessages.find((message) => message.id === id))
        .filter(Boolean)
        .map((message) => ({ ...message, threadId: null })),
    );
    messageMocks.queryMainTopicBoundaryRows.mockResolvedValue(
      topicMessages.map(({ id, role }) => ({ id, role })),
    );
    vi.mocked(withConversationWriteLockOrThrow).mockImplementation(async (_db, _userId, work) =>
      work({} as any),
    );
    runtimeMocks.chat.mockResolvedValue(new Response());
  });

  it('threads the persisted span through durable image Retry execution', async () => {
    const row = buildChatOperation({
      config: {
        debugSpanId: 'gd_0123456789abcdef',
        imageRetry: { messageId: 'image-tool-1', toolCallId: 'image-call-1' },
        model: 'test-model',
        provider: 'test-provider',
      },
    });
    messageMocks.findById.mockImplementation(async (id: string) => {
      if (id === 'image-tool-1') {
        return {
          id,
          metadata: { chatImage: { items: [] } },
          parentId: assistant.id,
          role: 'tool',
        };
      }
      if (id === assistant.id) return { ...assistant, metadata: { ...assistant.metadata } };
      return undefined;
    });
    vi.mocked(executeConversationToolStep).mockImplementationOnce(async ({ onPrepared }) => {
      await onPrepared?.({ messageId: 'image-tool-1' } as never);
      return {
        content: '[]',
        inputHash: 'image-hash',
        messageId: 'image-tool-1',
        shouldContinue: true,
        success: true,
      };
    });

    await runOperation(row);

    expect(executeConversationToolStep).toHaveBeenCalledWith(
      expect.objectContaining({
        debugSpanId: 'gd_0123456789abcdef',
        operationId: row.id,
        payload: expect.objectContaining({ id: 'image-call-1' }),
      }),
    );
    expect(modelMocks.insertEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: { messageId: 'image-tool-1', phase: 'tools' },
        type: 'snapshot',
      }),
    );
  });

  it('compacts once and retries the model call when the provider rejects with overflow', async () => {
    const row = buildChatOperation();
    vi.mocked(consumeProtocolResponse)
      // 1. main model call overflows
      .mockResolvedValueOnce({
        content: '',
        error: {
          message: "This model's maximum context length is 128000 tokens.",
          type: 'ProviderBizError',
        },
      })
      // 2. recovery summarizer succeeds
      .mockResolvedValueOnce({ content: 'compacted summary' })
      // 3. retried main model call succeeds
      .mockResolvedValueOnce({ content: 'recovered answer' });

    await runOperation(row);

    expect(runtimeMocks.chat).toHaveBeenCalledTimes(3);
    // Retry budget was not burned and the operation did not fail.
    expect(modelMocks.markForRetry).not.toHaveBeenCalled();
    // The retry flag was persisted on the operation config before compacting.
    expect(modelMocks.update).toHaveBeenCalledWith(
      row.id,
      expect.objectContaining({
        config: expect.objectContaining({ contextOverflowRetried: true }),
      }),
      expect.anything(),
    );
    // The failed assistant row was reset before the retry.
    expect(messageMocks.update).toHaveBeenCalledWith(
      assistant.id,
      expect.objectContaining({ content: LOADING_FLAT, error: null }),
    );
    expect(assistant.content).toBe('recovered answer');
    expect(assistant.metadata[CONVERSATION_GENERATION_TURN_COMPLETE]).toBe(true);
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'succeeded',
      undefined,
      expect.anything(),
    );
    expect(generationDebugMocks.logGenerationDebugSafe).toHaveBeenCalledWith(
      'context_overflow_retry',
      expect.objectContaining({ candidateCount: 2, lane: 'worker' }),
    );
  });

  it('retains tool results from the current send when overflow recovery rebuilds the payload', async () => {
    const row = buildChatOperation();
    // Live transcript that grows as the turn persists rows: the tool result
    // lands AFTER the initial payload was built from the pre-send snapshot, so
    // a recovery rebuild from that stale snapshot would drop it (F1).
    const live = [
      ...topicMessages.map((message) => ({ ...message })),
      { ...assistant, parentId: 'u2', updatedAt: 1 },
    ] as any[];
    aiChatMocks.getMessagesAndTopics.mockImplementation(async () => ({
      messages: live.map((message) => ({ ...message })),
      topics: [],
    }));
    messageMocks.findById.mockImplementation(async (id) => live.find((m) => m.id === id));
    messageMocks.update.mockImplementation(async (id, value) => {
      Object.assign(
        live.find((m) => m.id === id)!,
        value,
      );
    });
    messageMocks.updateMetadata.mockImplementation(async (id, value) => {
      const message = live.find((m) => m.id === id)!;
      message.metadata = { ...message.metadata, ...value };
    });
    messageMocks.create.mockImplementation(async (value: any, id?: string) => {
      const record = { ...value, id: id || 'tool-result-1', updatedAt: 1 };
      live.push(record);
      return record;
    });
    messageMocks.findToolMessageByCall.mockResolvedValue(undefined);
    vi.mocked(executeConversationToolStep).mockResolvedValue({
      content: 'TRANSFER_ALREADY_COMPLETED',
      shouldContinue: true,
      success: true,
    } as any);
    vi.mocked(consumeProtocolResponse)
      // 1. main model call requests a (possibly mutating) tool
      .mockResolvedValueOnce({
        content: '',
        toolCalls: [
          { function: { arguments: '{}', name: 'mcp-transfer____transfer' }, id: 'call-1' },
        ],
      } as any)
      // 2. continuation call overflows
      .mockResolvedValueOnce({
        content: '',
        error: { message: 'maximum context length exceeded', type: 'ProviderBizError' },
      })
      // 3. recovery summarizer succeeds
      .mockResolvedValueOnce({ content: 'summary' })
      // 4. retried main model call succeeds
      .mockResolvedValueOnce({ content: 'done' });

    await runOperation(row);

    const payloadCalls = vi.mocked(buildConversationChatPayload).mock.calls;
    // initial build + post-tool continuation + overflow recovery rebuild
    expect(payloadCalls).toHaveLength(3);
    // The continuation AND the recovery rebuild must both contain the executed
    // tool result — dropping it could let the model repeat a completed mutation.
    expect(
      payloadCalls[1][0].messages.some((m: any) => m.content === 'TRANSFER_ALREADY_COMPLETED'),
    ).toBe(true);
    expect(
      payloadCalls[2][0].messages.some((m: any) => m.content === 'TRANSFER_ALREADY_COMPLETED'),
    ).toBe(true);
  });

  it('summarizes overflow recovery with the configured History Compress model', async () => {
    userMocks.getUserState.mockResolvedValue({
      settings: {
        systemAgent: { historyCompress: { model: 'summary-model', provider: 'summary-provider' } },
      },
    });
    const row = buildChatOperation();
    vi.mocked(consumeProtocolResponse)
      // 1. main model call overflows
      .mockResolvedValueOnce({
        content: '',
        error: { message: 'maximum context length exceeded', type: 'ProviderBizError' },
      })
      // 2. recovery summarizer succeeds
      .mockResolvedValueOnce({ content: 'summary' })
      // 3. retried main model call succeeds
      .mockResolvedValueOnce({ content: 'done' });

    try {
      await runOperation(row);

      expect(runtimeMocks.chat).toHaveBeenCalledTimes(3);
      // The middle call is the recovery summarizer — it must use the configured
      // History Compress model, not the chat model ('test-model').
      expect(runtimeMocks.chat.mock.calls[1][0].model).toBe('summary-model');
    } finally {
      userMocks.getUserState.mockReset();
    }
  });

  it('overflow retry preserves the current query retrieval', async () => {
    const row = buildChatOperation({
      config: { model: 'test-model', provider: 'test-provider', ragQuery: 'current question' },
    });
    vi.mocked(consumeProtocolResponse)
      // 1. main model call overflows
      .mockResolvedValueOnce({
        content: '',
        error: { message: 'maximum context length exceeded', type: 'ProviderBizError' },
      })
      // 2. recovery summarizer succeeds
      .mockResolvedValueOnce({ content: 'summary' })
      // 3. retried main model call succeeds
      .mockResolvedValueOnce({ content: 'done' });

    await runOperation(row);

    const calls = vi.mocked(buildConversationChatPayload).mock.calls;
    expect(calls).toHaveLength(2);
    expect(messageMocks.updateMessageRAG).toHaveBeenCalledWith(row.assistantMessageId, {
      ragQueryId: 'query',
      fileChunks: [{ id: 'retrieved-chunk', similarity: 0.8 }],
    });
    // Retrieval really happened on the first build (not a vacuous assertion)...
    expect(calls[0][0].messages.find((m: any) => m.id === 'u2')?.content).toContain(
      'RETRIEVED_FACT',
    );
    // ...and the recovery rebuild from fresh rows reapplies the same in-memory
    // augmentation instead of silently dropping the retrieved knowledge (R2).
    expect(calls[1][0].messages.find((m: any) => m.id === 'u2')?.content).toContain(
      'RETRIEVED_FACT',
    );
  });

  it('recovery uses the configured custom summarizer window', async () => {
    userMocks.getUserState.mockResolvedValue({
      settings: {
        systemAgent: {
          historyCompress: { model: 'small-custom-model', provider: 'custom-provider' },
        },
      },
    });
    vi.mocked(loadConversationRuntimeState).mockResolvedValue({
      enabledAiModels: [
        { contextWindowTokens: 8192, id: 'small-custom-model', providerId: 'custom-provider' },
      ],
    } as any);
    const splitSpy = vi.spyOn(compactionHelpers, 'splitCompactionBatches');
    vi.mocked(consumeProtocolResponse)
      .mockResolvedValueOnce({
        content: '',
        error: { message: 'maximum context length exceeded', type: 'ProviderBizError' },
      })
      .mockResolvedValueOnce({ content: 'summary' })
      .mockResolvedValueOnce({ content: 'done' });

    try {
      await runOperation(buildChatOperation());
      // The summarizer selection is the configured custom model (F6)...
      expect(runtimeMocks.chat.mock.calls[1][0].model).toBe('small-custom-model');
      // ...and the planner batches against the card's real 8,192-token window,
      // not the 128k model-bank fallback (R5).
      expect(splitSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ summarizerContextWindow: 8192 }),
      );
    } finally {
      splitSpy.mockRestore();
      userMocks.getUserState.mockReset();
      vi.mocked(loadConversationRuntimeState).mockResolvedValue({});
    }
  });

  it('finalizes failed when the retried call overflows again', async () => {
    const row = buildChatOperation({ id: 'cgo_overflow_twice' });
    vi.mocked(consumeProtocolResponse)
      .mockResolvedValueOnce({
        content: '',
        error: {
          message: "This model's maximum context length is 128000 tokens.",
          type: 'ProviderBizError',
        },
      })
      .mockResolvedValueOnce({ content: 'compacted summary' })
      .mockResolvedValueOnce({
        content: '',
        error: {
          message: "This model's maximum context length is 128000 tokens.",
          type: 'ProviderBizError',
        },
      });

    await runOperation(row);

    expect(runtimeMocks.chat).toHaveBeenCalledTimes(3);
    expect(modelMocks.markForRetry).not.toHaveBeenCalled();
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({
        message: expect.stringContaining('maximum context length'),
      }),
      expect.anything(),
    );
  });

  it('does not attempt recovery when the operation already carries the retry flag', async () => {
    const row = buildChatOperation({
      config: {
        contextOverflowRetried: true,
        model: 'test-model',
        provider: 'test-provider',
      },
      id: 'cgo_overflow_flagged',
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: '',
      error: {
        message: "This model's maximum context length is 128000 tokens.",
        type: 'ProviderBizError',
      },
    });

    await runOperation(row);

    // Only the overflowing main call — no summarizer, no retry.
    expect(runtimeMocks.chat).toHaveBeenCalledTimes(1);
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({
        message: expect.stringContaining('maximum context length'),
      }),
      expect.anything(),
    );
  });

  it('keeps the error bubble when there is no compactable history', async () => {
    const row = buildChatOperation({ id: 'cgo_overflow_empty' });
    aiChatMocks.getMessagesAndTopics.mockResolvedValue({
      messages: [
        { content: 'current question', id: 'u2', role: 'user', updatedAt: 1 },
        { ...assistant, parentId: 'u2', updatedAt: 1 },
      ],
      topics: [],
    });
    vi.mocked(consumeProtocolResponse).mockResolvedValue({
      content: '',
      error: {
        message: "This model's maximum context length is 128000 tokens.",
        type: 'ProviderBizError',
      },
    });

    await runOperation(row);

    expect(runtimeMocks.chat).toHaveBeenCalledTimes(1);
    expect(generationDebugMocks.logGenerationDebugSafe).toHaveBeenCalledWith(
      'context_overflow_recovery_skipped',
      expect.objectContaining({ reason: 'no_compactable_history' }),
    );
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'failed',
      expect.objectContaining({
        message: expect.stringContaining('maximum context length'),
      }),
      expect.anything(),
    );
  });
});

describe('executeConversationGeneration compaction summarizer timeout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    modelMocks.insertEvent.mockResolvedValue({ id: 1 });
    modelMocks.isSupersededByLaneGeneration.mockResolvedValue(false);
    modelMocks.touchHeartbeat.mockResolvedValue({ status: 'processing' });
    modelMocks.finalizeActive.mockImplementation(async (id, status) => ({
      id,
      revision: 5,
      status,
    }));
  });

  it('fails once without a Graphile retry when the summarizer exceeds its deadline', async () => {
    process.env.CONTEXT_COMPACTION_SUMMARIZER_TIMEOUT_MS = '30';
    try {
      const candidateMessages = [
        { content: 'hello', id: 'u1', role: 'user', updatedAt: 1 },
        { content: 'world', id: 'a1', role: 'assistant', updatedAt: 1 },
      ];
      const expectedFingerprint = compactionHelpers.createCompactionFingerprint({
        messages: candidateMessages as any,
        summary: '',
      });
      const row = {
        attempt: 0,
        config: {
          compaction: {
            candidateMessageIds: ['u1', 'a1'],
            expectedFingerprint,
            expectedHistorySummary: '',
            trigger: 'manual',
          },
          model: 'gpt-5-mini',
          provider: 'openai',
        },
        id: 'cgo_summarizer_timeout',
        kind: 'memory_compaction',
        lane: 'lane-1',
        laneGeneration: 1,
        revision: 0,
        sessionId: 'session-1',
        status: 'pending',
        topicId: 'topic-1',
        userId: 'user-1',
      };
      aiChatMocks.getMessagesAndTopics.mockResolvedValue({
        messages: candidateMessages,
        topics: [],
      });
      // The summarizer hangs until the deadline aborts it.
      runtimeMocks.chat.mockImplementation(
        (_payload, options: { signal?: AbortSignal } | undefined) =>
          new Promise((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () =>
              reject(new Error('The operation was aborted')),
            );
          }),
      );

      await runOperation(row);

      expect(modelMocks.markForRetry).not.toHaveBeenCalled();
      expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
        row.id,
        'failed',
        expect.objectContaining({
          body: expect.objectContaining({ name: 'CompactionSummarizerTimeoutError' }),
          message: expect.stringContaining('timed out'),
          type: 'GenerationError',
        }),
        expect.objectContaining({ attempt: 1, laneGeneration: 1 }),
      );
    } finally {
      delete process.env.CONTEXT_COMPACTION_SUMMARIZER_TIMEOUT_MS;
    }
  });
});

describe('executeConversationGeneration translation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    modelMocks.insertEvent.mockResolvedValue({ id: 1 });
    modelMocks.isSupersededByLaneGeneration.mockResolvedValue(false);
    modelMocks.touchHeartbeat.mockResolvedValue({ status: 'processing' });
    modelMocks.finalizeActive.mockImplementation(async (id, status) => ({
      id,
      revision: 5,
      status,
    }));
    runtimeMocks.chat.mockResolvedValue(new Response());
  });

  it('does not cap durable translations at the compaction summary budget', async () => {
    const translated = 'translated-output '.repeat(40);
    const row = {
      attempt: 0,
      config: {
        model: 'customer-translator',
        provider: 'ollama',
        translation: { from: 'en', messageId: 'msg-1', to: 'zh-CN' },
      },
      id: 'cgo_translation_uncapped',
      kind: 'translation',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    messageMocks.findById.mockResolvedValue({ content: 'source text', id: 'msg-1' });
    messageMocks.updateTranslate.mockResolvedValue(undefined);
    vi.mocked(consumeProtocolResponse).mockResolvedValue({ content: translated });

    await runOperation(row);

    expect(runtimeMocks.chat).toHaveBeenCalledTimes(1);
    expect(runtimeMocks.chat.mock.calls[0][0]).not.toHaveProperty('max_tokens');
    expect(messageMocks.updateTranslate).toHaveBeenCalledWith('msg-1', {
      content: translated.trim(),
      from: 'en',
      to: 'zh-CN',
    });
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      row.id,
      'succeeded',
      undefined,
      expect.objectContaining({ attempt: 1, laneGeneration: 1 }),
    );
  });
});

describe('titleTranscriptRetryDelayMs', () => {
  it('backs off in seconds, not Graphile milliseconds', () => {
    expect(titleTranscriptRetryDelayMs(1)).toBe(1000);
    expect(titleTranscriptRetryDelayMs(2)).toBe(2000);
    expect(titleTranscriptRetryDelayMs(3)).toBe(4000);
    expect(titleTranscriptRetryDelayMs(8)).toBe(8000);
  });
});
