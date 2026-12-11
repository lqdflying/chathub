import type { LobeChatDatabase, Transaction } from '@lobechat/database';
import type {
  ChatImageMessageMetadata,
  ChatToolPayload,
  ConversationGenerationConfigSnapshot,
  DBMessageItem,
  UIChatMessage,
} from '@lobechat/types';
import { AsyncTaskErrorType, AsyncTaskStatus, AsyncTaskType } from '@lobechat/types';
import pMap from 'p-map';

import { ASYNC_TASK_TIMEOUT, AsyncTaskModel } from '@/database/models/asyncTask';
import { FileModel } from '@/database/models/file';
import { MessageModel } from '@/database/models/message';
import { idGenerator } from '@/database/utils/idGenerator';
import { deriveChatImageTaskId } from '@/helpers/chatImageTaskId';
import {
  type ChatImageGenerationConfig,
  resolveChatImageGenerationConfig,
} from '@/server/services/chatImage/config';
import { executeChatImageGeneration } from '@/server/services/chatImage/generation';
import { resolveConversationRuntimePayload } from '@/server/services/conversationGeneration/credentials';
import { toPersistedConversationMessageSessionId } from '@/server/services/conversationGeneration/inboxSession';
import { GenerationService } from '@/server/services/generation';

import type { ConversationToolInvocationResult } from './tools';

const RETRYABLE_STATUSES = new Set(['error', 'cancelled']);

const parsePrompts = (payload: ChatToolPayload) => {
  let args: unknown;
  try {
    args = JSON.parse(payload.arguments || '{}');
  } catch {
    args = undefined;
  }
  const prompts = (args as { prompts?: unknown } | undefined)?.prompts;
  if (
    payload.apiName !== 'text2image' ||
    !Array.isArray(prompts) ||
    prompts.length < 1 ||
    prompts.length > 4 ||
    prompts.some((prompt) => typeof prompt !== 'string' || !prompt.trim())
  ) {
    throw new Error('Image generation requires 1–4 non-empty prompts.');
  }
  return prompts.map((prompt) => prompt.trim());
};

export const toDalleToolContent = (metadata: ChatImageMessageMetadata) =>
  JSON.stringify(
    metadata.items.map((item) => ({
      ...(item.error ? { error: item.error } : {}),
      imageId: item.imageId,
      prompt: item.prompt,
      status: item.status,
      taskAttempt: item.attempt,
      taskId: item.taskId,
    })),
  );

export const toDalleImageList = (metadata: ChatImageMessageMetadata) =>
  metadata.items.flatMap((item) =>
    item.imageId ? [{ alt: item.prompt, id: item.imageId, url: '' }] : [],
  );

const toDalleGenerationSnapshot = (config: ChatImageGenerationConfig) => ({
  model: config.model,
  parameters: { ...config.params } as Record<string, unknown>,
  provider: config.provider,
});

export const toDalleInvocationMetadata = (
  operationId: string,
  items: ChatImageMessageMetadata['items'],
): ChatImageMessageMetadata => ({ items, operationId, version: 1 });

const createPendingMetadata = ({
  attempt,
  messageId,
  operationId,
  prompts,
  userId,
}: {
  attempt: number;
  messageId: string;
  operationId: string;
  prompts: string[];
  userId: string;
}) =>
  toDalleInvocationMetadata(
    operationId,
    prompts.map((prompt, index) => ({
      attempt,
      prompt,
      status: 'pending',
      taskId: deriveChatImageTaskId(`user:${userId}`, messageId, index, attempt),
    })),
  );

export interface PreparedDalleToolInvocation {
  config?: ChatImageGenerationConfig;
  messageId: string;
  metadata: ChatImageMessageMetadata;
}

