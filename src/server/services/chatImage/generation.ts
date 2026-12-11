import { AgentRuntimeErrorType } from '@lobechat/model-runtime';
import type { ClientSecretPayload } from '@lobechat/types';
import { AsyncTaskError, AsyncTaskErrorType, AsyncTaskStatus, FileSource } from '@lobechat/types';
import type { RuntimeImageGenParams } from 'model-bank';
import { normalizeOpenAIImageSelection } from 'model-bank';
import { randomUUID } from 'node:crypto';

import type { AsyncTaskModel } from '@/database/models/asyncTask';
import { ASYNC_TASK_TIMEOUT } from '@/database/models/asyncTask';
import type { FileModel } from '@/database/models/file';
import { initModelRuntimeWithUserPayload } from '@/server/modules/ModelRuntime';
import type { GenerationService } from '@/server/services/generation';

const FILENAME_MAX_LENGTH = 50;
const CHAT_IMAGE_TASK_STALE_MS = 90_000;

class ChatImageCancelledError extends Error {
  name = 'ChatImageTaskCancelled';
}

class ChatImageTimeoutError extends Error {
  name = AsyncTaskErrorType.Timeout;
}

const withDeadline = async <T>(
  operation: () => Promise<T>,
  deadline: number,
  signal?: AbortSignal,
): Promise<T> => {
  if (signal?.aborted) throw new ChatImageCancelledError();
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new ChatImageTimeoutError();

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const abortPromise = signal
    ? new Promise<never>((_, reject) => {
        onAbort = () => reject(new ChatImageCancelledError());
        signal.addEventListener('abort', onAbort, { once: true });
      })
    : undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new ChatImageTimeoutError()), remaining);
  });

  try {
    const promises: Promise<T>[] = [operation()];
    if (abortPromise) promises.push(abortPromise);
    promises.push(timeoutPromise);
    return await Promise.race(promises);
  } finally {
    clearTimeout(timeoutId);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
};

/**
 * Categorizes errors into appropriate AsyncTaskErrorType.
 * Client handles localization based on errorType.
 */
export const categorizeChatImageError = (
  error: any,
  isAborted: boolean,
): { errorMessage: string; errorType: AsyncTaskErrorType } => {
  if (error.errorType === AgentRuntimeErrorType.ComfyUIServiceUnavailable) {
    return {
      errorMessage:
        error.error?.message || error.message || AgentRuntimeErrorType.ComfyUIServiceUnavailable,
      errorType: AsyncTaskErrorType.InvalidProviderAPIKey,
    };
  }

  if (error.errorType === AgentRuntimeErrorType.ComfyUIBizError) {
    return {
      errorMessage: error.error?.message || error.message || AgentRuntimeErrorType.ComfyUIBizError,
      errorType: AsyncTaskErrorType.ServerError,
    };
  }

  if (error.errorType === AgentRuntimeErrorType.ComfyUIWorkflowError) {
    return {
      errorMessage:
        error.error?.message || error.message || AgentRuntimeErrorType.ComfyUIWorkflowError,
      errorType: AsyncTaskErrorType.ServerError,
    };
  }

  if (error.errorType === AgentRuntimeErrorType.ComfyUIModelError) {
    return {
      errorMessage:
        error.error?.message || error.message || AgentRuntimeErrorType.ComfyUIModelError,
      errorType: AsyncTaskErrorType.ModelNotFound,
    };
  }

  if (error.errorType === AgentRuntimeErrorType.ConnectionCheckFailed) {
    return {
      errorMessage: error.message || AgentRuntimeErrorType.ConnectionCheckFailed,
      errorType: AsyncTaskErrorType.ServerError,
    };
  }

  if (error.errorType === AgentRuntimeErrorType.PermissionDenied) {
    return {
      errorMessage: error.error?.message || error.message || AgentRuntimeErrorType.PermissionDenied,
      errorType: AsyncTaskErrorType.InvalidProviderAPIKey,
    };
  }

  if (error.errorType === AgentRuntimeErrorType.ModelNotFound) {
    return {
      errorMessage: error.error?.message || error.message || AgentRuntimeErrorType.ModelNotFound,
      errorType: AsyncTaskErrorType.ModelNotFound,
    };
  }

  // FIXME: 401 handling belongs in agentRuntime.
  if (error.errorType === AgentRuntimeErrorType.InvalidProviderAPIKey || error?.status === 401) {
    return {
      errorMessage:
        error.error?.message || error.message || AgentRuntimeErrorType.InvalidProviderAPIKey,
      errorType: AsyncTaskErrorType.InvalidProviderAPIKey,
    };
  }

  if (error instanceof AsyncTaskError) {
    return {
      errorMessage: typeof error.body === 'string' ? error.body : error.body.detail,
      errorType: error.name as AsyncTaskErrorType,
    };
  }

  if (isAborted || error.message?.includes('aborted')) {
    return {
      errorMessage: AsyncTaskErrorType.Timeout,
      errorType: AsyncTaskErrorType.Timeout,
    };
  }

  if (error.message?.includes('timeout') || error.name === 'TimeoutError') {
    return {
      errorMessage: AsyncTaskErrorType.Timeout,
      errorType: AsyncTaskErrorType.Timeout,
    };
  }

  if (error.message?.includes('network') || error.name === 'NetworkError') {
    return {
      errorMessage: error.message || AsyncTaskErrorType.ServerError,
      errorType: AsyncTaskErrorType.ServerError,
    };
  }

  return {
    errorMessage: error.message || AsyncTaskErrorType.ServerError,
    errorType: AsyncTaskErrorType.ServerError,
  };
};

