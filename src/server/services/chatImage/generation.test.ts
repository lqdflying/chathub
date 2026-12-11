// @vitest-environment node
import { AsyncTaskErrorType, AsyncTaskStatus } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ASYNC_TASK_TIMEOUT } from '@/database/models/asyncTask';
import { initModelRuntimeWithUserPayload } from '@/server/modules/ModelRuntime';

import { executeChatImageGeneration } from './generation';

vi.mock('@/server/modules/ModelRuntime');

const createImage = vi.fn();
const transformImageForGeneration = vi.fn();
const uploadImageForGeneration = vi.fn();
const createFile = vi.fn();

const setup = () => {
  const asyncTaskModel = {
    claimPendingTaskWithToken: vi.fn().mockResolvedValue({ createdAt: new Date() }),
    findById: vi.fn().mockResolvedValue({ metadata: {} }),
    reclaimStaleChatImageTask: vi.fn().mockResolvedValue(undefined),
    transitionChatImageTaskStage: vi.fn().mockResolvedValue(true),
    updateChatImageTaskTerminal: vi.fn().mockResolvedValue(true),
  };
  const getAuthHeaders = vi.fn();
  vi.mocked(initModelRuntimeWithUserPayload).mockResolvedValue({
    createImage,
    getAuthHeaders,
  } as never);

  return {
    asyncTaskModel,
    input: {
      asyncTaskModel,
      fileModel: { create: createFile },
      generationService: { transformImageForGeneration, uploadImageForGeneration },
      model: 'image-model',
      params: { prompt: 'a rain-washed street' },
      provider: 'custom-provider',
      runtimePayload: { apiKey: 'test-key' },
      taskId: 'task-1',
    } as unknown as Parameters<typeof executeChatImageGeneration>[0],
  };
};

const image = {
  extension: 'png',
  hash: 'hash-1',
  height: 1024,
  mime: 'image/png',
  size: 123,
  width: 1024,
};

