// @vitest-environment node
import { AsyncTaskErrorType, AsyncTaskStatus, AsyncTaskType } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ASYNC_TASK_TIMEOUT } from '@/database/models/asyncTask';
import { deriveChatImageTaskId } from '@/helpers/chatImageTaskId';

import {
  invokeDalleTool,
  prepareDalleToolInvocation,
  retryDalleTool,
  toDalleImageList,
} from './dalle';

const mocks = vi.hoisted(() => ({
  createFile: vi.fn(),
  createMessage: vi.fn(),
  createTask: vi.fn(),
  execute: vi.fn(),
  findFile: vi.fn(),
  findMessage: vi.fn(),
  findTask: vi.fn(),
  findToolMessage: vi.fn(),
  resolveConfig: vi.fn(),
  resolvePayload: vi.fn(),
  updateMessage: vi.fn(),
  replaceImageList: vi.fn(),
}));

vi.mock('@/database/models/message', () => ({
  MessageModel: class {
    create = mocks.createMessage;
    findById = mocks.findMessage;
    findToolMessageByCall = mocks.findToolMessage;
    replaceImageList = mocks.replaceImageList;
    update = mocks.updateMessage;
  },
}));
vi.mock('@/database/models/asyncTask', () => ({
  ASYNC_TASK_TIMEOUT: 298_000,
  AsyncTaskModel: class {
    create = mocks.createTask;
    findById = mocks.findTask;
  },
}));
vi.mock('@/database/models/file', () => ({
  FileModel: class {
    findByChatImageTaskId = mocks.findFile;
  },
}));
vi.mock('@/server/services/chatImage/config', () => ({
  resolveChatImageGenerationConfig: mocks.resolveConfig,
}));
vi.mock('@/server/services/chatImage/generation', () => ({
  executeChatImageGeneration: mocks.execute,
}));
vi.mock('./credentials', () => ({
  resolveConversationRuntimePayload: mocks.resolvePayload,
}));
vi.mock('@/server/services/generation', () => ({ GenerationService: class {} }));

const assistantMessage = {
  groupId: undefined,
  id: 'assistant-1',
  role: 'assistant',
  sessionId: 'session-1',
  threadId: undefined,
  topicId: 'topic-1',
} as any;
const config = {
  imageGeneration: { model: 'image-model', parameters: { seed: 7 }, provider: 'openai' },
  model: 'chat-model',
  provider: 'openai',
} as any;
const payload = (count = 4) =>
  ({
    apiName: 'text2image',
    arguments: JSON.stringify({ prompts: Array.from({ length: count }, (_, i) => `prompt-${i}`) }),
    id: 'tool-call-1',
    identifier: 'lobe-image-designer',
    type: 'default',
  }) as any;

const setup = () => {
  const files = new Map<string, { id: string }>();
  const db: any = {};
  db.transaction = vi.fn(async (callback: (transaction: any) => unknown) => callback(db));
  mocks.findFile.mockImplementation(async (taskId: string) => files.get(taskId));
  mocks.createMessage.mockResolvedValue({ id: 'tool-message-1' });
  mocks.findToolMessage.mockResolvedValue(undefined);
  mocks.createTask.mockResolvedValue('task');
  mocks.findTask.mockResolvedValue({
    createdAt: new Date(),
    metadata: {},
    status: AsyncTaskStatus.Pending,
  });
  mocks.resolveConfig.mockResolvedValue({
    model: 'image-model',
    params: { seed: 7 },
    provider: 'openai',
  });
  mocks.resolvePayload.mockResolvedValue({ apiKey: 'server-only' });
  mocks.updateMessage.mockResolvedValue(undefined);
  mocks.replaceImageList.mockResolvedValue(undefined);
  mocks.execute.mockImplementation(async ({ taskId }: { taskId: string }) => {
    files.set(taskId, { id: `file-${taskId}` });
    return { success: true };
  });
  return { db, files };
};

const invoke = (db: any, overrides: Record<string, unknown> = {}) =>
  invokeDalleTool({
    assistantMessage,
    config,
    db,
    inputHash: 'hash',
    onPrepared: vi.fn(),
    operationId: 'operation-1',
    payload: payload(),
    userId: 'user-1',
    ...overrides,
  });