export const prepareDalleToolInvocation = async ({
  assistantMessage,
  config,
  db,
  operationId,
  payload,
  retry = false,
  userId,
}: {
  assistantMessage: UIChatMessage;
  config: ConversationGenerationConfigSnapshot;
  db: LobeChatDatabase | Transaction;
  operationId: string;
  payload: ChatToolPayload;
  retry?: boolean;
  userId: string;
}): Promise<PreparedDalleToolInvocation> => {
  const prompts = retry ? [] : parsePrompts(payload);
  const messageModel = new MessageModel(db, userId);
  let existing: DBMessageItem | undefined;
  if (retry) {
    existing = await messageModel.findById(config.imageRetry?.messageId || '');
  } else {
    const found = await messageModel.findToolMessageByCall(assistantMessage.id, payload.id);
    existing = found ? await messageModel.findById(found.id) : undefined;
  }

  if (existing && !existing.metadata?.chatImage) {
    throw new Error('A browser-owned image tool row cannot be adopted by the durable worker.');
  }

  let messageId = existing?.id;
  let metadata = existing?.metadata?.chatImage as ChatImageMessageMetadata | undefined;
  if (metadata && !retry) {
    return { messageId: messageId!, metadata };
  }

  const generationConfig = await resolveChatImageGenerationConfig({
    db: db as LobeChatDatabase,
    snapshot: config.imageGeneration,
    userId,
  });

  const itemsToRetry = metadata?.items.filter(
    (item) => !item.imageId && RETRYABLE_STATUSES.has(item.status),
  );
  if (retry && !itemsToRetry?.length) {
    throw new Error('There are no failed image items to retry.');
  }

  return db.transaction(async (transaction) => {
    const transactionMessages = new MessageModel(transaction, userId);
    if (!messageId) {
      const reservedMessageId = idGenerator('messages', 14);
      const created = await transactionMessages.create(
        {
          content: '',
          groupId: assistantMessage.groupId,
          parentId: assistantMessage.id,
          plugin: payload,
          role: 'tool',
          sessionId: toPersistedConversationMessageSessionId(
            assistantMessage.sessionId || undefined,
            assistantMessage.groupId,
          ) as string,
          threadId: assistantMessage.threadId,
          tool_call_id: payload.id,
          topicId: assistantMessage.topicId,
        },
        reservedMessageId,
      );
      messageId = created.id ?? reservedMessageId;
      metadata = createPendingMetadata({
        attempt: 0,
        messageId,
        operationId,
        prompts,
        userId,
      });
    } else {
      metadata = {
        ...metadata!,
        items: metadata!.items.map((item) =>
          !item.imageId && RETRYABLE_STATUSES.has(item.status)
            ? {
                ...item,
                attempt: item.attempt + 1,
                error: undefined,
                status: 'pending' as const,
                taskId: deriveChatImageTaskId(
                  `user:${userId}`,
                  messageId!,
                  metadata!.items.indexOf(item),
                  item.attempt + 1,
                ),
              }
            : item,
        ),
        operationId,
      };
    }

    metadata = {
      ...metadata!,
      generation: metadata!.generation ?? toDalleGenerationSnapshot(generationConfig),
    };

    await transactionMessages.update(messageId, {
      content: toDalleToolContent(metadata),
      metadata: { chatImage: metadata, serverExecuted: true },
    });

    const asyncTaskModel = new AsyncTaskModel(transaction as LobeChatDatabase, userId);
    await Promise.all(
      metadata.items
        .filter((item) => item.status === 'pending' && !item.imageId)
        .map((item) =>
          asyncTaskModel.create({
            id: item.taskId,
            metadata: {},
            status: AsyncTaskStatus.Pending,
            type: AsyncTaskType.ImageGeneration,
          }),
        ),
    );

    return { config: generationConfig, messageId, metadata };
  });
};