export interface ChatImageGenerationInput {
  asyncTaskModel: AsyncTaskModel;
  correlation?: { attempt?: number; index: number; messageId: string };
  fileModel: FileModel;
  generationService: GenerationService;
  model: string;
  params: RuntimeImageGenParams;
  provider: string;
  runtimePayload: ClientSecretPayload;
  signal?: AbortSignal;
  taskId: string;
}

export const executeChatImageGeneration = async ({
  asyncTaskModel,
  correlation,
  fileModel,
  generationService,
  model: inputModel,
  params,
  provider: inputProvider,
  runtimePayload,
  signal,
  taskId,
}: ChatImageGenerationInput): Promise<
  | {
      cancelled?: boolean;
      errorType?: AsyncTaskErrorType | 'ChatImageTaskCancelled';
      message?: string;
      success: boolean;
    }
  | undefined
> => {
  const { model, provider } = normalizeOpenAIImageSelection(inputProvider, inputModel);
  const claimToken = randomUUID();
  const task =
    (await asyncTaskModel.claimPendingTaskWithToken(taskId, claimToken)) ??
    (await asyncTaskModel.reclaimStaleChatImageTask(
      taskId,
      claimToken,
      new Date(Date.now() - CHAT_IMAGE_TASK_STALE_MS),
    ));
  if (!task) return;

  const deadline = new Date(task.createdAt).getTime() + ASYNC_TASK_TIMEOUT;

  const assertNotCancelled = async () => {
    if (signal?.aborted) throw new ChatImageCancelledError();
    const current = await asyncTaskModel.findById(taskId);
    if (current?.metadata?.chatImage?.cancelRequestedAt) throw new ChatImageCancelledError();
  };

  const transition = async (
    from: 'claimed' | 'provider_started' | 'transforming' | 'uploading',
    to: 'provider_started' | 'transforming' | 'uploading' | 'persisting',
  ) => {
    const transitioned = await asyncTaskModel.transitionChatImageTaskStage(
      taskId,
      claimToken,
      from,
      to,
    );
    if (!transitioned) throw new Error('Chat image task claim is no longer active.');
  };

  try {
    await assertNotCancelled();
    const agentRuntime = await withDeadline(
      async () => initModelRuntimeWithUserPayload(provider, runtimePayload),
      deadline,
      signal,
    );
    await assertNotCancelled();
    await transition('claimed', 'provider_started');

    const response = await withDeadline(
      () =>
        agentRuntime.createImage!({
          model,
          params: params as RuntimeImageGenParams,
        }),
      deadline,
      signal,
    );
    if (!response) {
      throw new Error(`Provider "${provider}" does not support image creation.`);
    }

    // Once the provider returns an artifact, finish persisting it even if Stop
    // arrived meanwhile. The task terminalizes as cancelled, not successful.
    await transition('provider_started', 'transforming');
    const { imageUrl, width, height } = response;
    const authHeaders = provider === 'comfyui' ? agentRuntime.getAuthHeaders() : undefined;
    const { image, thumbnailImage } = await withDeadline(
      () => generationService.transformImageForGeneration(imageUrl, authHeaders),
      deadline,
    );

    await transition('transforming', 'uploading');
    const uploaded = await withDeadline(
      () => generationService.uploadImageForGeneration(image, thumbnailImage),
      deadline,
    );

    await transition('uploading', 'persisting');
    await withDeadline(
      () =>
        fileModel
          .create(
            {
              fileHash: image.hash,
              fileType: image.mime,
              metadata: {
                chatImageTaskId: taskId,
                ...(correlation
                  ? {
                      chatImageAttempt: correlation.attempt ?? 0,
                      chatImageIndex: correlation.index,
                      chatImageMessageId: correlation.messageId,
                    }
                  : {}),
                height: height ?? image.height,
                path: uploaded.imageUrl,
                width: width ?? image.width,
              },
              name: `${params.prompt.slice(0, FILENAME_MAX_LENGTH)}.${image.extension}`,
              size: image.size,
              source: FileSource.ImageGeneration,
              url: uploaded.imageUrl,
            },
            true,
          )
          .then(() => undefined),
      deadline,
    );

    const current = await asyncTaskModel.findById(taskId);
    const cancelled = Boolean(signal?.aborted || current?.metadata?.chatImage?.cancelRequestedAt);
    const terminalUpdated = await asyncTaskModel.updateChatImageTaskTerminal(taskId, claimToken, {
      ...(cancelled
        ? {
            error: new AsyncTaskError(
              'ChatImageTaskCancelled',
              'Stopped after the provider returned an image',
            ),
          }
        : {}),
      status: cancelled ? AsyncTaskStatus.Error : AsyncTaskStatus.Success,
    });

    if (!terminalUpdated) {
      return {
        errorType: AsyncTaskErrorType.ServerError,
        message: `Chat image generation ${taskId} lost its task claim.`,
        success: false,
      };
    }

    return cancelled
      ? {
          cancelled: true,
          errorType: 'ChatImageTaskCancelled',
          message: `Chat image generation ${taskId} was cancelled.`,
          success: false,
        }
      : { success: true };
  } catch (error: any) {
    const current = await asyncTaskModel.findById(taskId).catch(() => undefined);
    const cancelled = Boolean(
      error instanceof ChatImageCancelledError ||
      signal?.aborted ||
      current?.metadata?.chatImage?.cancelRequestedAt,
    );
    const {
      errorType,
      errorMessage,
    }: {
      errorMessage: string;
      errorType: AsyncTaskErrorType | 'ChatImageTaskCancelled';
    } = cancelled
      ? { errorMessage: 'Chat image generation was cancelled', errorType: 'ChatImageTaskCancelled' }
      : error instanceof ChatImageTimeoutError
        ? { errorMessage: AsyncTaskErrorType.Timeout, errorType: AsyncTaskErrorType.Timeout }
        : categorizeChatImageError(error, false);

    await asyncTaskModel.updateChatImageTaskTerminal(taskId, claimToken, {
      error: new AsyncTaskError(errorType, errorMessage),
      status: AsyncTaskStatus.Error,
    });

    return {
      ...(cancelled ? { cancelled: true } : {}),
      errorType,
      message: `Chat image generation ${taskId} failed: ${errorMessage}`,
      success: false,
    };
  }
};