describe('durable Dalle orchestration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('atomically writes pending content, metadata, and deterministic tasks before provider work', async () => {
    const { db } = setup();
    const result = await prepareDalleToolInvocation({
      assistantMessage,
      config,
      db,
      operationId: 'operation-1',
      payload: payload(2),
      userId: 'user-1',
    });

    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(result.messageId).toBe('tool-message-1');
    expect(result.metadata).toMatchObject({ operationId: 'operation-1', version: 1 });
    expect(result.metadata.items.map((item) => item.taskId)).toEqual([
      deriveChatImageTaskId('user:user-1', 'tool-message-1', 0, 0),
      deriveChatImageTaskId('user:user-1', 'tool-message-1', 1, 0),
    ]);
    expect(mocks.updateMessage).toHaveBeenCalledWith(
      'tool-message-1',
      expect.objectContaining({
        content: expect.stringContaining('"status":"pending"'),
        metadata: { chatImage: result.metadata, serverExecuted: true },
      }),
    );
    expect(mocks.createTask).toHaveBeenCalledTimes(2);
    expect(mocks.createTask).toHaveBeenCalledWith({
      id: result.metadata.items[0].taskId,
      metadata: {},
      status: AsyncTaskStatus.Pending,
      type: AsyncTaskType.ImageGeneration,
    });
    expect(mocks.resolvePayload).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('adopts completed files without resolving image configuration again', async () => {
    const { db } = setup();
    mocks.findToolMessage.mockResolvedValue({ id: 'tool-message-1' });
    mocks.findMessage.mockResolvedValue({
      content: '',
      id: 'tool-message-1',
      metadata: {
        chatImage: {
          items: [
            {
              attempt: 0,
              imageId: 'existing-file',
              prompt: 'a',
              status: 'success',
              taskId: 'done',
            },
          ],
          operationId: 'operation-1',
          version: 1,
        },
      },
      role: 'tool',
    });
    mocks.resolveConfig.mockRejectedValue(new Error('configuration should not be needed'));

    const result = await invoke(db);

    expect(result.success).toBe(true);
    expect(mocks.resolveConfig).not.toHaveBeenCalled();
    expect(mocks.resolvePayload).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('returns handled image-model errors without creating tasks or calling the provider', async () => {
    const { db } = setup();
    mocks.resolveConfig.mockRejectedValue(
      new Error('No image generation model is configured for this user.'),
    );

    const result = await invoke(db);

    expect(result).toMatchObject({
      inputHash: 'hash',
      metadata: {
        chatImage: {
          items: Array.from({ length: 4 }, (_, index) => ({
            attempt: 0,
            error: {
              errorType: AsyncTaskErrorType.ServerError,
              message: 'No image generation model is configured for this user.',
            },
            prompt: `prompt-${index}`,
            status: 'error',
            taskId: '',
          })),
          operationId: 'operation-1',
          version: 1,
        },
        serverExecuted: true,
        serverToolSuccess: false,
      },
      shouldContinue: true,
      success: false,
    });
    expect(JSON.parse(result.content)).toEqual(
      Array.from({ length: 4 }, (_, index) => ({
        error: {
          errorType: AsyncTaskErrorType.ServerError,
          message: 'No image generation model is configured for this user.',
        },
        prompt: `prompt-${index}`,
        status: 'error',
        taskAttempt: 0,
        taskId: '',
      })),
    );
    expect(mocks.createMessage).not.toHaveBeenCalled();
    expect(mocks.createTask).not.toHaveBeenCalled();
    expect(mocks.resolvePayload).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('preserves a prepare-time TRPCError message on every compact error item', async () => {
    const { db } = setup();
    const message = 'OpenAI Image is not configured. Set OPENAIIMAGE_API_KEY to use it.';
    mocks.resolveConfig.mockRejectedValue(new TRPCError({ code: 'PRECONDITION_FAILED', message }));

    const result = await invoke(db, { payload: payload(2) });

    expect(result.metadata?.chatImage).toMatchObject({
      items: Array.from({ length: 2 }, (_, index) => ({
        attempt: 0,
        error: { errorType: AsyncTaskErrorType.ServerError, message },
        prompt: `prompt-${index}`,
        status: 'error',
        taskId: '',
      })),
    });
    expect(JSON.parse(result.content)).toMatchObject(
      Array.from({ length: 2 }, (_, index) => ({
        error: { errorType: AsyncTaskErrorType.ServerError, message },
        prompt: `prompt-${index}`,
        status: 'error',
        taskAttempt: 0,
        taskId: '',
      })),
    );
    expect(mocks.createTask).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('rolls back preparation when a task insert fails and never calls the provider', async () => {
    const { db } = setup();
    mocks.createTask.mockRejectedValueOnce(new Error('insert failed'));
    await expect(
      prepareDalleToolInvocation({
        assistantMessage,
        config,
        db,
        operationId: 'operation-1',
        payload: payload(1),
        userId: 'user-1',
      }),
    ).rejects.toThrow('insert failed');
    expect(mocks.resolvePayload).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('waits for an already-processing task and adopts its file without re-billing', async () => {
    vi.useFakeTimers();
    const { db } = setup();
    let file: { id: string } | undefined;
    mocks.execute.mockResolvedValue(undefined);
    mocks.findTask.mockResolvedValue({
      createdAt: new Date(),
      metadata: {},
      status: AsyncTaskStatus.Processing,
    });
    mocks.findFile.mockImplementation(async () => file);

    const pending = invoke(db);
    await vi.advanceTimersByTimeAsync(0);
    file = { id: 'late-file' };
    await vi.advanceTimersByTimeAsync(2_500);
    const result = await pending;

    expect(mocks.execute).toHaveBeenCalledTimes(3);
    expect(result.success).toBe(true);
    expect(
      (result.metadata!.chatImage as any).items.every((item: any) => item.imageId === 'late-file'),
    ).toBe(true);
  });

  it('bounds polling by the task creation deadline', async () => {
    vi.useFakeTimers();
    const { db } = setup();
    mocks.execute.mockResolvedValue(undefined);
    mocks.findTask.mockResolvedValue({
      createdAt: new Date(Date.now() - ASYNC_TASK_TIMEOUT + 2_500),
      metadata: {},
      status: AsyncTaskStatus.Processing,
    });

    const pending = invoke(db, { payload: payload(1) });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2_500);
    const result = await pending;

    expect(result.success).toBe(false);
    expect((result.metadata!.chatImage as any).items[0]).toMatchObject({
      error: { errorType: AsyncTaskErrorType.Timeout, provider: 'openai' },
      status: 'error',
    });
  });

  it('preserves the terminal task error type without persisting its raw detail', async () => {
    const { db } = setup();
    mocks.execute.mockResolvedValue(undefined);
    mocks.findTask.mockResolvedValue({
      createdAt: new Date(),
      error: { body: { detail: 'provider rejected prompt' }, name: AsyncTaskErrorType.ServerError },
      metadata: {},
      status: AsyncTaskStatus.Error,
    });

    const result = await invoke(db, { payload: payload(1) });

    expect((result.metadata!.chatImage as any).items[0].error).toEqual({
      errorType: AsyncTaskErrorType.ServerError,
      provider: 'openai',
    });
    expect(JSON.stringify((result.metadata!.chatImage as any).items[0].error)).not.toContain(
      'provider rejected prompt',
    );
  });

  it('emits preparation before credential resolution and runs items with concurrency three', async () => {
    const { db, files } = setup();
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    mocks.execute.mockImplementation(async ({ taskId }: { taskId: string }) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      files.set(taskId, { id: `file-${taskId}` });
      order.push(taskId);
      return { success: true };
    });
    const onPrepared = vi.fn(async () => {
      order.push('prepared');
    });
    mocks.resolvePayload.mockImplementation(async () => {
      order.push('credentials');
      return { apiKey: 'server-only' };
    });

    const result = await invoke(db, { onPrepared });

    expect(order[0]).toBe('prepared');
    expect(order[1]).toBe('credentials');
    expect(maxActive).toBe(3);
    expect(result.success).toBe(true);
    expect(result.metadata?.chatImage).toMatchObject({
      items: Array.from({ length: 4 }, () => ({ status: 'success' })),
    });
    expect(mocks.replaceImageList).toHaveBeenCalledTimes(4);
    expect(toDalleImageList(result.metadata!.chatImage as any)).toHaveLength(4);
  });

  it('keeps successful siblings and returns a handled partial failure', async () => {
    const { db } = setup();
    const files = new Map<string, { id: string }>();
    mocks.execute.mockImplementation(async ({ correlation, taskId }) => {
      if (correlation.index === 1) {
        return {
          errorType: AsyncTaskErrorType.ServerError,
          message: 'provider rejected prompt',
          success: false,
        };
      }
      files.set(taskId, { id: `file-${taskId}` });
      return { success: true };
    });
    mocks.findFile.mockImplementation(async (taskId: string) => files.get(taskId));

    const result = await invoke(db);

    expect(result.success).toBe(false);
    expect(result.shouldContinue).toBe(true);
    expect((result.metadata!.chatImage as any).items.map((item: any) => item.status)).toEqual([
      'success',
      'error',
      'success',
      'success',
    ]);
    expect(toDalleImageList(result.metadata!.chatImage as any)).toHaveLength(3);
    const failedItem = (result.metadata!.chatImage as any).items[1];
    expect(failedItem.error).toEqual({
      errorType: AsyncTaskErrorType.ServerError,
      provider: 'openai',
    });
    expect(JSON.stringify(failedItem.error)).not.toContain(failedItem.taskId);
    expect(JSON.parse(result.content)[1].error).toEqual(failedItem.error);
  });

  it('stops model continuation on cancellation and preserves any produced artifact', async () => {
    const { db, files } = setup();
    const controller = new AbortController();
    controller.abort();
    mocks.execute.mockImplementation(async ({ taskId }) => {
      files.set(taskId, { id: 'cancelled-file' });
      return { message: 'generation was cancelled', success: false };
    });

    const result = await invoke(db, { signal: controller.signal });

    expect(result.shouldContinue).toBe(false);
    expect(result.success).toBe(false);
    expect(
      (result.metadata!.chatImage as any).items.every(
        (item: any) => item.status === 'cancelled' && item.error === undefined,
      ),
    ).toBe(true);
    expect(mocks.replaceImageList).toHaveBeenCalledWith(
      'tool-message-1',
      expect.arrayContaining([expect.objectContaining({ id: 'cancelled-file' })]),
    );
  });

  it('returns handled retry metadata when preparation cannot resolve the image model', async () => {
    const { db } = setup();
    mocks.findMessage.mockResolvedValue({
      content: '',
      id: 'tool-message-1',
      metadata: {
        chatImage: {
          generation: { model: 'image-model', parameters: {}, provider: 'openai' },
          items: [
            { attempt: 0, imageId: 'keep', prompt: 'a', status: 'success', taskId: 'done' },
            { attempt: 0, prompt: 'b', status: 'error', taskId: 'failed' },
            { attempt: 2, prompt: 'c', status: 'cancelled', taskId: 'cancelled' },
          ],
          operationId: 'operation-1',
          version: 1,
        },
      },
      role: 'tool',
    });
    mocks.resolveConfig.mockRejectedValue(new Error('Image model is unavailable.'));

    const result = await retryDalleTool({
      assistantMessage,
      config: { ...config, imageRetry: { messageId: 'tool-message-1', toolCallId: 'tool-call-1' } },
      db,
      inputHash: 'hash',
      operationId: 'operation-2',
      payload: payload(),
      userId: 'user-1',
    });

    expect(result).toMatchObject({
      inputHash: 'hash',
      metadata: {
        chatImage: {
          generation: { model: 'image-model', parameters: {}, provider: 'openai' },
          items: [
            { attempt: 0, imageId: 'keep', prompt: 'a', status: 'success', taskId: 'done' },
            {
              attempt: 0,
              error: { errorType: AsyncTaskErrorType.ServerError },
              prompt: 'b',
              status: 'error',
              taskId: 'failed',
            },
            {
              attempt: 2,
              error: { errorType: AsyncTaskErrorType.ServerError },
              prompt: 'c',
              status: 'error',
              taskId: 'cancelled',
            },
          ],
          operationId: 'operation-2',
          version: 1,
        },
        serverExecuted: true,
        serverToolSuccess: false,
      },
      shouldContinue: false,
      success: false,
    });
    expect(result.messageId).toBeUndefined();
    expect(JSON.parse(result.content)).toMatchObject([
      { imageId: 'keep', prompt: 'a', status: 'success' },
      { error: { errorType: AsyncTaskErrorType.ServerError }, prompt: 'b', status: 'error' },
      { error: { errorType: AsyncTaskErrorType.ServerError }, prompt: 'c', status: 'error' },
    ]);
    expect(mocks.updateMessage).not.toHaveBeenCalled();
    expect(mocks.createTask).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('returns a handled generic retry error when the existing row has no image metadata', async () => {
    const { db } = setup();
    mocks.findMessage.mockResolvedValue({ id: 'tool-message-1', metadata: {}, role: 'tool' });

    const result = await retryDalleTool({
      assistantMessage,
      config: { ...config, imageRetry: { messageId: 'tool-message-1', toolCallId: 'tool-call-1' } },
      db,
      inputHash: 'hash',
      operationId: 'operation-2',
      payload: payload(),
      userId: 'user-1',
    });

    expect(result).toEqual({
      content: JSON.stringify({ error: 'Image retry could not be prepared.' }),
      inputHash: 'hash',
      shouldContinue: false,
      success: false,
    });
    expect(mocks.updateMessage).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('rethrows an aborted retry preparation failure', async () => {
    const { db } = setup();
    const controller = new AbortController();
    controller.abort();
    mocks.findMessage.mockResolvedValue(undefined);
    mocks.resolveConfig.mockRejectedValue(new Error('Image model is unavailable.'));

    await expect(
      retryDalleTool({
        assistantMessage,
        config: {
          ...config,
          imageRetry: { messageId: 'tool-message-1', toolCallId: 'tool-call-1' },
        },
        db,
        inputHash: 'hash',
        operationId: 'operation-2',
        payload: payload(),
        signal: controller.signal,
        userId: 'user-1',
      }),
    ).rejects.toThrow('Image model is unavailable.');
  });

  it('retries failed items only, advances their attempts, and preserves successful siblings', async () => {
    const { db } = setup();
    const existing = {
      content: '',
      id: 'tool-message-1',
      metadata: {
        chatImage: {
          items: [
            { attempt: 0, imageId: 'keep', prompt: 'a', status: 'success', taskId: 'done' },
            { attempt: 0, prompt: 'b', status: 'error', taskId: 'failed' },
          ],
          operationId: 'operation-1',
          version: 1,
        },
      },
      role: 'tool',
    };
    mocks.findMessage.mockResolvedValue(existing);

    const result = await retryDalleTool({
      assistantMessage,
      config: { ...config, imageRetry: { messageId: 'tool-message-1', toolCallId: 'tool-call-1' } },
      db,
      inputHash: 'hash',
      operationId: 'operation-2',
      payload: payload(),
      userId: 'user-1',
    });

    expect(result.metadata!.chatImage).toMatchObject({ operationId: 'operation-2' });
    expect(mocks.updateMessage).toHaveBeenCalledWith(
      'tool-message-1',
      expect.objectContaining({
        metadata: expect.objectContaining({
          chatImage: expect.objectContaining({ operationId: 'operation-2' }),
        }),
      }),
    );
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        correlation: { attempt: 1, index: 1, messageId: 'tool-message-1' },
        params: { prompt: 'b', seed: 7 },
      }),
    );
    expect((result.metadata!.chatImage as any).items[0]).toMatchObject({
      attempt: 0,
      imageId: 'keep',
      status: 'success',
    });
    expect((result.metadata!.chatImage as any).items[1]).toMatchObject({
      attempt: 1,
      status: 'success',
    });
  });
});
