// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AsyncTaskModel } from '@/database/models/asyncTask';
import { GenerationModel } from '@/database/models/generation';
import { UserModel } from '@/database/models/user';
import { logImageDebugSafe } from '@/libs/logger/imageDebug';
import { initModelRuntimeWithUserPayload } from '@/server/modules/ModelRuntime';
import { executeChatImageGeneration } from '@/server/services/chatImage/generation';
import { GenerationService } from '@/server/services/generation';

import { imageRouter } from './image';

const { mockClaimPendingTask, mockServerDB } = vi.hoisted(() => ({
  mockClaimPendingTask: vi.fn(),
  mockServerDB: {},
}));

vi.mock('@/config/db', () => ({
  serverDBEnv: {
    KEY_VAULTS_SECRET: 'test-internal-secret',
  },
}));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn().mockResolvedValue(mockServerDB),
}));

vi.mock('@/database/models/asyncTask');
vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn(),
}));
vi.mock('@/database/models/generation', () => ({
  GenerationModel: vi.fn(),
}));
vi.mock('@/database/models/user');
vi.mock('@/libs/logger/imageDebug', () => ({
  describeImageDebugError: vi.fn(),
  fingerprintImageDebugValue: vi.fn(() => ({ hash: 'test-hash' })),
  logImageDebugSafe: vi.fn(),
  logImageDebugVerbose: vi.fn(),
}));
vi.mock('@/server/modules/ModelRuntime');
vi.mock('@/server/services/chatImage/generation', () => ({
  categorizeChatImageError: vi.fn(),
  executeChatImageGeneration: vi.fn(),
}));
vi.mock('@/server/services/generation', () => ({
  GenerationService: vi.fn(),
}));

describe('imageRouter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(UserModel.findById).mockResolvedValue({ id: 'test-user' } as never);
    vi.mocked(AsyncTaskModel).mockImplementation(
      () =>
        ({
          claimPendingTask: mockClaimPendingTask,
        }) as never,
    );
  });

  it('normalizes an already-dispatched legacy workspace task before runtime initialization', async () => {
    mockClaimPendingTask.mockResolvedValue(true);
    const update = vi.fn().mockResolvedValue(undefined);
    const createImage = vi.fn().mockResolvedValue({
      height: 1024,
      imageUrl: 'data:image/png;base64,AAAA',
      width: 1024,
    });
    const createAssetAndFile = vi.fn().mockResolvedValue(undefined);
    vi.mocked(AsyncTaskModel).mockImplementation(
      () => ({ claimPendingTask: mockClaimPendingTask, update }) as never,
    );
    vi.mocked(GenerationModel).mockImplementation(() => ({ createAssetAndFile }) as never);
    vi.mocked(GenerationService).mockImplementation(
      () =>
        ({
          transformImageForGeneration: vi.fn().mockResolvedValue({
            image: {
              extension: 'png',
              hash: 'hash',
              height: 1024,
              mime: 'image/png',
              size: 12,
              width: 1024,
            },
            thumbnailImage: {},
          }),
          uploadImageForGeneration: vi.fn().mockResolvedValue({
            imageUrl: 'generations/image.png',
            thumbnailImageUrl: 'generations/thumb.png',
          }),
        }) as never,
    );
    vi.mocked(initModelRuntimeWithUserPayload).mockResolvedValue({ createImage } as never);
    const caller = imageRouter.createCaller({
      jwtPayload: { apiKey: 'test-key' },
      secret: 'test-internal-secret',
      userId: 'test-user',
    });

    const result = await caller.createImage({
      generationId: 'generation-1',
      model: 'gpt-image-2',
      params: { prompt: 'p', size: '2048x2048' },
      provider: 'openaicompatible',
      taskId: 'task-legacy',
    });

    expect(result).toEqual({ success: true });
    expect(initModelRuntimeWithUserPayload).toHaveBeenCalledWith('openaiimage', {
      apiKey: 'test-key',
    });
    expect(createImage).toHaveBeenCalledWith({
      model: 'gpt-image-2',
      params: { prompt: 'p', size: '2048x2048' },
    });
    expect(createAssetAndFile).toHaveBeenCalledOnce();
  });

  it('does not initialize a provider when the workspace pending task claim fails', async () => {
    mockClaimPendingTask.mockResolvedValue(false);

    const caller = imageRouter.createCaller({
      jwtPayload: { apiKey: 'test-key' },
      secret: 'test-internal-secret',
      userId: 'test-user',
    });

    const result = await caller.createImage({
      generationId: 'generation-1',
      model: 'image-model',
      params: { prompt: 'private prompt' },
      provider: 'custom-provider',
      taskId: 'task-1',
    });

    expect(result).toBeUndefined();
    expect(mockClaimPendingTask).toHaveBeenCalledOnce();
    expect(mockClaimPendingTask).toHaveBeenCalledWith('task-1');
    expect(initModelRuntimeWithUserPayload).not.toHaveBeenCalled();
    expect(logImageDebugSafe).not.toHaveBeenCalledWith('async_task_started', expect.any(Object));
  });

  describe('createChatImage', () => {
    it('normalizes already-dispatched legacy chat work before execution', async () => {
      vi.mocked(executeChatImageGeneration).mockResolvedValue({ success: true });
      const caller = imageRouter.createCaller({
        jwtPayload: { apiKey: 'test-key' },
        secret: 'test-internal-secret',
        userId: 'test-user',
      });

      await caller.createChatImage({
        model: 'gpt-image-2',
        params: { prompt: 'p', size: '2048x2048' },
        provider: 'openaicompatible',
        taskId: 'task-legacy',
      });

      expect(executeChatImageGeneration).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'gpt-image-2',
          params: { prompt: 'p', size: '2048x2048' },
          provider: 'openaiimage',
        }),
      );
    });

    it('delegates chat execution with the authenticated runtime payload', async () => {
      vi.mocked(executeChatImageGeneration).mockResolvedValue({ success: true });

      const caller = imageRouter.createCaller({
        jwtPayload: { apiKey: 'test-key' },
        secret: 'test-internal-secret',
        userId: 'test-user',
      });

      const result = await caller.createChatImage({
        correlation: { attempt: 3, index: 1, messageId: 'message-1' },
        model: 'gpt-image-2',
        params: { prompt: 'a rain-washed street' },
        provider: 'custom-provider',
        taskId: 'task-2',
      });

      expect(result).toEqual({ success: true });
      expect(executeChatImageGeneration).toHaveBeenCalledWith({
        asyncTaskModel: expect.any(Object),
        correlation: { attempt: 3, index: 1, messageId: 'message-1' },
        fileModel: expect.any(Object),
        generationService: expect.any(Object),
        model: 'gpt-image-2',
        params: { prompt: 'a rain-washed street' },
        provider: 'custom-provider',
        runtimePayload: { apiKey: 'test-key' },
        signal: expect.any(AbortSignal),
        taskId: 'task-2',
      });
    });

    it('preserves the empty result when the task was already claimed', async () => {
      vi.mocked(executeChatImageGeneration).mockResolvedValue(undefined);

      const caller = imageRouter.createCaller({
        jwtPayload: { apiKey: 'test-key' },
        secret: 'test-internal-secret',
        userId: 'test-user',
      });

      const result = await caller.createChatImage({
        model: 'gpt-image-2',
        params: { prompt: 'p' },
        provider: 'custom-provider',
        taskId: 'task-2',
      });

      expect(result).toBeUndefined();
    });
  });
});