const compactError = (errorType: string, provider?: string) =>
  errorType ? { errorType, ...(provider ? { provider } : {}) } : undefined;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export const invokeDalleTool = async ({
  assistantMessage,
  config,
  db,
  inputHash,
  operationId,
  onPrepared,
  payload,
  signal,
  userId,
}: {
  assistantMessage: UIChatMessage;
  config: ConversationGenerationConfigSnapshot;
  db: LobeChatDatabase;
  inputHash: string;
  onPrepared?: (prepared: PreparedDalleToolInvocation) => Promise<void>;
  operationId: string;
  payload: ChatToolPayload;
  signal?: AbortSignal;
  userId: string;
}): Promise<ConversationToolInvocationResult> => {
  let prepared: PreparedDalleToolInvocation;
  try {
    prepared = await prepareDalleToolInvocation({
      assistantMessage,
      config,
      db,
      operationId,
      payload,
      userId,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    const prompts = parsePrompts(payload);
    const message = error instanceof Error ? error.message.slice(0, 500) : undefined;
    const metadata = toDalleInvocationMetadata(
      operationId,
      prompts.map((prompt) => ({
        attempt: 0,
        error: {
          errorType: AsyncTaskErrorType.ServerError,
          ...(message ? { message } : {}),
        },
        prompt,
        status: 'error' as const,
        taskId: '',
      })),
    );
    return {
      content: toDalleToolContent(metadata),
      inputHash,
      metadata: {
        chatImage: metadata,
        serverExecuted: true,
        serverToolSuccess: false,
      },
      shouldContinue: true,
      success: false,
    };
  }
  await onPrepared?.(prepared);
  // eslint-disable-next-line @typescript-eslint/no-use-before-define
  return invokePreparedDalleTool({ config, db, inputHash, prepared, signal, userId });
};

const invokePreparedDalleTool = async ({
  config,
  db,
  inputHash,
  prepared,
  signal,
  userId,
}: {
  config: ConversationGenerationConfigSnapshot;
  db: LobeChatDatabase;
  inputHash: string;
  prepared: PreparedDalleToolInvocation;
  signal?: AbortSignal;
  userId: string;
}): Promise<ConversationToolInvocationResult> => {
  const needsGeneration = prepared.metadata.items.some((item) => !item.imageId);
  const generationConfig =
    prepared.config ??
    (needsGeneration
      ? await resolveChatImageGenerationConfig({
          db,
          snapshot: config.imageGeneration,
          userId,
        })
      : undefined);
  if (needsGeneration && !generationConfig) {
    throw new Error('Image generation configuration is unavailable.');
  }
  const runtimePayload = generationConfig
    ? await resolveConversationRuntimePayload({
        db,
        provider: generationConfig.provider,
        userId,
      })
    : undefined;
  const messageModel = new MessageModel(db, userId);
  const asyncTaskModel = new AsyncTaskModel(db, userId);
  const fileModel = new FileModel(db, userId);
  const generationService = new GenerationService(db, userId);
  let metadata = prepared.metadata;
  let writeQueue = Promise.resolve();
  let cancelled = Boolean(signal?.aborted);

  const persist = async () => {
    const snapshot = {
      ...metadata,
      items: metadata.items.map((item) => ({ ...item })),
    };
    writeQueue = writeQueue.then(async () => {
      await messageModel.update(prepared.messageId, {
        content: toDalleToolContent(snapshot),
        metadata: {
          chatImage: snapshot,
          serverExecuted: true,
          serverToolSuccess: snapshot.items.every((item) => item.status === 'success'),
        },
      });
      await messageModel.replaceImageList(prepared.messageId, toDalleImageList(snapshot));
    });
    await writeQueue;
  };

  await pMap(
    metadata.items,
    async (item, index) => {
      if (item.imageId) return;
      const existingFile = await fileModel.findByChatImageTaskId(item.taskId);
      if (existingFile) {
        metadata.items[index] = { ...item, imageId: existingFile.id, status: 'success' };
        await persist();
        return;
      }

      if (!generationConfig || !runtimePayload) {
        throw new Error('Image generation configuration is unavailable.');
      }

      let result = await executeChatImageGeneration({
        asyncTaskModel,
        correlation: { attempt: item.attempt, index, messageId: prepared.messageId },
        fileModel,
        generationService,
        model: generationConfig.model,
        params: { ...generationConfig.params, prompt: item.prompt } as any,
        provider: generationConfig.provider,
        runtimePayload,
        signal,
        taskId: item.taskId,
      });

      if (result === undefined) {
        let deadline: number | undefined;
        while (deadline === undefined || Date.now() < deadline) {
          if (signal?.aborted) {
            result = { cancelled: true, success: false };
            break;
          }
          const [task, waitingFile] = await Promise.all([
            asyncTaskModel.findById(item.taskId),
            fileModel.findByChatImageTaskId(item.taskId),
          ]);
          if (waitingFile) {
            result = { success: true };
            break;
          }
          if (task?.metadata?.chatImage?.cancelRequestedAt) {
            result = { cancelled: true, success: false };
            break;
          }
          if (!task) {
            result = {
              errorType: AsyncTaskErrorType.ServerError,
              message: 'Image task is missing.',
              success: false,
            };
            break;
          }
          deadline ??= new Date(task.createdAt).getTime() + ASYNC_TASK_TIMEOUT;
          if (task.status === AsyncTaskStatus.Error) {
            result = {
              errorType: (
                task.error as { name?: AsyncTaskErrorType | 'ChatImageTaskCancelled' } | null
              )?.name,
              message: (task.error as any)?.body?.detail || 'Image generation failed.',
              success: false,
            };
            break;
          }
          if (task.status === AsyncTaskStatus.Success) {
            result = {
              errorType: AsyncTaskErrorType.ServerError,
              message: 'Image result is missing.',
              success: false,
            };
            break;
          }
          await sleep(Math.min(2500, Math.max(0, deadline - Date.now())));
        }
        if (!result) {
          result = {
            errorType: AsyncTaskErrorType.Timeout,
            message: 'Image generation timed out.',
            success: false,
          };
        }
      }

      const file = await fileModel.findByChatImageTaskId(item.taskId);
      const itemCancelled = Boolean(
        signal?.aborted || result?.cancelled || result?.errorType === 'ChatImageTaskCancelled',
      );
      cancelled ||= itemCancelled;
      metadata.items[index] = {
        ...item,
        ...(file ? { imageId: file.id } : {}),
        ...(itemCancelled
          ? { status: 'cancelled' as const }
          : result?.success && file
            ? { status: 'success' as const }
            : {
                error: compactError(
                  result?.errorType ?? AsyncTaskErrorType.ServerError,
                  generationConfig?.provider,
                ),
                status: 'error' as const,
              }),
      };
      await persist();
    },
    { concurrency: 3 },
  );

  return {
    content: toDalleToolContent(metadata),
    inputHash,
    messageId: prepared.messageId,
    metadata: {
      chatImage: metadata,
      serverExecuted: true,
      serverToolSuccess: !cancelled && metadata.items.every((item) => item.status === 'success'),
    },
    shouldContinue: !cancelled,
    success: !cancelled && metadata.items.every((item) => item.status === 'success'),
  };
};

export const retryDalleTool = async ({
  assistantMessage,
  config,
  db,
  inputHash,
  operationId,
  onPrepared,
  payload,
  signal,
  userId,
}: {
  assistantMessage: UIChatMessage;
  config: ConversationGenerationConfigSnapshot;
  db: LobeChatDatabase;
  inputHash: string;
  onPrepared?: (prepared: PreparedDalleToolInvocation) => Promise<void>;
  operationId: string;
  payload: ChatToolPayload;
  signal?: AbortSignal;
  userId: string;
}): Promise<ConversationToolInvocationResult> => {
  let prepared: PreparedDalleToolInvocation;
  try {
    prepared = await prepareDalleToolInvocation({
      assistantMessage,
      config,
      db,
      operationId,
      payload,
      retry: true,
      userId,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    const retryMessageId = config.imageRetry?.messageId;
    const existing = retryMessageId
      ? await new MessageModel(db, userId).findById(retryMessageId)
      : undefined;
    const chatImage = existing?.metadata?.chatImage as ChatImageMessageMetadata | undefined;
    if (!chatImage) {
      return {
        content: JSON.stringify({ error: 'Image retry could not be prepared.' }),
        inputHash,
        shouldContinue: false,
        success: false,
      };
    }
    const metadata: ChatImageMessageMetadata = {
      ...chatImage,
      items: chatImage.items.map((item) =>
        !item.imageId && RETRYABLE_STATUSES.has(item.status)
          ? {
              ...item,
              error: { errorType: AsyncTaskErrorType.ServerError },
              status: 'error' as const,
            }
          : item,
      ),
      operationId,
    };
    return {
      content: toDalleToolContent(metadata),
      inputHash,
      metadata: {
        chatImage: metadata,
        serverExecuted: true,
        serverToolSuccess: false,
      },
      shouldContinue: false,
      success: false,
    };
  }
  await onPrepared?.(prepared);
  // eslint-disable-next-line @typescript-eslint/no-use-before-define
  return invokePreparedDalleTool({ config, db, inputHash, prepared, signal, userId });
};