describe('executeChatImageGeneration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createImage.mockResolvedValue({
      height: 1024,
      imageUrl: 'data:image/png;base64,AAAA',
      width: 1024,
    });
    transformImageForGeneration.mockResolvedValue({
      image,
      thumbnailImage: { height: 512, mime: 'image/png', size: 12, width: 512 },
    });
    uploadImageForGeneration.mockResolvedValue({
      imageUrl: 'files/generations/img.png',
      thumbnailImageUrl: 'files/generations/thumb.png',
    });
    createFile.mockResolvedValue({ id: 'file-1' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('claims, runs each fenced stage, persists the correlated file, and terminalizes', async () => {
    const { asyncTaskModel, input } = setup();

    const result = await executeChatImageGeneration({
      ...input,
      correlation: { attempt: 2, index: 1, messageId: 'message-1' },
    });

    expect(result).toEqual({ success: true });
    expect(asyncTaskModel.claimPendingTaskWithToken).toHaveBeenCalledWith(
      'task-1',
      expect.any(String),
    );
    expect(initModelRuntimeWithUserPayload).toHaveBeenCalledWith('custom-provider', {
      apiKey: 'test-key',
    });
    expect(
      asyncTaskModel.transitionChatImageTaskStage.mock.calls.map((call) => call.slice(2)),
    ).toEqual([
      ['claimed', 'provider_started'],
      ['provider_started', 'transforming'],
      ['transforming', 'uploading'],
      ['uploading', 'persisting'],
    ]);
    expect(createFile).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: {
          chatImageAttempt: 2,
          chatImageIndex: 1,
          chatImageMessageId: 'message-1',
          chatImageTaskId: 'task-1',
          height: 1024,
          path: 'files/generations/img.png',
          width: 1024,
        },
        url: 'files/generations/img.png',
      }),
      true,
    );
    expect(asyncTaskModel.updateChatImageTaskTerminal).toHaveBeenCalledWith(
      'task-1',
      expect.any(String),
      { status: AsyncTaskStatus.Success },
    );
  });

  it('normalizes an already-dispatched legacy Retry before initializing the runtime', async () => {
    const { input } = setup();
    const params = { prompt: 'historical prompt', size: '2048x2048' };

    const result = await executeChatImageGeneration({
      ...input,
      model: 'gpt-image-2',
      params,
      provider: 'openaicompatible',
    });

    expect(result).toEqual({ success: true });
    expect(initModelRuntimeWithUserPayload).toHaveBeenCalledWith(
      'openaiimage',
      input.runtimePayload,
    );
    expect(createImage).toHaveBeenCalledWith({ model: 'gpt-image-2', params });
  });

  it('reclaims stale claimed work with the same token and calls the provider once', async () => {
    const { asyncTaskModel, input } = setup();
    asyncTaskModel.claimPendingTaskWithToken.mockResolvedValue(undefined);
    asyncTaskModel.reclaimStaleChatImageTask.mockResolvedValue({ createdAt: new Date() });

    const result = await executeChatImageGeneration(input);

    const claimToken = asyncTaskModel.claimPendingTaskWithToken.mock.calls[0][1];
    expect(result).toEqual({ success: true });
    expect(asyncTaskModel.reclaimStaleChatImageTask).toHaveBeenCalledWith(
      'task-1',
      claimToken,
      expect.any(Date),
    );
    expect(asyncTaskModel.transitionChatImageTaskStage).toHaveBeenCalledWith(
      'task-1',
      claimToken,
      'claimed',
      'provider_started',
    );
    expect(createImage).toHaveBeenCalledOnce();
    expect(createFile).toHaveBeenCalledOnce();
    expect(asyncTaskModel.updateChatImageTaskTerminal).toHaveBeenCalledWith('task-1', claimToken, {
      status: AsyncTaskStatus.Success,
    });
  });

  it('does not initialize a provider when the claim fails', async () => {
    const { asyncTaskModel, input } = setup();
    asyncTaskModel.claimPendingTaskWithToken.mockResolvedValue(undefined);

    await expect(executeChatImageGeneration(input)).resolves.toBeUndefined();
    expect(initModelRuntimeWithUserPayload).not.toHaveBeenCalled();
    expect(createFile).not.toHaveBeenCalled();
  });

  it('forwards ComfyUI auth headers to the protected result download', async () => {
    const { input } = setup();
    const authHeaders = { Authorization: 'Bearer comfy-token' };
    vi.mocked(initModelRuntimeWithUserPayload).mockResolvedValue({
      createImage,
      getAuthHeaders: () => authHeaders,
    } as never);

    await executeChatImageGeneration({ ...input, provider: 'comfyui' });

    expect(transformImageForGeneration).toHaveBeenCalledWith(
      'data:image/png;base64,AAAA',
      authHeaders,
    );
  });

  it('stops before provider start when the signal is already aborted', async () => {
    const { asyncTaskModel, input } = setup();
    const controller = new AbortController();
    controller.abort();

    const result = await executeChatImageGeneration({ ...input, signal: controller.signal });

    expect(result).toMatchObject({
      cancelled: true,
      errorType: 'ChatImageTaskCancelled',
      success: false,
    });
    expect(initModelRuntimeWithUserPayload).not.toHaveBeenCalled();
    expect(createFile).not.toHaveBeenCalled();
    expect(asyncTaskModel.updateChatImageTaskTerminal).toHaveBeenCalledWith(
      'task-1',
      expect.any(String),
      expect.objectContaining({
        error: expect.objectContaining({ name: 'ChatImageTaskCancelled' }),
        status: AsyncTaskStatus.Error,
      }),
    );
  });

  it('honors a durable cancellation request before provider start', async () => {
    const { asyncTaskModel, input } = setup();
    asyncTaskModel.findById.mockResolvedValue({
      metadata: { chatImage: { cancelRequestedAt: new Date().toISOString() } },
    } as never);

    const result = await executeChatImageGeneration(input);

    expect(result.success).toBe(false);
    expect(initModelRuntimeWithUserPayload).not.toHaveBeenCalled();
    expect(createFile).not.toHaveBeenCalled();
  });

  it('does not start the provider after a fenced stage transition loses ownership', async () => {
    const { asyncTaskModel, input } = setup();
    asyncTaskModel.transitionChatImageTaskStage.mockResolvedValue(false);

    const result = await executeChatImageGeneration(input);

    expect(result.success).toBe(false);
    expect(createImage).not.toHaveBeenCalled();
    expect(createFile).not.toHaveBeenCalled();
  });

  it('persists a returned artifact but terminalizes as cancelled after Stop', async () => {
    const { asyncTaskModel, input } = setup();
    const controller = new AbortController();
    createImage.mockImplementation(async () => {
      controller.abort();
      return { height: 1024, imageUrl: 'data:image/png;base64,AAAA', width: 1024 };
    });

    const result = await executeChatImageGeneration({ ...input, signal: controller.signal });

    expect(result).toMatchObject({
      cancelled: true,
      errorType: 'ChatImageTaskCancelled',
      success: false,
    });
    expect(createFile).toHaveBeenCalledOnce();
    expect(asyncTaskModel.updateChatImageTaskTerminal).toHaveBeenCalledWith(
      'task-1',
      expect.any(String),
      expect.objectContaining({
        error: expect.objectContaining({ name: 'ChatImageTaskCancelled' }),
        status: AsyncTaskStatus.Error,
      }),
    );
  });

  it('categorizes provider failures and does not persist a file', async () => {
    const { asyncTaskModel, input } = setup();
    createImage.mockRejectedValue(new Error('upstream 503'));

    const result = await executeChatImageGeneration(input);

    expect(result).toEqual({
      errorType: AsyncTaskErrorType.ServerError,
      message: expect.stringContaining('upstream 503'),
      success: false,
    });
    expect(createFile).not.toHaveBeenCalled();
    expect(asyncTaskModel.updateChatImageTaskTerminal).toHaveBeenCalledWith(
      'task-1',
      expect.any(String),
      expect.objectContaining({
        error: expect.objectContaining({ name: AsyncTaskErrorType.ServerError }),
        status: AsyncTaskStatus.Error,
      }),
    );
  });

  it('uses the original creation time as the absolute timeout', async () => {
    vi.useFakeTimers();
    const { asyncTaskModel, input } = setup();
    asyncTaskModel.claimPendingTaskWithToken.mockResolvedValue({
      createdAt: new Date(Date.now() - ASYNC_TASK_TIMEOUT - 1),
    } as never);

    const result = await executeChatImageGeneration(input);

    expect(result.success).toBe(false);
    expect(initModelRuntimeWithUserPayload).not.toHaveBeenCalled();
    expect(asyncTaskModel.updateChatImageTaskTerminal).toHaveBeenCalledWith(
      'task-1',
      expect.any(String),
      expect.objectContaining({
        error: expect.objectContaining({ name: AsyncTaskErrorType.Timeout }),
        status: AsyncTaskStatus.Error,
      }),
    );
  });

  it('races a hung provider against the remaining absolute deadline', async () => {
    vi.useFakeTimers();
    const { asyncTaskModel, input } = setup();
    createImage.mockReturnValue(new Promise(() => {}));

    const pending = executeChatImageGeneration(input);
    await vi.advanceTimersByTimeAsync(ASYNC_TASK_TIMEOUT + 1);
    const result = await pending;

    expect(result.success).toBe(false);
    expect(createFile).not.toHaveBeenCalled();
    expect(asyncTaskModel.updateChatImageTaskTerminal).toHaveBeenCalledWith(
      'task-1',
      expect.any(String),
      expect.objectContaining({
        error: expect.objectContaining({ name: AsyncTaskErrorType.Timeout }),
        status: AsyncTaskStatus.Error,
      }),
    );
  });
});
