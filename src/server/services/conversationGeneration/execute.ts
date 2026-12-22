import { LOADING_FLAT } from '@lobechat/const';
import type { LobeChatDatabase, Transaction } from '@lobechat/database';
import { AgentRuntimeErrorType } from '@lobechat/model-runtime';
import {
  SupervisorToolName,
  buildGroupChatSystemPrompt,
  chainLangDetect,
  chainSummaryHistory,
  chainSummaryTitle,
  chainTranslate,
  contextSupervisorMakeDecision,
  filterMessagesForAgent,
  knowledgeBaseQAPrompts,
} from '@lobechat/prompts';
import type {
  AssistantMemoryMeta,
  ChatToolPayload,
  ChatTopicMetadata,
  ConversationGenerationEnqueueInput,
  ConversationGenerationError,
  ConversationGenerationOperation,
  ToolCacheDebugMetadata,
  UIChatMessage,
} from '@lobechat/types';
import {
  buildConversationGenerationLane,
  isActiveConversationGenerationStatus,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { AgentModel } from '@/database/models/agent';
import { ChatGroupModel } from '@/database/models/chatGroup';
import { ConversationGenerationModel } from '@/database/models/conversationGeneration';
import { EmbeddingModel } from '@/database/models/embedding';
import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import { UserModel } from '@/database/models/user';
import { idGenerator } from '@/database/utils/idGenerator';
import {
  CONTEXT_COMPACTION_MAX_BATCH_MESSAGES,
  MAX_PRE_SEND_BATCHES,
  buildOversizedCompactionTurnStub,
  buildSimpleCompletionSampling,
  countCompactionPromptTokens,
  getCompactionSummarizerContextWindow,
  getCompactionSummarizerInputBudget,
  getListedModelContextWindowTokens,
  getMessagesAfterHistorySummaryCursor,
  getSettledCompactionPrefixes,
  parseCompactionSummarizerContextWindow,
  resolvePendingCompactionHistory,
  splitCompactionBatches,
} from '@/helpers/contextCompaction';
import { getContextCompactionMaxSummaryTokens } from '@/helpers/contextUsageEstimate';
import {
  createEmptyCompletionAtContextCeilingError,
  isEmptyCompletionAtContextCeiling,
} from '@/helpers/emptyCompletionAtContextCeiling';
import {
  createCompactionSummarizerTimeoutSignal,
  isContextOverflowError,
  resolveCompactionSummarizerTimeoutMs,
} from '@/helpers/isContextOverflowError';
import {
  applySupervisorToolCalls,
  formatSupervisorTodoContent,
  parseSupervisorTodosFromMessages,
  shouldAvoidSupervisorDecision,
} from '@/helpers/supervisorTodos';
import { logCompactionDebugSafe } from '@/libs/logger/compactionDebug';
import { hashGenerationDebugValue, logGenerationDebugSafe } from '@/libs/logger/generationDebug';
import {
  createKnowledgeDiagnosticId,
  describeKnowledgeDebugError,
  isKnowledgeDebugEnabled,
  logKnowledgeDebugSafe,
  runWithKnowledgeDebugOperation,
} from '@/libs/logger/knowledgeDebug';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { initModelRuntimeWithUserPayload } from '@/server/modules/ModelRuntime';
import { AiChatService } from '@/server/services/aiChat';
import { createStoredCompactionFingerprint } from '@/server/services/compactionFingerprint';
import { TokenEstimationService } from '@/server/services/tokenEstimation';
import {
  ConversationWriteRejectedError,
  getConversationVersion,
  withConversationWriteLockOrThrow,
} from '@/server/services/conversationWriteLock';
import { loadHistoryCompressModel } from '@/server/services/historyCompress';
import { messageScope, retrieveKnowledge } from '@/server/services/knowledge/search';
import { persistMemoryCompactionIfCurrent } from '@/server/services/memoryCompactionPersist';
import { RagEmbeddingService, resolveRagEmbeddingConfig } from '@/server/services/rag/embedding';
import {
  generatedFileLinksFromMessages,
  mergeGeneratedFileLinks,
  readGeneratedFileLinks,
  rewriteGeneratedFileLinks,
} from '@/server/services/sandbox/fileLinks';
import { composeSystemRole } from '@/services/chat/composeSystemRole';
import { resolveOpenAICompatibleChatRoute } from '@/services/chat/openAICompatibleRoute';
import { latestUserSkillIds } from '@/services/skill/context';
import type { InlineCompactionInput } from '@/services/topic/type';
import { DalleManifest } from '@/tools/dalle';
import { KnowledgeIdentifier } from '@/tools/knowledge/model';
import { isSandboxToolIdentifier } from '@/tools/sandbox/const';
import { isConversationTool } from '@/tools/conversation';
import { SkillLoaderManifest } from '@/tools/skills';
import { TopicHistoryIdentifier } from '@/tools/topicHistory';

import {
  annotateAssistantError,
  clearUnfinishedPlaceholders,
  createAssistantMessageAndAssign,
  ensureOwnedAssistantPlaceholder,
  finalizeOperationWithCleanup,
  resolveLatestAssistantMessageId,
} from './assistantPlaceholders';
import { buildConversationCompactionMetadata } from './compaction';
import {
  CONVERSATION_GENERATION_CHECKPOINT_CHARS,
  CONVERSATION_GENERATION_CHECKPOINT_MS,
  CONVERSATION_GENERATION_HEARTBEAT_MS,
  CONVERSATION_GENERATION_MAX_ATTEMPTS,
  CONVERSATION_GENERATION_MAX_IDENTICAL_TOOL_CALLS,
  CONVERSATION_GENERATION_MAX_SUPERVISOR_ROUNDS,
  CONVERSATION_GENERATION_MAX_TOOL_TURNS,
  CONVERSATION_GENERATION_STALE_PROCESSING_MS,
  CONVERSATION_GENERATION_TURN_COMPLETE,
  titleTranscriptRetryDelayMs,
} from './constants';
import { loadConversationRuntimeState, resolveConversationRuntimePayload } from './credentials';
import {
  toPersistedConversationMessageSessionId,
  toPersistedConversationSessionId,
} from './inboxSession';
import { buildConversationChatPayload } from './payload';
import { classifyProviderErrorParam, readProviderErrorParam } from './providerErrorParam';
import { ConversationQueueService } from './queue';
import {
  type ConversationRuntimeChatOptionsInput,
  createConversationRuntimeChatOptions,
} from './runtimeChatOptions';
import { ConversationGenerationService, enqueueConversationGenerationJob } from './service';
import { consumeProtocolResponse, mergeAssistantGenerationMetadata } from './stream';
import { loadConversationThreadMessages } from './threadScope';
import {
  createConversationToolBatchCorrelation,
  reportConversationToolBatch,
  reportConversationToolCompletion,
  toConversationToolCacheMetadata,
} from './toolDiagnostics';
import { executeConversationToolStep, resolveConversationToolHttpMcp } from './tools';

export const shouldCreateToolContinuation = (remainingTurns: number, shouldContinue: boolean) =>
  shouldContinue && remainingTurns > 0;

export { CONVERSATION_GENERATION_TURN_COMPLETE } from './constants';
export const CONVERSATION_GENERATION_STOP_REASON = 'conversationGenerationStopReason';
/** Durable closing mode. Not the banner flag; the UI reads STOP_REASON for that. */
export const CONVERSATION_GENERATION_TOOL_PAUSE = 'conversationGenerationToolPause';

export const TOOL_PAUSE_INSTRUCTION =
  'Tools are paused. Say what finished, what is unfinished, and the single next step. Do not mark the task done if tool work remains.';

export type ConversationGenerationChatStopReason =
  | 'model_stop'
  | 'tool_cap'
  | 'tool_stall'
  | 'tool_shouldContinue_false';

export const resolveToolLoopStopReason = (
  remainingTurns: number,
  shouldContinue: boolean,
  identicalCallCount = 0,
): ConversationGenerationChatStopReason | undefined => {
  if (!shouldContinue && remainingTurns > 0) return 'tool_shouldContinue_false';
  if (
    shouldContinue &&
    remainingTurns > 0 &&
    identicalCallCount >= CONVERSATION_GENERATION_MAX_IDENTICAL_TOOL_CALLS
  ) {
    return 'tool_stall';
  }
  if (shouldCreateToolContinuation(remainingTurns, shouldContinue)) return undefined;
  return remainingTurns === 0 ? 'tool_cap' : 'tool_shouldContinue_false';
};

const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
};

const canonicalToolArguments = (args: string): string => {
  try {
    return canonicalJson(JSON.parse(args));
  } catch {
    return JSON.stringify(args);
  }
};

/** One key for a tool batch. Order of calls and argument keys does not change the key. */
export const canonicalToolBatchKey = (
  tools: Array<Pick<ChatToolPayload, 'apiName' | 'arguments' | 'identifier'>>,
): string =>
  tools
    .map(
      (tool) =>
        `${tool.identifier}\n${tool.apiName}\n${canonicalToolArguments(tool.arguments)}`,
    )
    .sort()
    .join('\n---\n');

export const readConversationToolPause = (
  metadata?: Record<string, unknown> | null,
): Extract<ConversationGenerationChatStopReason, 'tool_cap' | 'tool_stall'> | undefined => {
  const value = metadata?.[CONVERSATION_GENERATION_TOOL_PAUSE];
  return value === 'tool_cap' || value === 'tool_stall' ? value : undefined;
};

export const withToolPausePayload = <
  T extends {
    messages?: Array<{ content?: unknown; role?: string }>;
    tool_choice?: unknown;
    tools?: unknown;
  },
>(
  payload: T,
): T => {
  const messages = payload.messages ?? [];
  const last = messages.at(-1);
  if (
    payload.tools === undefined &&
    payload.tool_choice === undefined &&
    last?.role === 'user' &&
    last.content === TOOL_PAUSE_INSTRUCTION
  ) {
    return payload;
  }
  const next: T = {
    ...payload,
    messages: [...messages, { content: TOOL_PAUSE_INSTRUCTION, role: 'user' }],
  };
  delete next.tools;
  delete next.tool_choice;
  return next;
};

export const excludeOwnedAssistantMessages = (
  messages: UIChatMessage[],
  assistantId?: string | null,
) => (assistantId ? messages.filter((item) => item.id !== assistantId) : messages);

export const isConversationGenerationTurnComplete = (
  assistant?: { metadata?: Record<string, unknown> | null } | null,
) => assistant?.metadata?.[CONVERSATION_GENERATION_TURN_COMPLETE] === true;

export const resolveChatResumeAction = (
  assistant?: {
    content?: string | null;
    metadata?: Record<string, unknown> | null;
    tools?: unknown[] | null;
  } | null,
): 'generate' | 'continue-tools' | 'complete' => {
  if (!assistant) return 'generate';
  if (Array.isArray(assistant.tools) && assistant.tools.length > 0) return 'continue-tools';
  if (isConversationGenerationTurnComplete(assistant)) return 'complete';
  return 'generate';
};

export const shouldGenerateConversationTitle = ({
  force,
  isWelcomeQuestion,
  title,
}: {
  force?: boolean;
  isWelcomeQuestion?: boolean;
  title?: string | null;
}) => !isWelcomeQuestion && (Boolean(force) || !title?.trim());

/**
 * The compaction summarizer exceeded its deadline. Like
 * EmptyCompactionSummaryError this fails the compaction once — a hung upstream
 * completion must not burn Graphile retries on the same stuck request.
 */
export class CompactionSummarizerTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`Memory compaction summarizer timed out after ${timeoutMs}ms.`);
    this.name = 'CompactionSummarizerTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

const toError = (error: unknown): ConversationGenerationError => {
  // Upstream completion failures carry the full structured stream error
  // (provider, errorType, HTTP status, raw body); persist it so operators can
  // tell which upstream rejected the request, not just the human message.
  if (error instanceof UpstreamCompletionError) {
    return {
      body: error.upstream.body ?? { name: error.name },
      message: error.message,
      type: 'GenerationError',
    };
  }
  if (error instanceof EmptyCompactionSummaryError) {
    return {
      body: {
        contentChars: error.contentChars,
        name: error.name,
        reasoningChars: error.reasoningChars,
      },
      message: error.message,
      type: 'GenerationError',
    };
  }
  if (error instanceof CompactionSummarizerTimeoutError) {
    return {
      body: { name: error.name, timeoutMs: error.timeoutMs },
      message: error.message,
      type: 'GenerationError',
    };
  }
  if (error instanceof CompactionPromptTooLargeError) {
    return {
      body: {
        budgetTokens: error.budgetTokens,
        estimatedTokens: error.estimatedTokens,
        name: error.name,
      },
      message: error.message,
      type: AgentRuntimeErrorType.ExceededContextWindow,
    };
  }
  // Provider runtimes throw plain `ChatCompletionErrorPayload` objects
  // (`{ error: { message }, errorType, provider }`), not `Error` instances.
  if (error && typeof error === 'object' && !(error instanceof Error)) {
    const payload = error as {
      error?: { message?: unknown };
      errorType?: unknown;
      provider?: unknown;
    };
    const upstreamMessage =
      typeof payload.error?.message === 'string' ? payload.error.message : undefined;
    const errorType = typeof payload.errorType === 'string' ? payload.errorType : undefined;
    if (upstreamMessage || errorType) {
      const provider = typeof payload.provider === 'string' ? `${payload.provider}: ` : '';
      return {
        body: error,
        message: `${provider}${upstreamMessage ?? errorType}`,
        type: 'GenerationError',
      };
    }
  }
  return {
    body: error instanceof Error ? { name: error.name } : undefined,
    message: error instanceof Error ? error.message : String(error),
    type:
      error instanceof ConversationWriteRejectedError ? 'ConversationCleared' : 'GenerationError',
  };
};

const readErrorBodyNumber = (error: ConversationGenerationError | undefined, key: string) => {
  if (!error?.body || typeof error.body !== 'object' || Array.isArray(error.body)) {
    return undefined;
  }
  const value = (error.body as Record<string, unknown>)[key];
  return typeof value === 'number' ? value : undefined;
};

/**
 * A simple completion (title / translation / compaction) failed upstream.
 * Carries the complete structured stream error so `toError` can persist the
 * provider, upstream error type, HTTP status, and raw body alongside the
 * deduplicated human-readable message.
 */
export class UpstreamCompletionError extends Error {
  readonly upstream: { body?: unknown; message: string; type: string };

  constructor(upstream: { body?: unknown; message: string; type: string }) {
    const { message, type } = upstream;
    // When the stream resolver falls back to `provider: errorType`, the type
    // is already embedded in the message; appending it again would
    // double-encode it (e.g. `moonshot: ProviderBizError [ProviderBizError]`).
    const detail = type && !message.includes(type) ? ` [${type}]` : '';
    super(`${message}${detail}`);
    this.name = 'UpstreamCompletionError';
    this.upstream = upstream;
  }
}

/**
 * The topic transcript is not loadable yet (usually the message-binding race).
 * Throwing makes the dedicated `topic_title` operation use its bounded retry
 * loop until the transcript exists, instead of finalizing without a title.
 */
export class TitleTranscriptEmptyError extends Error {
  constructor() {
    super('Topic transcript is empty; messages may still be binding to the topic.');
    this.name = 'TitleTranscriptEmptyError';
  }
}

class MissingUserMessageError extends Error {
  constructor() {
    super('The current user message is missing from the conversation history.');
    this.name = 'MissingUserMessageError';
  }
}

/**
 * The summarizer returned no visible text. Retrying the same 400-token
 * thinking-model request will not produce a summary; fail the compaction job
 * once instead of Graphile's default 8-attempt loop.
 */
export class EmptyCompactionSummaryError extends Error {
  readonly contentChars: number;
  readonly reasoningChars: number;

  constructor({ contentChars, reasoningChars }: { contentChars: number; reasoningChars: number }) {
    super('Memory compaction returned an empty summary.');
    this.name = 'EmptyCompactionSummaryError';
    this.contentChars = contentChars;
    this.reasoningChars = reasoningChars;
  }
}

/**
 * A compaction batch still exceeds the History Compress model window.
 * Retrying the same oversized prompt will not succeed.
 */
export class CompactionPromptTooLargeError extends Error {  readonly budgetTokens: number;
  readonly estimatedTokens: number;

  constructor({
    budgetTokens,
    estimatedTokens,
  }: {
    budgetTokens: number;
    estimatedTokens: number;
  }) {
    super(
      `Memory compaction prompt is too large for the summarizer (${estimatedTokens} estimated tokens > ${budgetTokens} budget).`,
    );
    this.name = 'CompactionPromptTooLargeError';
    this.budgetTokens = budgetTokens;
    this.estimatedTokens = estimatedTokens;
  }
}

export const isContextLengthOverflowError = (error: unknown): boolean => {
  if (error instanceof CompactionPromptTooLargeError) return true;
  // Shared classifier: structured ExceededContextWindow type, MiniMax 2013,
  // and provider overflow signatures in message/body text.
  return isContextOverflowError(error);
};

export const executeConversationGeneration = async ({
  db,
  operationId,
  userId,
}: {
  db: LobeChatDatabase;
  operationId: string;
  userId: string;
}) => {
  const model = new ConversationGenerationModel(db, userId);
  const operation = await model.findById(operationId);
  if (!operation) {
    logGenerationDebugSafe('execute_skipped', {
      operationHash: hashGenerationDebugValue(operationId),
      reason: 'not_found',
    });
    return;
  }
  if (!isActiveConversationGenerationStatus(operation.status)) {
    logGenerationDebugSafe('execute_skipped', {
      kind: operation.kind,
      operationHash: hashGenerationDebugValue(operationId),
      reason: 'not_active',
      status: operation.status,
    });
    return;
  }

  if (operation.status === 'cancelling' || operation.cancelRequestedAt) {
    await finalize(model, operation, 'cancelled', undefined, db);
    return;
  }

  const claimed = await model.claimForProcessing(operationId);
  if (!claimed) {
    const current = await model.findById(operationId);
    if (
      current &&
      (current.status === 'cancelling' || current.cancelRequestedAt) &&
      isActiveConversationGenerationStatus(current.status)
    ) {
      await finalize(model, current, 'cancelled', undefined, db);
      return;
    }
    if (current?.status === 'processing') {
      const heartbeatAt = current.heartbeatAt ? new Date(current.heartbeatAt).getTime() : 0;
      if (!heartbeatAt || Date.now() - heartbeatAt >= CONVERSATION_GENERATION_STALE_PROCESSING_MS) {
        logGenerationDebugSafe('execute_skipped', {
          kind: current.kind,
          operationHash: hashGenerationDebugValue(operationId),
          reason: 'claim_failed_stale_processing',
          status: current.status,
        });
        throw new Error('Stale conversation generation is still marked processing.');
      }
    }
    logGenerationDebugSafe('execute_skipped', {
      kind: current?.kind ?? operation.kind,
      operationHash: hashGenerationDebugValue(operationId),
      reason: 'claim_failed',
      status: current?.status,
    });
    return;
  }

  logGenerationDebugSafe('execute_started', {
    attempt: claimed.attempt,
    kind: claimed.kind,
    laneGeneration: claimed.laneGeneration,
    model: claimed.config?.model,
    operationHash: hashGenerationDebugValue(claimed.id),
    provider: claimed.config?.provider,
    queueAgeMs: claimed.createdAt
      ? Math.max(0, Date.now() - new Date(claimed.createdAt).getTime())
      : undefined,
    spanId: claimed.config?.debugSpanId,
  });

  if (
    await model.isSupersededByLaneGeneration({
      id: claimed.id,
      lane: claimed.lane,
      laneGeneration: claimed.laneGeneration ?? 1,
    })
  ) {
    await finalizeIfStopped(model, claimed, 'superseded', db);
    return;
  }

  const runAbortController = new AbortController();
  const heartbeatTimer = setInterval(() => {
    void model
      .touchHeartbeat(claimed.id, claimed.attempt)
      .then((row) => {
        if (!row && !runAbortController.signal.aborted) {
          runAbortController.abort('heartbeat_lost');
        }
      })
      .catch((error) => {
        console.warn('[conversation-generation] heartbeat failed', {
          error: error instanceof Error ? error.message : String(error),
          operationId: claimed.id,
        });
        if (!runAbortController.signal.aborted) {
          runAbortController.abort('heartbeat_lost');
        }
      });
  }, CONVERSATION_GENERATION_HEARTBEAT_MS);
  heartbeatTimer.unref?.();

  try {
    switch (claimed.kind) {
      case 'topic_title': {
        await executeTitle(db, claimed, { runSignal: runAbortController.signal });
        break;
      }
      case 'translation': {
        await executeTranslation(db, claimed, { runSignal: runAbortController.signal });
        break;
      }
      case 'tts': {
        await executeTts(db, claimed, { runSignal: runAbortController.signal });
        break;
      }
      case 'memory_compaction': {
        await executeCompaction(db, claimed, { runSignal: runAbortController.signal });
        break;
      }
      case 'rag': {
        await executeRag(db, claimed);
        break;
      }
      case 'group_supervisor': {
        await executeSupervisor(db, claimed, { runSignal: runAbortController.signal });
        break;
      }
      default: {
        if (claimed.config.imageRetry) {
          await executeImageRetry(db, claimed, { runSignal: runAbortController.signal });
        } else {
          await executeChat(db, claimed, { runSignal: runAbortController.signal });
        }
      }
    }
  } catch (error) {
    const stopReason = await shouldStopGeneration(db, model, claimed, runAbortController.signal);
    if (stopReason) {
      await finalizeIfStopped(model, claimed, stopReason, db);
      if (stopReason === 'retrying') throw error;
      return;
    }

    const latestAssistantId =
      (await resolveLatestAssistantMessageId(db, claimed)) ?? claimed.assistantMessageId;
    const normalizedError = toError(error);
    if (error instanceof ConversationWriteRejectedError) {
      await finalize(model, claimed, 'interrupted', normalizedError, db, latestAssistantId);
      return;
    }

    if (
      error instanceof MissingUserMessageError ||
      error instanceof EmptyCompactionSummaryError ||
      error instanceof CompactionSummarizerTimeoutError ||
      isContextLengthOverflowError(error)
    ) {
      await finalize(model, claimed, 'failed', normalizedError, db, latestAssistantId);
      return;
    }

    if (claimed.attempt < CONVERSATION_GENERATION_MAX_ATTEMPTS) {
      const pending = await model.markForRetry(claimed.id, normalizedError, claimed.attempt);
      if (pending) {
        await model.insertEvent({
          operationId: claimed.id,
          payload: {
            attempt: claimed.attempt,
            error: normalizedError,
            status: 'pending',
          },
          revision: pending.revision,
          type: 'status',
        });
        logGenerationDebugSafe('execute_retrying', {
          attempt: claimed.attempt,
          errorClass: error instanceof Error ? error.name : 'Error',
          kind: claimed.kind,
          model: claimed.config?.model,
          operationHash: hashGenerationDebugValue(claimed.id),
          provider: claimed.config?.provider,
        });
        if (error instanceof TitleTranscriptEmptyError) {
          const delayMs = titleTranscriptRetryDelayMs(claimed.attempt);
          const workerJobId = await enqueueConversationGenerationJob(
            db,
            { operationId: claimed.id, userId: claimed.userId },
            {
              jobKey: `${claimed.id}:title-empty:${claimed.attempt}`,
              runAt: new Date(Date.now() + delayMs),
            },
          );
          if (workerJobId) {
            await model.update(claimed.id, { workerJobId });
          }
          return;
        }
        throw error instanceof Error ? error : new Error(normalizedError.message);
      }
    }

    await finalize(model, claimed, 'failed', normalizedError, db, latestAssistantId);
  } finally {
    clearInterval(heartbeatTimer);
  }
};

const emit = async (
  model: ConversationGenerationModel,
  operation: ConversationGenerationOperation,
  type: 'status' | 'snapshot' | 'delta' | 'error' | 'done',
  payload: Record<string, unknown>,
) => {
  const bumped = await model.bumpRevision(operation.id, {
    attempt: operation.attempt,
    laneGeneration: operation.laneGeneration,
  });
  if (!bumped) return;
  const revision = bumped.revision;
  await model.insertEvent({
    operationId: operation.id,
    payload,
    revision,
    type,
  });
  return revision;
};

const updateOperation = async (
  model: ConversationGenerationModel,
  operation: ConversationGenerationOperation,
  value: Parameters<ConversationGenerationModel['update']>[1],
) => {
  const updated = await model.update(operation.id, value, {
    attempt: operation.attempt,
    laneGeneration: operation.laneGeneration,
  });
  if (!updated) throw new Error('Conversation generation attempt no longer owns the operation.');
  return updated;
};

const emitPlanningPhase = async (
  model: ConversationGenerationModel,
  operation: ConversationGenerationOperation,
  assistantMessageId: string,
) => {
  const phaseEnteredAt = new Date().toISOString();
  const nextConfig = { ...operation.config, planningPhaseEnteredAt: phaseEnteredAt };
  await updateOperation(model, operation, { config: nextConfig, phase: 'planning' });
  operation.config = nextConfig;
  operation.phase = 'planning';
  await emit(model, operation, 'snapshot', {
    assistantMessageId,
    phase: 'planning',
    phaseEnteredAt,
  });
};

const finalize = async (
  model: ConversationGenerationModel,
  operation: ConversationGenerationOperation,
  status: 'succeeded' | 'cancelled' | 'failed' | 'interrupted',
  error?: ConversationGenerationError,
  db?: LobeChatDatabase | Transaction,
  annotateMessageId?: string | null,
  extraMessageIds?: Array<string | null | undefined>,
  extras?: { stopReason?: ConversationGenerationChatStopReason },
) => {
  logGenerationDebugSafe('execute_settled', {
    attempt: operation.attempt,
    contentChars: readErrorBodyNumber(error, 'contentChars'),
    ...classifyProviderErrorParam(readProviderErrorParam(error)),
    errorType: error?.type,
    kind: operation.kind,
    model: operation.config?.model,
    operationHash: hashGenerationDebugValue(operation.id),
    outcome: status,
    provider: operation.config?.provider,
    reasoningChars: readErrorBodyNumber(error, 'reasoningChars'),
    ...(extras?.stopReason ? { stopReason: extras.stopReason } : {}),
    spanId: operation.config?.debugSpanId,
  });
  if (operation.kind === 'memory_compaction') {
    logCompactionDebugSafe('worker_settled', {
      candidateCount: operation.config.compaction?.candidateMessageIds?.length,
      contentChars: readErrorBodyNumber(error, 'contentChars'),
      model: operation.config?.model,
      outcome: status,
      provider: operation.config?.provider,
      reasoningChars: readErrorBodyNumber(error, 'reasoningChars'),
      spanId: operation.config.compaction?.debugSpanId,
      trigger: operation.config.compaction?.trigger,
    });
  }
  if (db) {
    return finalizeOperationWithCleanup({
      annotateMessageId,
      db,
      error,
      extraMessageIds,
      operation,
      status,
    });
  }
  const updated = await model.finalizeActive(operation.id, status, error, {
    attempt: operation.attempt,
    laneGeneration: operation.laneGeneration,
  });
  if (!updated) return;
  await model.insertEvent({
    operationId: operation.id,
    payload: {
      error,
      status,
    },
    revision: updated.revision,
    type: status === 'failed' ? 'error' : 'done',
  });
  return updated;
};

type ConversationGenerationStopReason =
  'cancelled' | 'conversation_cleared' | 'retrying' | 'sibling_stop' | 'superseded' | 'terminal';

export type ConversationExecutionOutcome = {
  assistantMessageId?: string;
  error?: ConversationGenerationError;
  status: 'succeeded' | 'cancelled' | 'failed' | 'interrupted' | 'retrying';
  waitingForUser?: boolean;
};

export const getSupervisorTerminalOutcome = (outcome: ConversationExecutionOutcome) =>
  outcome.status === 'succeeded' || outcome.status === 'retrying' ? undefined : outcome;

const outcomeFromStopReason = (
  reason: ConversationGenerationStopReason,
): ConversationExecutionOutcome => {
  if (reason === 'sibling_stop') return { status: 'succeeded' };
  if (reason === 'cancelled' || reason === 'superseded') return { status: 'cancelled' };
  if (reason === 'retrying' || reason === 'terminal') return { status: 'retrying' };
  return { status: 'interrupted' };
};

// The worker may have claimed an untitled chat before Save Topic moved it.
const adoptSavedTopic = (
  operation: ConversationGenerationOperation,
  current?: ConversationGenerationOperation,
) => {
  if (operation.groupId || operation.topicId || !current?.topicId) return;
  operation.topicId = current.topicId;
  operation.lane = current.lane;
};

const shouldStopGeneration = async (
  db: LobeChatDatabase,
  model: ConversationGenerationModel,
  operation: ConversationGenerationOperation,
  signal?: AbortSignal,
): Promise<ConversationGenerationStopReason | null> => {
  const current = await model.findById(operation.id);
  if (!current || !isActiveConversationGenerationStatus(current.status)) return 'terminal';
  if (current.attempt !== operation.attempt) return 'retrying';
  if (current.status === 'cancelling' || current.cancelRequestedAt) return 'cancelled';
  if (current.status !== 'processing') return 'retrying';

  adoptSavedTopic(operation, current);
  if (operation.conversationVersion !== undefined && operation.conversationVersion !== null) {
    const currentVersion = await getConversationVersion(db, operation.userId);
    if (currentVersion !== operation.conversationVersion) return 'conversation_cleared';
  }
  if (
    await model.isSupersededByLaneGeneration({
      id: operation.id,
      lane: operation.lane,
      laneGeneration: operation.laneGeneration ?? 1,
    })
  ) {
    return 'superseded';
  }
  if (signal?.aborted) {
    const reason = signal.reason;
    if (reason === 'heartbeat_lost' || reason === 'retrying') return 'retrying';
    if (
      reason === 'cancelled' ||
      reason === 'conversation_cleared' ||
      reason === 'sibling_stop' ||
      reason === 'superseded' ||
      reason === 'terminal'
    ) {
      return reason;
    }
    return 'cancelled';
  }
  return null;
};

const finalizeIfStopped = async (
  model: ConversationGenerationModel,
  operation: ConversationGenerationOperation,
  reason: ConversationGenerationStopReason,
  db?: LobeChatDatabase,
) => {
  if (reason === 'terminal' || reason === 'retrying' || reason === 'sibling_stop') return;
  if (reason === 'conversation_cleared') {
    const error = {
      message: 'Conversation history was cleared before generation finished.',
      type: 'ConversationCleared',
    };
    const annotateMessageId = db
      ? await resolveLatestAssistantMessageId(db, operation)
      : operation.assistantMessageId;
    await finalize(model, operation, 'interrupted', error, db, annotateMessageId);
    return;
  }
  const error =
    reason === 'superseded'
      ? {
          message: 'Generation was replaced by a newer request.',
          type: 'Superseded',
        }
      : undefined;
  await finalize(model, operation, 'cancelled', error, db);
};

const finalizeUnlessStopped = async (
  db: LobeChatDatabase,
  model: ConversationGenerationModel,
  operation: ConversationGenerationOperation,
  signal?: AbortSignal,
  skipFinalize?: boolean,
) => {
  const stopReason = await shouldStopGeneration(db, model, operation, signal);
  if (stopReason) {
    if (!skipFinalize) await finalizeIfStopped(model, operation, stopReason, db);
    return stopReason;
  }
  if (!skipFinalize) await finalize(model, operation, 'succeeded', undefined, db);
  return null;
};

const hashMessageContentForDebug = (content: unknown): string => {
  try {
    return hashGenerationDebugValue(
      typeof content === 'string' ? content : JSON.stringify(content),
    );
  } catch {
    return 'unavailable';
  }
};

const loadScopedMessages = async (
  db: LobeChatDatabase,
  operation: ConversationGenerationOperation,
  params: { groupId?: string; sessionId?: string; topicId?: string },
): Promise<UIChatMessage[]> => {
  const omitSessionFilter = Boolean(params.topicId);
  const persistedSessionId = toPersistedConversationSessionId(params.sessionId);
  const aiChat = new AiChatService(db, operation.userId);
  const { messages } = await aiChat.getMessagesAndTopics({
    groupId: params.groupId,
    omitSessionFilter,
    sessionId: persistedSessionId,
    topicId: params.topicId,
  });
  const scoped = await loadConversationThreadMessages(
    db,
    operation.userId,
    messages,
    operation.threadId,
  );
  const parentUser = operation.userMessageId
    ? scoped.find((message) => message.id === operation.userMessageId && message.role === 'user')
    : undefined;
  if (!params.topicId && !params.groupId && operation.userMessageId && !parentUser) {
    // Retry once only if the same owned operation is now bound to a saved topic.
    const current = await new ConversationGenerationModel(db, operation.userId).findById(
      operation.id,
    );
    adoptSavedTopic(operation, current);
    if (operation.topicId)
      return loadScopedMessages(db, operation, { ...params, topicId: operation.topicId });
  }
  logGenerationDebugSafe('execute_transcript_loaded', {
    hasTopicId: Boolean(params.topicId),
    kind: operation.kind,
    lastTranscriptUserHash: (() => {
      const lastUser = [...scoped].reverse().find((message) => message.role === 'user');
      return lastUser ? hashMessageContentForDebug(lastUser.content) : undefined;
    })(),
    omitSessionFilter,
    operationHash: hashGenerationDebugValue(operation.id),
    parentUserHash: parentUser ? hashMessageContentForDebug(parentUser.content) : undefined,
    persistedSessionNull: persistedSessionId === undefined,
    transcriptCount: scoped.length,
  });
  if (
    (operation.kind === 'chat' || operation.kind === 'regenerate') &&
    operation.userMessageId &&
    !parentUser
  ) {
    throw new MissingUserMessageError();
  }
  return scoped;
};

const loadGeneralInstruction = async (db: LobeChatDatabase, userId: string) => {
  try {
    const state = await new UserModel(db, userId).getUserState(
      KeyVaultsGateKeeper.getUserKeyVaults,
    );
    return (state.settings?.general as { systemRole?: string } | undefined)?.systemRole;
  } catch {
    return undefined;
  }
};

const stopReasonError = (
  reason: ConversationGenerationStopReason,
): ConversationGenerationError | undefined => {
  if (reason === 'conversation_cleared') {
    return {
      message: 'Conversation history was cleared before generation finished.',
      type: 'ConversationCleared',
    };
  }
  if (reason === 'superseded') {
    return {
      message: 'Generation was replaced by a newer request.',
      type: 'Superseded',
    };
  }
  return undefined;
};

const finishChatStop = async (
  db: LobeChatDatabase,
  model: ConversationGenerationModel,
  operation: ConversationGenerationOperation,
  assistantId: string,
  stopReason: ConversationGenerationStopReason,
  skipFinalize?: boolean,
): Promise<ConversationExecutionOutcome> => {
  if (!skipFinalize) {
    await finalizeIfStopped(model, operation, stopReason, db);
    return { ...outcomeFromStopReason(stopReason), assistantMessageId: assistantId };
  }
  if (stopReason !== 'retrying' && stopReason !== 'terminal') {
    await clearUnfinishedPlaceholders(db, operation.userId, [assistantId]);
    const error = stopReasonError(stopReason);
    if (error && stopReason !== 'sibling_stop') {
      await annotateAssistantError(db, operation.userId, assistantId, error);
    }
  }
  return { ...outcomeFromStopReason(stopReason), assistantMessageId: assistantId };
};

/**
 * Durable fallback for the inline title handoff: create a pending `topic_title`
 * operation row with no worker job. The pending sweeper
 * (`sweepPendingConversationGenerationJobs`) re-enqueues any pending operation
 * missing a job, so the title survives a failed inline enqueue. Idempotent via
 * the handoff idempotency key and the lane-active check.
 */
const persistPendingTitleMarker = async (
  db: LobeChatDatabase,
  operation: ConversationGenerationOperation,
  topicId: string,
  config: ConversationGenerationOperation['config'],
) => {
  const idempotencyKey = `${operation.id}:title-handoff`;
  await withConversationWriteLockOrThrow(
    db,
    operation.userId,
    async (transaction) => {
      const model = new ConversationGenerationModel(transaction, operation.userId);
      const existing = await model.findByIdempotencyKey(idempotencyKey);
      if (existing) return; // already handed off
      const lane = buildConversationGenerationLane({
        kind: 'topic_title',
        sessionId: operation.sessionId,
        threadId: operation.threadId,
        topicId,
        userId: operation.userId,
      });
      const active = await model.findActiveByLane(lane);
      if (active) return; // a title operation already owns the lane
      const laneGeneration = (await model.findMaxLaneGeneration(lane)) + 1;
      // `workerJobId` intentionally left null: the pending sweeper re-enqueues.
      await model.create({
        config,
        conversationVersion: operation.conversationVersion ?? undefined,
        idempotencyKey,
        kind: 'topic_title',
        lane,
        laneGeneration,
        sessionId: operation.sessionId,
        threadId: operation.threadId,
        topicId,
      });
    },
    operation.conversationVersion ?? undefined,
  );
};

/**
 * The inline title pass inside a chat operation must never fail or retry the
 * completed chat reply. When it cannot run (transcript race or provider error),
 * hand the title off to a dedicated `topic_title` operation whose own bounded
 * retry loop owns the title lifecycle.
 *
 * The handoff is durable, not best-effort: it enqueues through the public,
 * version-locked path so a cleared conversation is rejected rather than titled,
 * and if that enqueue fails it persists a pending `topic_title` operation row
 * (no worker job) that the 15s pending sweeper re-enqueues. The only outcomes
 * are therefore a live title operation or a legitimately cleared conversation —
 * never a silently dropped title.
 */
const handoffInlineTitle = async (
  db: LobeChatDatabase,
  operation: ConversationGenerationOperation,
  error: unknown,
) => {
  const topicId = operation.config.title?.topicId;
  if (!topicId) return;

  const titleConfig = {
    isWelcomeQuestion: operation.config.isWelcomeQuestion,
    locale: operation.config.locale,
    model: operation.config.model,
    provider: operation.config.provider,
    title: { force: operation.config.title?.force, topicId },
  };
  const input: ConversationGenerationEnqueueInput = {
    config: titleConfig,
    conversationVersion: operation.conversationVersion ?? undefined,
    expectedConversationVersion: operation.conversationVersion ?? undefined,
    idempotencyKey: `${operation.id}:title-handoff`,
    kind: 'topic_title',
    sessionId: operation.sessionId ?? undefined,
    threadId: operation.threadId ?? undefined,
    topicId,
  };

  try {
    // Public path: tool check + credential resolution + version-locked write.
    await new ConversationGenerationService(db, operation.userId).enqueue(input);
    return; // a durable topic_title operation now owns the title
  } catch (enqueueError) {
    // The conversation was cleared/advanced while the chat ran: the transcript
    // this title would summarize no longer belongs to a live conversation.
    if (enqueueError instanceof ConversationWriteRejectedError) return;

    // A generation already owns the title lane. That covers the title only if
    // it is itself a topic_title operation; verify before treating it as done.
    if (enqueueError instanceof TRPCError && enqueueError.code === 'CONFLICT') {
      const lane = buildConversationGenerationLane({
        kind: 'topic_title',
        sessionId: operation.sessionId,
        threadId: operation.threadId,
        topicId,
        userId: operation.userId,
      });
      const active = await new ConversationGenerationModel(db, operation.userId).findActiveByLane(
        lane,
      );
      if (active && active.kind === 'topic_title') return;
    }

    // Any other failure must not silently drop the guaranteed title. Persist a
    // pending operation row without a worker job; the pending sweeper
    // re-enqueues it, so the title survives this enqueue failure.
    try {
      await persistPendingTitleMarker(db, operation, topicId, titleConfig);
    } catch (markerError) {
      if (markerError instanceof ConversationWriteRejectedError) return;
      console.error('[conversation-generation] inline title handoff could not be made durable', {
        enqueueError: enqueueError instanceof Error ? enqueueError.message : String(enqueueError),
        error: error instanceof Error ? error.message : String(error),
        markerError: markerError instanceof Error ? markerError.message : String(markerError),
        operationId: operation.id,
        topicId,
      });
    }
  }
};

const executeChat = async (
  db: LobeChatDatabase,
  operation: ConversationGenerationOperation,
  options?: {
    onAssistantMessageId?: (id: string) => Promise<void>;
    runSignal?: AbortSignal;
    skipFinalize?: boolean;
  },
): Promise<ConversationExecutionOutcome> => {
  const model = new ConversationGenerationModel(db, operation.userId);
  const messageModel = new MessageModel(db, operation.userId);
  const version = await getConversationVersion(db, operation.userId);
  if (
    operation.conversationVersion !== undefined &&
    operation.conversationVersion !== null &&
    version !== operation.conversationVersion
  ) {
    const error = {
      message: 'Conversation history was cleared before generation finished.',
      type: 'ConversationCleared',
    };
    if (!options?.skipFinalize)
      await finalize(model, operation, 'interrupted', error, db, operation.assistantMessageId);
    else {
      await clearUnfinishedPlaceholders(db, operation.userId, [operation.assistantMessageId]);
      await annotateAssistantError(db, operation.userId, operation.assistantMessageId, error);
    }
    return {
      assistantMessageId: operation.assistantMessageId ?? undefined,
      error,
      status: 'interrupted',
    };
  }

  const messages = await loadScopedMessages(db, operation, {
    groupId: operation.groupId ?? undefined,
    sessionId: operation.sessionId ?? undefined,
    topicId: operation.topicId ?? undefined,
  });
  if (!operation.assistantMessageId) {
    throw new Error('Assistant message is missing for conversation generation');
  }
  let assistantId: string = operation.assistantMessageId;
  await ensureOwnedAssistantPlaceholder(db, operation, assistantId);

  const user = await UserModel.findById(db, operation.userId);
  const agent = operation.sessionId
    ? await new AgentModel(db, operation.userId).findBySessionId(operation.sessionId)
    : undefined;
  const runtimeState = await loadConversationRuntimeState(db, operation.userId);
  const runtimePayload = await resolveConversationRuntimePayload({
    db,
    fetchOnClient: operation.config.fetchOnClient,
    provider: operation.config.provider,
    userId: operation.userId,
  });
  const generalInstruction = await loadGeneralInstruction(db, operation.userId);

  const availableSkillIds = operation.config.activatedSkillIds ?? latestUserSkillIds(messages);
  let workingMessages = excludeOwnedAssistantMessages(messages, assistantId);
  if (operation.agentId) {
    workingMessages = filterMessagesForAgent(workingMessages, operation.agentId);
  }
  // R2: retrieval augmentation is in-memory only (never persisted), so capture
  // it so an overflow-recovery rebuild from fresh rows can reapply the SAME
  // retrieved context instead of silently answering without it.
  let ragAugmentation: { augmentedContent: string; baseContent: string; id: string } | undefined;
  if (operation.config.ragQuery) {
    await updateOperation(model, operation, { phase: 'retrieving' });
    const preRagMessages = workingMessages;
    workingMessages = await injectRag(db, operation, workingMessages);
    const augmented = workingMessages.find(
      (item, index) => item.content !== preRagMessages[index]?.content,
    );
    if (augmented) {
      ragAugmentation = {
        augmentedContent: augmented.content,
        baseContent: preRagMessages.find((item) => item.id === augmented.id)?.content ?? '',
        id: augmented.id,
      };
    }
  }

  const built = await buildConversationChatPayload({
    agentMemory: {
      dynamicMemory: agent?.assistantMemory || undefined,
      entryOrigins:
        (agent?.assistantMemoryMeta as AssistantMemoryMeta | undefined)?.entryOrigins ??
        undefined,
      fixedMemory: agent?.fixedMemory || undefined,
    },
    config: {
      ...operation.config,
      plugins: operation.config.plugins || agent?.plugins || undefined,
      systemRole: operation.config.systemRole || agent?.systemRole || undefined,
    },
    db,
    generalInstruction,
    groupMemberId: operation.groupId ? operation.agentId : undefined,
    historySummary: operation.config.historySummary,
    messages: workingMessages,
    profile: {
      email: user?.email,
      fullName: user?.fullName,
      nickname: user?.username,
      username: user?.username,
    },
    excludeTopicId: operation.topicId,
    runtimeState,
    savedSystemRole: agent?.systemRole,
    sessionId: operation.sessionId,
    userId: operation.userId,
  });

  const runtime = initModelRuntimeWithUserPayload(operation.config.provider, runtimePayload);
  const abortController = new AbortController();
  if (options?.runSignal?.aborted) {
    abortController.abort(options.runSignal.reason);
  } else {
    options?.runSignal?.addEventListener(
      'abort',
      () => abortController.abort(options.runSignal?.reason),
      { once: true },
    );
  }
  let lastFlush = Date.now();
  let lastChars = 0;
  let content = '';
  let reasoning: UIChatMessage['reasoning'] | undefined;

  /**
   * C1 worker-lane context-overflow self-healing: when the provider rejects
   * the request for window size, compact the settled history inline (same
   * planner core as `executeCompaction`) and rebuild the payload once. The
   * `contextOverflowRetried` config flag is persisted before compacting so a
   * crashing recovery cannot loop across Graphile attempts.
   *
   * Returns the rebuilt chat payload, or `undefined` when recovery is not
   * possible (already retried, non-regular topic, nothing compactable,
   * compaction invalidated/failed) and the caller should finalize as failed.
   */
  const attemptContextOverflowRecovery = async (): Promise<
    Awaited<ReturnType<typeof buildConversationChatPayload>>['payload'] | undefined
  > => {
    if (operation.config.contextOverflowRetried) return undefined;
    if (!operation.topicId || operation.groupId || operation.threadId) return undefined;

    const retriedConfig = { ...operation.config, contextOverflowRetried: true };
    try {
      await updateOperation(model, operation, { config: retriedConfig });
    } catch {
      // Ownership moved off this attempt — do not recover on a stale claim.
      return undefined;
    }
    operation.config = retriedConfig;

    const topic = await new TopicModel(db, operation.userId).findById(operation.topicId);
    const currentCursor = (topic?.metadata as ChatTopicMetadata | null)?.historySummaryLastMessageId;
    const currentSummary = topic?.historySummary || '';
    const afterCursor = getMessagesAfterHistorySummaryCursor(messages, currentCursor);
    // Longest settled prefix keeps the in-flight turn (latest user message and
    // its tool tail) out of the compaction candidates.
    const candidates = getSettledCompactionPrefixes(afterCursor).at(-1) ?? [];
    if (!candidates.length) {
      logGenerationDebugSafe('context_overflow_recovery_skipped', {
        model: operation.config.model,
        operationHash: hashGenerationDebugValue(operation.id),
        provider: operation.config.provider,
        reason: 'no_compactable_history',
      });
      return undefined;
    }

    // F6: summarize with the configured History Compress model (same selection
    // the browser compaction lane uses), not the chat model. The resumed chat
    // below keeps the original operation.config model/provider.
    const { model: summarizerModel, provider: summarizerProvider } =
      await loadHistoryCompressModel(db, operation.userId);
    // R5: carry the summarizer's effective context window from the runtime
    // model card (custom/unlisted cards included), exactly like the planned
    // compaction snapshot — otherwise batching sizes against the model-bank /
    // 128k fallback and overflows a small configured summarizer.
    const summarizerCard = runtimeState.enabledAiModels?.find(
      (item) => item.id === summarizerModel && item.providerId === summarizerProvider,
    );
    const expectedFingerprint = createStoredCompactionFingerprint({
      cursorId: currentCursor ?? undefined,
      messages: candidates,
      summary: currentSummary,
    });
    if (!expectedFingerprint) return undefined;
    const recoveryOperation: ConversationGenerationOperation = {
      ...operation,
      config: {
        ...operation.config,
        compaction: {
          candidateMessageIds: candidates.map(({ id }) => id),
          expectedCursorId: currentCursor ?? undefined,
          expectedFingerprint,
          expectedHistorySummary: currentSummary,
          summarizerContextWindow: summarizerCard?.contextWindowTokens ?? undefined,
          trigger: 'token_threshold',
        },
        historySummary: currentSummary,
        model: summarizerModel,
        provider: summarizerProvider,
      },
    };

    let result: Awaited<ReturnType<typeof runCompactionPlan>>;
    try {
      // runCompactionPlan is module-level and defined below; this closure only
      // runs after module evaluation, so the reference is TDZ-safe (same shape
      // as the finalize/execute* closures above).
      // eslint-disable-next-line @typescript-eslint/no-use-before-define
      result = await runCompactionPlan(db, recoveryOperation, { runSignal: abortController.signal });
    } catch (error) {
      logGenerationDebugSafe('context_overflow_recovery_skipped', {
        errorClass: error instanceof Error ? error.name : 'Error',
        operationHash: hashGenerationDebugValue(operation.id),
        reason: 'compaction_failed',
      });
      return undefined;
    }
    if (result.status === 'invalidated') {
      logGenerationDebugSafe('context_overflow_recovery_skipped', {
        operationHash: hashGenerationDebugValue(operation.id),
        reason: 'compaction_invalidated',
      });
      return undefined;
    }

    const nextConfig = {
      ...operation.config,
      historySummary: result.historySummary,
      historySummaryLastMessageId: result.compactedThroughMessageId,
    };
    try {
      await updateOperation(model, operation, { config: nextConfig });
    } catch {
      return undefined;
    }
    operation.config = nextConfig;

    // Reset the failed assistant row so the retry regenerates cleanly instead
    // of resuming into the persisted overflow error.
    await messageModel.update(assistantId, {
      content: LOADING_FLAT,
      error: null,
      reasoning: undefined,
    });
    content = '';
    reasoning = undefined;

    // F1: rebuild from the CURRENT persisted transcript, not the pre-send
    // `workingMessages` snapshot — the first model call may have executed
    // tools whose results must survive the retry (a stale rebuild could drop
    // a completed mutation and let the model repeat it). Mirrors the tool
    // continuation reload below; the agent row is re-read too so a memory-tool
    // write from this turn is reflected. Only the retry placeholder row is
    // excluded.
    const latest = await loadScopedMessages(db, operation, {
      groupId: operation.groupId ?? undefined,
      sessionId: operation.sessionId ?? undefined,
      topicId: operation.topicId ?? undefined,
    });
    const recoveryAgent = operation.sessionId
      ? await new AgentModel(db, operation.userId).findBySessionId(operation.sessionId)
      : agent;
    // R2: reapply the current turn's in-memory RAG augmentation (retrieval is
    // never persisted) so the retried request keeps the retrieved knowledge.
    // Only overlay onto the same base content — if the row was edited
    // mid-flight, the stale augmentation must not resurrect old text.
    let recoveryMessages = excludeOwnedAssistantMessages(latest, assistantId);
    if (ragAugmentation) {
      recoveryMessages = recoveryMessages.map((item) =>
        item.id === ragAugmentation.id && item.content === ragAugmentation.baseContent
          ? { ...item, content: ragAugmentation.augmentedContent }
          : item,
      );
    }
    const rebuilt = await buildConversationChatPayload({
      agentMemory: {
        dynamicMemory: recoveryAgent?.assistantMemory || undefined,
        entryOrigins:
          (recoveryAgent?.assistantMemoryMeta as AssistantMemoryMeta | undefined)
            ?.entryOrigins ?? undefined,
        fixedMemory: recoveryAgent?.fixedMemory || undefined,
      },
      config: {
        ...operation.config,
        plugins: operation.config.plugins || recoveryAgent?.plugins || undefined,
        systemRole: operation.config.systemRole || recoveryAgent?.systemRole || undefined,
      },
      db,
      generalInstruction,
      groupMemberId: operation.groupId ? operation.agentId : undefined,
      messages: recoveryMessages,
      profile: {
        email: user?.email,
        fullName: user?.fullName,
        nickname: user?.username,
        username: user?.username,
      },
      excludeTopicId: operation.topicId,
      runtimeState,
      savedSystemRole: recoveryAgent?.systemRole,
      sessionId: operation.sessionId,
      userId: operation.userId,
    });
    logGenerationDebugSafe('context_overflow_retry', {
      candidateCount: candidates.length,
      lane: 'worker',
      model: operation.config.model,
      operationHash: hashGenerationDebugValue(operation.id),
      provider: operation.config.provider,
    });
    return rebuilt.payload;
  };

  const flush = async (force = false) => {
    if (
      !force &&
      Date.now() - lastFlush < CONVERSATION_GENERATION_CHECKPOINT_MS &&
      content.length - lastChars < CONVERSATION_GENERATION_CHECKPOINT_CHARS
    ) {
      return;
    }
    const stopReason = await shouldStopGeneration(db, model, operation, abortController.signal);
    if (stopReason) {
      abortController.abort(stopReason);
      throw new Error(`Conversation generation stopped: ${stopReason}`);
    }
    lastFlush = Date.now();
    lastChars = content.length;
    if ((content || reasoning) && operation.phase !== 'model') {
      await updateOperation(model, operation, { phase: 'model' });
      operation.phase = 'model';
    }
    await messageModel.update(assistantId, {
      content: content || LOADING_FLAT,
      reasoning: reasoning ?? undefined,
    });
    await emit(model, operation, 'snapshot', {
      assistantMessageId: assistantId,
      content,
      phase: 'model',
      reasoning,
    });
  };

  const cancelWatcher = setInterval(() => {
    void shouldStopGeneration(db, model, operation, abortController.signal)
      .then((stopReason) => {
        if (stopReason) abortController.abort(stopReason);
      })
      .catch((error) => {
        console.warn('[conversation-generation] stop watcher failed', {
          error: error instanceof Error ? error.message : String(error),
          operationId: operation.id,
        });
      });
  }, 500);
  cancelWatcher.unref?.();

  try {
    let remainingTurns = CONVERSATION_GENERATION_MAX_TOOL_TURNS;
    let currentPayload = built.payload;
    let nextToolCache: ToolCacheDebugMetadata | undefined;
    let toolDiagnosticSequence = 0;
    let waitingForUser = false;
    let chatStopReason: ConversationGenerationChatStopReason | undefined;
    let tokenCalibrationObserved = false;
    let identicalToolCallCount = 0;
    let lastToolBatchKey: string | undefined;
    let scheduleToolPause = false;
    let generatedFileLinks = generatedFileLinksFromMessages(messages);

    for (;;) {
      const stopReason = await shouldStopGeneration(db, model, operation, abortController.signal);
      if (stopReason) {
        return finishChatStop(db, model, operation, assistantId, stopReason, options?.skipFinalize);
      }

      const currentAssistant = (await messageModel.findById(assistantId)) as
        UIChatMessage | undefined;
      const resumeAction = resolveChatResumeAction(currentAssistant);
      const resumedToolPause = readConversationToolPause(
        currentAssistant?.metadata as Record<string, unknown> | null | undefined,
      );
      if (resumedToolPause) {
        scheduleToolPause = true;
        chatStopReason = resumedToolPause;
        currentPayload = withToolPausePayload(currentPayload);
      }
      if (resumeAction === 'complete') break;

      let tools: ChatToolPayload[] = Array.isArray(currentAssistant?.tools)
        ? (currentAssistant.tools as ChatToolPayload[])
        : [];

      if (resumeAction === 'generate') {
        if (operation.phase !== 'planning') {
          await emitPlanningPhase(model, operation, assistantId);
        }
        if (currentAssistant?.content && currentAssistant.content !== LOADING_FLAT) {
          content = '';
          reasoning = undefined;
          await messageModel.update(assistantId, { content: LOADING_FLAT, reasoning: undefined });
        }
        const modelCallStartedAt = Date.now();
        const response = await runtime.chat(
          currentPayload as any,
          createConversationRuntimeChatOptions({
            payload: currentPayload as ConversationRuntimeChatOptionsInput['payload'],
            provider: runtimePayload.runtimeProvider,
            sessionId: operation.sessionId,
            signal: abortController.signal,
            topicId: operation.topicId,
            toolCache: nextToolCache,
            userId: operation.userId,
          }),
        );
        const result = await consumeProtocolResponse(response, {
          onReasoning: async (_delta, next) => {
            reasoning = next;
            await flush();
          },
          onText: async (_delta, next) => {
            content = next;
            await flush();
          },
          signal: abortController.signal,
        });
        const generationMetadata = mergeAssistantGenerationMetadata(
          result.usage,
          result.performance,
          Date.now() - modelCallStartedAt,
        );

        const postStreamStopReason = await shouldStopGeneration(
          db,
          model,
          operation,
          abortController.signal,
        );
        if (
          !tokenCalibrationObserved &&
          result.usage?.totalInputTokens &&
          operation.config.uncalibratedInputTokens &&
          operation.userId
        ) {
          tokenCalibrationObserved = true;
          void new TokenEstimationService(db, operation.userId)
            .observe({
              actualInputTokens: result.usage.totalInputTokens,
              eligible: operation.config.tokenEstimateEligible === true,
              model: operation.config.model,
              provider: operation.config.provider,
              uncalibratedInputTokens: operation.config.uncalibratedInputTokens,
            })
            .catch(() => undefined);
        }

        if (postStreamStopReason) {
          return finishChatStop(
            db,
            model,
            operation,
            assistantId,
            postStreamStopReason,
            options?.skipFinalize,
          );
        }

        if (result.error) {
          // C1: overflow self-healing — compact once and retry the model call
          // with the reclaimed window before giving up on the turn.
          if (isContextLengthOverflowError(result.error)) {
            const recoveredPayload = await attemptContextOverflowRecovery();
            if (recoveredPayload) {
              currentPayload = scheduleToolPause
                ? withToolPausePayload(recoveredPayload)
                : recoveredPayload;
              continue;
            }
          }
          await messageModel.update(assistantId, {
            content: result.content || content,
            error: result.error as any,
            reasoning: result.reasoning ?? undefined,
          });
          if (!options?.skipFinalize)
            await finalize(model, operation, 'failed', result.error, db, assistantId);
          return { assistantMessageId: assistantId, error: result.error, status: 'failed' };
        }

        content = result.content;
        if (content && generatedFileLinks.length > 0) {
          content = rewriteGeneratedFileLinks(content, generatedFileLinks, process.env.APP_URL);
        }
        reasoning = result.reasoning;
        await flush(true);
        if (result.grounding || generationMetadata) {
          await messageModel.update(assistantId, {
            content,
            reasoning: reasoning ?? undefined,
            ...(result.grounding ? { search: result.grounding as any } : {}),
            // Flatten ModelUsage + ModelPerformance onto MessageMetadata
            // (same as browser generateAIChat onFinish). Nested `{ usage }`
            // is unread by the token popover and per-bubble Usage extras.
            ...(generationMetadata
              ? {
                  metadata: {
                    ...currentAssistant?.metadata,
                    ...generationMetadata,
                  },
                }
              : {}),
          });
        }

        if (
          isEmptyCompletionAtContextCeiling({
            content,
            contextWindowTokens: getListedModelContextWindowTokens(
              operation.config.model,
              operation.config.provider,
            ),
            reasoning,
            toolCalls: result.toolCalls,
            usage: result.usage,
          })
        ) {
          // C1: an empty completion at the window ceiling is an overflow
          // signature — compact once and retry before failing the turn.
          const recoveredPayload = await attemptContextOverflowRecovery();
          if (recoveredPayload) {
            currentPayload = scheduleToolPause
              ? withToolPausePayload(recoveredPayload)
              : recoveredPayload;
            continue;
          }
          const error = createEmptyCompletionAtContextCeilingError({
            contextWindowTokens: getListedModelContextWindowTokens(
              operation.config.model,
              operation.config.provider,
            ),
            totalInputTokens: result.usage?.totalInputTokens,
            totalOutputTokens: result.usage?.totalOutputTokens ?? 0,
          });
          await messageModel.update(assistantId, {
            content: content || '',
            error: error as any,
            reasoning: reasoning ?? undefined,
            ...(generationMetadata
              ? {
                  metadata: {
                    ...currentAssistant?.metadata,
                    ...generationMetadata,
                  },
                }
              : {}),
          });
          if (!options?.skipFinalize)
            await finalize(model, operation, 'failed', error, db, assistantId);
          return { assistantMessageId: assistantId, error, status: 'failed' };
        }

        if (scheduleToolPause) {
          await messageModel.updateMetadata(assistantId, {
            [CONVERSATION_GENERATION_TURN_COMPLETE]: true,
          });
          break;
        }

        if (!result.toolCalls?.length) {
          await messageModel.updateMetadata(assistantId, {
            [CONVERSATION_GENERATION_TURN_COMPLETE]: true,
          });
          chatStopReason = 'model_stop';
          break;
        }

        tools = result.toolCalls.map((item) => ({
          apiName: item.function?.name?.split('____')[1] || item.function?.name,
          arguments: item.function?.arguments,
          id: item.id,
          identifier: item.function?.name?.split('____')[0] || item.function?.name,
          type:
            isConversationTool(item.function?.name?.split('____')[0]) ||
            isSandboxToolIdentifier(item.function?.name?.split('____')[0]) ||
            item.function?.name?.startsWith(SkillLoaderManifest.identifier + '____') ||
            item.function?.name?.startsWith(TopicHistoryIdentifier + '____')
              ? 'builtin'
              : 'default',
        })) as ChatToolPayload[];
        await messageModel.update(assistantId, {
          content,
          reasoning: reasoning ?? undefined,
          tools,
        });
      }

      if (scheduleToolPause) {
        await messageModel.updateMetadata(assistantId, {
          [CONVERSATION_GENERATION_TURN_COMPLETE]: true,
        });
        break;
      }

      if (!tools.length) {
        chatStopReason = 'model_stop';
        break;
      }

      await updateOperation(model, operation, { phase: 'tools' });
      await emit(model, operation, 'snapshot', {
        assistantMessageId: assistantId,
        phase: 'tools',
      });

      const assistantMessage = ((await messageModel.findById(assistantId)) ||
        currentAssistant) as UIChatMessage;
      let shouldContinue = true;
      toolDiagnosticSequence += 1;
      const toolBatch = createConversationToolBatchCorrelation(
        tools.map((tool) => tool.id),
        toolDiagnosticSequence,
        operation.sessionId || operation.groupId,
      );
      reportConversationToolBatch(toolBatch, 'started');
      let toolResultCount = 0;
      let toolFailureCount = 0;
      try {
        for (const tool of tools) {
          const toolStopReason = await shouldStopGeneration(
            db,
            model,
            operation,
            abortController.signal,
          );
          if (toolStopReason) {
            return finishChatStop(
              db,
              model,
              operation,
              assistantId,
              toolStopReason,
              options?.skipFinalize,
            );
          }

          const isHttpMcp = await resolveConversationToolHttpMcp({
            db,
            payload: tool,
            userId: operation.userId,
          });
          let invocation: Awaited<ReturnType<typeof executeConversationToolStep>> | undefined;
          try {
            invocation = await executeConversationToolStep({
              assistantMessage: { ...assistantMessage, tools } as UIChatMessage,
              attempt: operation.attempt,
              config:
                tool.identifier === TopicHistoryIdentifier ||
                tool.identifier === KnowledgeIdentifier ||
                tool.identifier === SkillLoaderManifest.identifier
                  ? {
                      ...operation.config,
                      ...(!operation.topicId && tool.identifier === SkillLoaderManifest.identifier
                        ? { activatedSkillIds: availableSkillIds }
                        : {}),
                      plugins: operation.config.plugins ?? agent?.plugins ?? undefined,
                    }
                  : operation.config,
              db,
              debugSpanId: operation.config.debugSpanId,
              onPrepared: async ({ messageId }) => {
                await emit(model, operation, 'snapshot', {
                  assistantMessageId: assistantId,
                  messageId,
                  phase: 'tools',
                });
              },
              operationId: operation.id,
              payload: tool,
              signal: abortController.signal,
              userId: operation.userId,
            });
            if (invocation.success) toolResultCount += 1;
            else toolFailureCount += 1;
            reportConversationToolCompletion({
              correlation: toolBatch,
              identifier: tool.identifier,
              isHttpMcp: invocation.isHttpMcp,
              outcome: invocation.success ? 'completed' : 'failed',
              toolCallId: tool.id,
            });
            if (isSandboxToolIdentifier(tool.identifier)) {
              generatedFileLinks = mergeGeneratedFileLinks(
                generatedFileLinks,
                readGeneratedFileLinks(invocation.content),
              );
            }
          } catch (error) {
            toolFailureCount += 1;
            reportConversationToolCompletion({
              correlation: toolBatch,
              identifier: tool.identifier,
              isHttpMcp,
              outcome: 'failed',
              toolCallId: tool.id,
            });
            throw error;
          }
          if (!invocation.messageId) {
            const existing = await messageModel.findToolMessageByCall(assistantId, tool.id);
            if (!existing) {
              await messageModel.create({
                content: invocation.content,
                groupId: operation.groupId ?? undefined,
                metadata: invocation.metadata,
                parentId: assistantId,
                plugin: tool,
                role: 'tool',
                sessionId: toPersistedConversationMessageSessionId(
                  operation.sessionId,
                  operation.groupId,
                ),
                threadId: operation.threadId ?? undefined,
                tool_call_id: tool.id,
                topicId: operation.topicId ?? undefined,
              });
            }
          }
          if (
            !invocation.shouldContinue &&
            invocation.success &&
            (isConversationTool(tool.identifier) || tool.identifier === SkillLoaderManifest.identifier)
          ) {
            waitingForUser = true;
          }
          shouldContinue = shouldContinue && invocation.shouldContinue;
        }
      } finally {
        const settledBatch = {
          ...toolBatch,
          failureCount: toolFailureCount,
          resultCount: toolResultCount,
        };
        reportConversationToolBatch(settledBatch, 'settled');
        nextToolCache = toConversationToolCacheMetadata(settledBatch);
      }

      // A question or proposal must wait even on the last allowed tool turn.
      if (waitingForUser) {
        chatStopReason = 'tool_shouldContinue_false';
        break;
      }

      const batchKey = canonicalToolBatchKey(tools);
      if (batchKey === lastToolBatchKey) identicalToolCallCount += 1;
      else {
        lastToolBatchKey = batchKey;
        identicalToolCallCount = 1;
      }

      remainingTurns -= 1;
      const loopStopReason = resolveToolLoopStopReason(
        remainingTurns,
        shouldContinue,
        identicalToolCallCount,
      );
      if (loopStopReason === 'tool_cap' || loopStopReason === 'tool_stall') {
        chatStopReason = loopStopReason;
        if (loopStopReason === 'tool_cap') {
          await messageModel.updateMetadata(assistantId, {
            [CONVERSATION_GENERATION_STOP_REASON]: 'tool_cap',
          });
          await emit(model, operation, 'snapshot', {
            assistantMessageId: assistantId,
            phase: 'tools',
            stopReason: 'tool_cap',
          });
        }
        scheduleToolPause = true;
      } else if (loopStopReason) {
        chatStopReason = loopStopReason;
        // A terminal tool batch can be the whole reply. Questions and approvals exit above.
        await messageModel.updateMetadata(assistantId, {
          [CONVERSATION_GENERATION_TURN_COMPLETE]: true,
        });
        break;
      }

      const previousAssistantId = assistantId;
      const nextAssistantId = idGenerator('messages', 14);
      try {
        await createAssistantMessageAndAssign({
          assignment: options?.skipFinalize ? 'supervisorChild' : 'assistantMessageId',
          db,
          id: nextAssistantId,
          operation,
          params: {
            agentId: operation.agentId ?? undefined,
            content: LOADING_FLAT,
            fromModel: operation.config.model,
            fromProvider: operation.config.provider,
            groupId: operation.groupId ?? undefined,
            parentId: previousAssistantId,
            role: 'assistant',
            sessionId: toPersistedConversationMessageSessionId(
              operation.sessionId,
              operation.groupId,
            ),
            threadId: operation.threadId ?? undefined,
            topicId: operation.topicId ?? undefined,
            ...(scheduleToolPause && chatStopReason
              ? {
                  metadata: {
                    [CONVERSATION_GENERATION_TOOL_PAUSE]: chatStopReason,
                  } as UIChatMessage['metadata'],
                }
              : {}),
          },
        });
        assistantId = nextAssistantId;
        operation.assistantMessageId = nextAssistantId;
        await options?.onAssistantMessageId?.(nextAssistantId);
      } catch (error) {
        await clearUnfinishedPlaceholders(db, operation.userId, [nextAssistantId]);
        if (!options?.skipFinalize) {
          try {
            await updateOperation(model, operation, { assistantMessageId: previousAssistantId });
            operation.assistantMessageId = previousAssistantId;
          } catch {
            // Ownership may already have moved off this attempt.
          }
        }
        throw error;
      }
      await emitPlanningPhase(model, operation, assistantId);

      const latest = await loadScopedMessages(db, operation, {
        groupId: operation.groupId ?? undefined,
        sessionId: operation.sessionId ?? undefined,
        topicId: operation.topicId ?? undefined,
      });
      const continuedAgent = operation.sessionId
        ? await new AgentModel(db, operation.userId).findBySessionId(operation.sessionId)
        : agent;
      // R2: keep the current turn's in-memory RAG augmentation on the reloaded
      // rows too — the first model call saw the augmented content, so sending
      // the raw row here would both drop the knowledge and rewrite the wire
      // prefix the provider already billed.
      let continuedMessages = excludeOwnedAssistantMessages(latest, assistantId);
      if (ragAugmentation) {
        continuedMessages = continuedMessages.map((item) =>
          item.id === ragAugmentation.id && item.content === ragAugmentation.baseContent
            ? { ...item, content: ragAugmentation.augmentedContent }
            : item,
        );
      }
      const continued = await buildConversationChatPayload({
        agentMemory: {
          dynamicMemory: continuedAgent?.assistantMemory || undefined,
          entryOrigins:
            (continuedAgent?.assistantMemoryMeta as AssistantMemoryMeta | undefined)
              ?.entryOrigins ?? undefined,
          fixedMemory: continuedAgent?.fixedMemory || undefined,
        },
        config: {
          ...operation.config,
          plugins: operation.config.plugins || agent?.plugins || undefined,
          systemRole: operation.config.systemRole || agent?.systemRole || undefined,
        },
        db,
        generalInstruction,
        excludeTopicId: operation.topicId,
        groupMemberId: operation.groupId ? operation.agentId : undefined,
        messages: continuedMessages,
        runtimeState,
        savedSystemRole: continuedAgent?.systemRole,
        sessionId: operation.sessionId,
        userId: operation.userId,
      });
      currentPayload = scheduleToolPause
        ? withToolPausePayload(continued.payload)
        : continued.payload;
      content = '';
      reasoning = undefined;
    }

    const latest = await messageModel.findById(assistantId);
    if (!latest) {
      throw new Error('Assistant message is missing after generation.');
    }
    if (latest.content === LOADING_FLAT) {
      await messageModel.update(assistantId, { content: content || '' });
    }

    if (operation.config.title?.topicId) {
      const titleStopReason = await shouldStopGeneration(
        db,
        model,
        operation,
        abortController.signal,
      );
      if (!titleStopReason) {
        try {
          await executeTitle(db, operation, {
            runSignal: abortController.signal,
            skipFinalize: true,
          });
        } catch (titleError) {
          const stillActive = await shouldStopGeneration(
            db,
            model,
            operation,
            abortController.signal,
          );
          if (!stillActive) await handoffInlineTitle(db, operation, titleError);
        }
      }
    }

    const finalStopReason = await shouldStopGeneration(
      db,
      model,
      operation,
      abortController.signal,
    );
    if (finalStopReason) {
      return finishChatStop(
        db,
        model,
        operation,
        assistantId,
        finalStopReason,
        options?.skipFinalize,
      );
    }

    if (!options?.skipFinalize) {
      const finish = (database: LobeChatDatabase | Transaction) =>
        finalize(model, operation, 'succeeded', undefined, database, undefined, undefined, {
          stopReason: chatStopReason,
        });
      if (operation.groupId || waitingForUser) {
        await finish(db);
      } else {
        await new ConversationQueueService(db, operation.userId).finishReply(operation, finish);
      }
    }
    return {
      assistantMessageId: assistantId,
      status: 'succeeded',
      ...(waitingForUser && { waitingForUser }),
    };
  } finally {
    clearInterval(cancelWatcher);
  }
};

const executeImageRetry = async (
  db: LobeChatDatabase,
  operation: ConversationGenerationOperation,
  options?: { runSignal?: AbortSignal },
): Promise<ConversationExecutionOutcome> => {
  const model = new ConversationGenerationModel(db, operation.userId);
  const retry = operation.config.imageRetry;
  if (!retry) {
    throw new Error('Image retry is missing its tool message correlation.');
  }
  const abortController = new AbortController();
  const forwardRunAbort = () => abortController.abort(options?.runSignal?.reason);
  if (options?.runSignal?.aborted) forwardRunAbort();
  else options?.runSignal?.addEventListener('abort', forwardRunAbort, { once: true });

  const cancelWatcher = setInterval(() => {
    void shouldStopGeneration(db, model, operation, abortController.signal)
      .then((stopReason) => {
        if (stopReason) abortController.abort(stopReason);
      })
      .catch((error) => {
        console.warn('[conversation-generation] image retry stop watcher failed', {
          error: error instanceof Error ? error.message : String(error),
          operationId: operation.id,
        });
      });
  }, 500);
  cancelWatcher.unref?.();

  try {
    const initialStopReason = await shouldStopGeneration(
      db,
      model,
      operation,
      abortController.signal,
    );
    if (initialStopReason) {
      await finalizeIfStopped(model, operation, initialStopReason, db);
      return { assistantMessageId: operation.assistantMessageId ?? undefined, status: 'cancelled' };
    }

    const messageModel = new MessageModel(db, operation.userId);
    const message = await messageModel.findById(retry.messageId);
    if (!message || message.role !== 'tool' || !message.metadata?.chatImage) {
      throw new Error('The image tool message to retry was not found.');
    }
    const assistantMessage = message.parentId
      ? await messageModel.findById(message.parentId)
      : undefined;
    if (!assistantMessage) throw new Error('The image retry assistant message was not found.');

    await updateOperation(model, operation, { phase: 'tools' });
    const result = await executeConversationToolStep({
      assistantMessage: assistantMessage as unknown as UIChatMessage,
      attempt: operation.attempt,
      config: operation.config,
      db,
      debugSpanId: operation.config.debugSpanId,
      onPrepared: async ({ messageId }) => {
        await emit(model, operation, 'snapshot', {
          messageId,
          phase: 'tools',
        });
      },
      operationId: operation.id,
      payload: {
        apiName: 'text2image',
        arguments: '{}',
        id: retry.toolCallId,
        identifier: DalleManifest.identifier,
        type: 'default',
      },
      signal: abortController.signal,
      userId: operation.userId,
    });
    const stopReason = await shouldStopGeneration(db, model, operation, abortController.signal);
    if (stopReason || !result.shouldContinue) {
      const reason = stopReason || 'cancelled';
      await finalizeIfStopped(model, operation, reason, db);
      return { assistantMessageId: assistantMessage.id, status: 'cancelled' };
    }
    const finish = (database: LobeChatDatabase | Transaction) =>
      finalize(model, operation, 'succeeded', undefined, database);
    if (operation.groupId || !result.success) await finish(db);
    else await new ConversationQueueService(db, operation.userId).finishReply(operation, finish);
    return { assistantMessageId: assistantMessage.id, status: 'succeeded' };
  } finally {
    clearInterval(cancelWatcher);
    options?.runSignal?.removeEventListener('abort', forwardRunAbort);
  }
};

const injectRag = async (
  db: LobeChatDatabase,
  operation: ConversationGenerationOperation,
  messages: UIChatMessage[],
) => {
  const query = operation.config.ragQuery;
  if (!query) return messages;
  const diagnosticId = isKnowledgeDebugEnabled() ? createKnowledgeDiagnosticId() : undefined;
  return runWithKnowledgeDebugOperation(
    {
      diagnosticId,
      operation: 'conversation_retrieval',
      runtime: 'worker',
      transport: 'graphile',
    },
    async () => {
      const startedAt = Date.now();
      const messageId =
        operation.userMessageId || [...messages].reverse().find((item) => item.role === 'user')?.id;
      if (!messageId) return messages;
      logKnowledgeDebugSafe('retrieval_started', {
        directFileCount: 0,
        knowledgeBaseCount: 0,
        phase: 'retrieval',
        queryCharacters: query.length,
        queryRewritten: false,
      });
      try {
        const scope = await messageScope(
          db,
          operation.userId,
          messageId,
          operation.agentId ?? undefined,
        );
        if (!scope.automatic || !scope.notebooks.length) return messages;
        const resolved = await resolveRagEmbeddingConfig(db, operation.userId);
        if (!resolved.config || !resolved.fingerprint) return messages;
        const embeddings = await new RagEmbeddingService(resolved.config).embed(query, 'query');
        const { chunks, stats } = await retrieveKnowledge(
          db,
          operation.userId,
          scope,
          embeddings[0],
          resolved.fingerprint,
          query,
        );
        logKnowledgeDebugSafe('vector_search_settled', {
          ...stats,
          outcome: 'completed',
          phase: 'vector_search',
        });
        logKnowledgeDebugSafe('retrieval_settled', {
          durationMs: Date.now() - startedAt,
          outcome: 'completed',
          phase: 'retrieval',
          selectedCount: stats.selectedCount,
        });
        if (!Array.isArray(chunks) || chunks.length === 0) return messages;
        const lastUser = [...messages].reverse().find((item) => item.role === 'user');
        if (!lastUser) return messages;
        if (operation.assistantMessageId) {
          const messagesModel = new MessageModel(db, operation.userId);
          const embeddingsId = await new EmbeddingModel(db, operation.userId).create({
            embeddings: embeddings[0],
            model: resolved.fingerprint,
          });
          const saved = await messagesModel.replaceMessageQuery({
            embeddingsId,
            messageId,
            rewriteQuery: query,
            userQuery: query,
          });
          await messagesModel.updateMessageRAG(operation.assistantMessageId, {
            ragQueryId: saved.id,
            fileChunks: chunks.map((c) => ({ id: c.id, similarity: c.similarity })),
          });
        }
        const prompt = knowledgeBaseQAPrompts({
          chunks,
          userQuery: lastUser.content,
        });
        if (!prompt) return messages;
        logKnowledgeDebugSafe('prompt_injection_reported', {
          chunkCount: chunks.length,
          outcome: 'completed',
          phase: 'client_prompt_preparation',
        });
        return messages.map((item) =>
          item.id === lastUser.id
            ? { ...item, content: `${item.content}\n\n${prompt}`.trim() }
            : item,
        );
      } catch (error) {
        logKnowledgeDebugSafe('retrieval_settled', {
          ...describeKnowledgeDebugError(error),
          durationMs: Date.now() - startedAt,
          failurePhase: 'retrieval',
          outcome: 'failed',
          phase: 'retrieval',
        });
        return messages;
      }
    },
  );
};

type CompletionContext = Pick<
  ConversationGenerationOperation,
  'config' | 'sessionId' | 'topicId' | 'userId'
>;

const runSimpleCompletion = async (
  db: LobeChatDatabase,
  operation: CompletionContext,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
) => {
  const runtimePayload = await resolveConversationRuntimePayload({
    db,
    provider: operation.config.provider,
    userId: operation.userId,
  });
  const runtime = initModelRuntimeWithUserPayload(operation.config.provider, runtimePayload);
  const sampling = buildSimpleCompletionSampling({
    model: operation.config.model,
    provider: operation.config.provider,
    summaryMaxTokens: typeof payload.max_tokens === 'number' ? payload.max_tokens : undefined,
  });
  const chatPayload = {
    ...payload,
    ...sampling,
    model: operation.config.model,
    stream: true,
  };
  const response = await runtime.chat(
    chatPayload as any,
    createConversationRuntimeChatOptions({
      payload: chatPayload,
      provider: runtimePayload.runtimeProvider,
      sessionId: operation.sessionId,
      signal,
      topicId: operation.topicId,
      userId: operation.userId,
    }),
  );
  const result = await consumeProtocolResponse(response);
  if (result.error) {
    throw new UpstreamCompletionError(result.error);
  }
  return {
    content: result.content.trim(),
    reasoningChars: result.reasoning?.content?.length ?? 0,
  };
};

const executeTitle = async (
  db: LobeChatDatabase,
  operation: ConversationGenerationOperation,
  options?: { runSignal?: AbortSignal; skipFinalize?: boolean },
) => {
  const model = new ConversationGenerationModel(db, operation.userId);
  const topicId =
    operation.config.title?.topicId ||
    (operation.kind === 'topic_title' ? operation.topicId : undefined);
  if (!topicId) {
    await finalizeUnlessStopped(db, model, operation, options?.runSignal, options?.skipFinalize);
    return;
  }
  const topicModel = new TopicModel(db, operation.userId);
  const topic = await topicModel.findById(topicId);
  if (
    !shouldGenerateConversationTitle({
      force: operation.config.title?.force,
      isWelcomeQuestion: operation.config.isWelcomeQuestion,
      title: topic?.title,
    })
  ) {
    await finalizeUnlessStopped(db, model, operation, options?.runSignal, options?.skipFinalize);
    return;
  }
  const stopBefore = await shouldStopGeneration(db, model, operation, options?.runSignal);
  if (stopBefore) {
    if (!options?.skipFinalize) await finalizeIfStopped(model, operation, stopBefore, db);
    return;
  }
  await updateOperation(model, operation, { phase: 'title' });
  const messages = await loadScopedMessages(db, operation, {
    groupId: operation.groupId ?? undefined,
    sessionId: operation.sessionId ?? undefined,
    topicId,
  });
  // Without scoped messages the summary prompt degrades to an empty user message,
  // which strict providers reject with a 400 ("content must not be empty"). This
  // usually means the title operation raced ahead of message-to-topic binding.
  // Throw so the catch path can markForRetry with ChatHub backoff (seconds)
  // instead of Graphile's default 20–50ms retry. The worker job is re-queued
  // with run_at, so Graphile does not own the delay.
  const hasTranscript = messages.some(
    (message) => typeof message.content === 'string' && message.content.trim().length > 0,
  );
  if (!hasTranscript) {
    throw new TitleTranscriptEmptyError();
  }
  const payload = chainSummaryTitle(messages, operation.config.locale || 'en-US');
  const { content: title } = await runSimpleCompletion(db, operation, payload, options?.runSignal);
  const stopAfter = await shouldStopGeneration(db, model, operation, options?.runSignal);
  if (stopAfter) {
    if (!options?.skipFinalize) await finalizeIfStopped(model, operation, stopAfter, db);
    return;
  }
  if (title) {
    await topicModel.update(topicId, { title: title.slice(0, 120) });
    await emit(model, operation, 'snapshot', { title, topicId });
  }
  await finalizeUnlessStopped(db, model, operation, options?.runSignal, options?.skipFinalize);
};

const executeTranslation = async (
  db: LobeChatDatabase,
  operation: ConversationGenerationOperation,
  options?: { runSignal?: AbortSignal },
) => {
  const model = new ConversationGenerationModel(db, operation.userId);
  const translation = operation.config.translation;
  if (!translation) {
    await finalize(
      model,
      operation,
      'failed',
      {
        message: 'Translation target is missing.',
        type: 'InvalidOperation',
      },
      db,
    );
    return;
  }
  await updateOperation(model, operation, { phase: 'translating' });
  const messageModel = new MessageModel(db, operation.userId);
  const message = await messageModel.findById(translation.messageId);
  if (!message?.content) {
    await finalize(
      model,
      operation,
      'failed',
      {
        message: 'Source message was not found.',
        type: 'InvalidOperation',
      },
      db,
    );
    return;
  }
  const from =
    translation.from ||
    (await runSimpleCompletion(db, operation, chainLangDetect(message.content), options?.runSignal))
      .content;
  const { content } = await runSimpleCompletion(
    db,
    operation,
    chainTranslate(message.content, translation.to),
    options?.runSignal,
  );
  const stopReason = await shouldStopGeneration(db, model, operation, options?.runSignal);
  if (stopReason) {
    await finalizeIfStopped(model, operation, stopReason, db);
    return;
  }
  await messageModel.updateTranslate(translation.messageId, {
    content,
    from,
    to: translation.to,
  });
  await emit(model, operation, 'snapshot', {
    messageId: translation.messageId,
    translate: { content, from, to: translation.to },
  });
  await finalizeUnlessStopped(db, model, operation, options?.runSignal);
};

const executeTts = async (
  db: LobeChatDatabase,
  operation: ConversationGenerationOperation,
  options?: { runSignal?: AbortSignal },
) => {
  const model = new ConversationGenerationModel(db, operation.userId);
  const tts = operation.config.tts;
  if (!tts) {
    await finalize(
      model,
      operation,
      'failed',
      {
        message: 'TTS target is missing.',
        type: 'InvalidOperation',
      },
      db,
    );
    return;
  }
  await updateOperation(model, operation, { phase: 'synthesizing' });
  const messageModel = new MessageModel(db, operation.userId);
  await messageModel.updateTTS(tts.messageId, {
    contentMd5: tts.messageId,
    voice: tts.voice,
  });
  await emit(model, operation, 'snapshot', { messageId: tts.messageId, tts });
  await finalizeUnlessStopped(db, model, operation, options?.runSignal);
};

const summarizeCompactionBatches = async (
  db: LobeChatDatabase,
  operation: CompletionContext,
  candidateMessages: UIChatMessage[],
  options: { preSend?: boolean; runSignal?: AbortSignal; summarizerContextWindow?: number },
) => {
  options.runSignal?.throwIfAborted();
  let historySummary = operation.config.historySummary || '';
  const summaryMaxTokens = getContextCompactionMaxSummaryTokens(
    operation.config.chatConfig?.assistanceLevel,
  );
  const summarizerWindow =
    parseCompactionSummarizerContextWindow(options.summarizerContextWindow) ??
    getCompactionSummarizerContextWindow(operation.config.model, operation.config.provider);
  const summarizerBudget = getCompactionSummarizerInputBudget(summarizerWindow, summaryMaxTokens);
  const batches = await splitCompactionBatches(
    candidateMessages,
    CONTEXT_COMPACTION_MAX_BATCH_MESSAGES,
    {
      previousSummary: historySummary || undefined,
      summarizerContextWindow: summarizerWindow,
      summaryMaxTokens,
    },
  );
  const selected = options.preSend ? batches.slice(0, MAX_PRE_SEND_BATCHES) : batches;
  let messageCountIncluded = 0;
  for (const batch of selected) {
    options.runSignal?.throwIfAborted();
    messageCountIncluded += batch.length;
    const estimatedTokens = await countCompactionPromptTokens(
      batch,
      historySummary || undefined,
      summaryMaxTokens,
    );
    options.runSignal?.throwIfAborted();
    if (estimatedTokens > summarizerBudget) {
      // Soft-skip oversized complete turns so the cursor can advance past
      // tool/code dumps that will never fit History Compress.
      historySummary = buildOversizedCompactionTurnStub(batch, historySummary || undefined);
      continue;
    }
    // C4: bound each summarizer completion; a deadline maps to a fail-once
    // error (no Graphile retry), while a worker-fence abort stays an abort.
    const summarizerTimeout = createCompactionSummarizerTimeoutSignal(options.runSignal);
    let completion: Awaited<ReturnType<typeof runSimpleCompletion>>;
    try {
      completion = await runSimpleCompletion(
        db,
        operation,
        {
          ...chainSummaryHistory(batch, historySummary || undefined, { summaryMaxTokens }),
          max_tokens: summaryMaxTokens,
          stream: false,
        },
        summarizerTimeout.signal,
      );
      summarizerTimeout.signal.throwIfAborted();
    } catch (error) {
      if (summarizerTimeout.isSummarizerTimeout()) {
        throw new CompactionSummarizerTimeoutError(resolveCompactionSummarizerTimeoutMs());
      }
      throw error;
    }
    const { content, reasoningChars } = completion;
    if (!content) {
      throw new EmptyCompactionSummaryError({
        contentChars: 0,
        reasoningChars,
      });
    }
    historySummary = content;
  }

  return { historySummary, messageCountIncluded };
};

/** A pre-send user row can still be optimistic, so the last stored turn may be eligible. */
export const summarizeInlineCompaction = async (
  db: LobeChatDatabase,
  userId: string,
  input: InlineCompactionInput,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  const { topicId, messageCount, preSend } = input;
  const { messages, topics } = await new AiChatService(db, userId).getMessagesAndTopics({
    includeTopic: true,
    omitSessionFilter: true,
    topicId,
  });
  const topic = topics && topics[0];
  if (!topic || topic.id !== topicId || topic.groupId) return null;

  const cursorId = (topic.metadata as ChatTopicMetadata | null)?.historySummaryLastMessageId;
  const { pendingMessages, previousSummary } = resolvePendingCompactionHistory({
    cursorId,
    historySummary: topic.historySummary ?? undefined,
    messages: messages.filter((row) => !row.threadId && !row.groupId && row.topicId === topicId),
  });
  const candidates = pendingMessages.slice(0, messageCount);
  const next = pendingMessages[messageCount];
  if (
    candidates.length !== messageCount ||
    (next ? next.role !== 'user' : !preSend) ||
    candidates.at(-1)?.role === 'user' ||
    createStoredCompactionFingerprint({
      cursorId,
      messages: candidates,
      summary: topic.historySummary ?? undefined,
    }) !== input.expectedFingerprint
  ) {
    return null;
  }

  // Resolve the destination from the authenticated account before sending private results.
  const { model, provider } = await loadHistoryCompressModel(db, userId);
  const runtime = await loadConversationRuntimeState(db, userId);
  const card = runtime.enabledAiModels?.find(
    (item) => item.id === model && item.providerId === provider,
  );
  return summarizeCompactionBatches(
    db,
    {
      config: {
        chatConfig: { assistanceLevel: input.assistanceLevel },
        historySummary: previousSummary,
        model,
        provider,
      },
      sessionId: topic.sessionId,
      topicId,
      userId,
    },
    candidates,
    { preSend, runSignal: signal, summarizerContextWindow: card?.contextWindowTokens ?? undefined },
  );
};

type CompactionPlanResult =
  | { message: string; status: 'invalidated' }
  | {
      compactedThroughMessageId: string;
      historySummary: string;
      metadata: ChatTopicMetadata;
      status: 'compacted' | 'target_unreachable';
    };

/**
 * Core of `executeCompaction`, shared with the chat context-overflow
 * self-healing path: validate the planned snapshot, summarize batches (each
 * bounded by the summarizer timeout), persist with the write lock, and emit
 * the snapshot event. Finalizing the operation stays with the caller.
 */
const runCompactionPlan = async (
  db: LobeChatDatabase,
  operation: ConversationGenerationOperation,
  options?: { runSignal?: AbortSignal },
): Promise<CompactionPlanResult> => {
  const model = new ConversationGenerationModel(db, operation.userId);
  const compaction = operation.config.compaction!;
  await updateOperation(model, operation, { phase: 'compacting' });
  const aiChat = new AiChatService(db, operation.userId);
  const { messages } = await aiChat.getMessagesAndTopics({
    omitSessionFilter: Boolean(operation.topicId),
    sessionId: toPersistedConversationSessionId(operation.sessionId),
    topicId: operation.topicId ?? undefined,
  });
  const messagesById = new Map(messages.map((message) => [message.id, message]));
  const candidateMessages = compaction.candidateMessageIds
    .map((id) => messagesById.get(id))
    .filter(Boolean) as UIChatMessage[];
  const initialFingerprint = createStoredCompactionFingerprint({
    cursorId: compaction.expectedCursorId,
    messages: candidateMessages,
    summary: compaction.expectedHistorySummary,
  });
  if (
    candidateMessages.length !== compaction.candidateMessageIds.length ||
    initialFingerprint !== compaction.expectedFingerprint
  ) {
    return {
      message: 'Compaction input changed before summarization started.',
      status: 'invalidated',
    };
  }

  const { historySummary, messageCountIncluded } = await summarizeCompactionBatches(
    db,
    operation,
    candidateMessages,
    { runSignal: options?.runSignal, summarizerContextWindow: compaction.summarizerContextWindow },
  );
  if (messageCountIncluded !== candidateMessages.length) {
    return { message: 'Incomplete compaction input.', status: 'invalidated' };
  }

  const compactedThroughMessageId = candidateMessages.at(-1)!.id;
  const persisted = await withConversationWriteLockOrThrow(
    db,
    operation.userId,
    async (transaction) => {
      const topicModel = new TopicModel(transaction, operation.userId);
      const messageModel = new MessageModel(transaction, operation.userId);
      const topic = await topicModel.findById(operation.topicId!);
      const metadata = (topic?.metadata || {}) as ChatTopicMetadata;
      // Keep the literal union through the transaction callback's inferred
      // return type — an unannotated ternary widens to `string` once it is
      // placed on the returned object literal.
      const status: 'compacted' | 'target_unreachable' =
        compaction.trigger === 'token_threshold' && compaction.targetReachable === false
          ? 'target_unreachable'
          : 'compacted';
      const nextMetadata = buildConversationCompactionMetadata({
        compactedThroughMessageId,
        currentMetadata: metadata,
        messageCountIncluded: candidateMessages.length,
        model: operation.config.model,
        plan: compaction,
        provider: operation.config.provider,
        remainingMessages: [],
        status,
        summary: historySummary,
      });
      const result = await persistMemoryCompactionIfCurrent({
        candidateMessageIds: compaction.candidateMessageIds,
        compactedThroughMessageId,
        expectedCursorId: compaction.expectedCursorId,
        expectedFingerprint: compaction.expectedFingerprint,
        expectedHistorySummary: compaction.expectedHistorySummary,
        historySummary,
        messageModel,
        metadata: nextMetadata,
        topicId: operation.topicId!,
        topicModel,
      });
      if (!result.accepted) return false;
      return { metadata: result.metadata, status };
    },
    operation.conversationVersion ?? undefined,
  );
  if (!persisted) {
    return {
      message: 'Compaction input was invalidated before the summary could be persisted.',
      status: 'invalidated',
    };
  }

  await emit(model, operation, 'snapshot', {
    historySummary,
    historySummaryLastMessageId: compactedThroughMessageId,
    metadata: persisted.metadata,
    status: persisted.status,
    topicId: operation.topicId,
  });
  return {
    compactedThroughMessageId,
    historySummary,
    metadata: persisted.metadata,
    status: persisted.status,
  };
};

const executeCompaction = async (
  db: LobeChatDatabase,
  operation: ConversationGenerationOperation,
  options?: { runSignal?: AbortSignal },
) => {
  const model = new ConversationGenerationModel(db, operation.userId);
  const compaction = operation.config.compaction;
  if (!operation.topicId || operation.groupId || operation.threadId || !compaction) {
    await finalize(
      model,
      operation,
      'interrupted',
      {
        message:
          'Background compaction requires a planned regular-topic snapshot; the client must re-plan it.',
        type: 'CompactionInvalidated',
      },
      db,
    );
    return;
  }
  const result = await runCompactionPlan(db, operation, options);
  if (result.status === 'invalidated') {
    await finalize(
      model,
      operation,
      'interrupted',
      { message: result.message, type: 'CompactionInvalidated' },
      db,
    );
    return;
  }
  await finalizeUnlessStopped(db, model, operation, options?.runSignal);
};

const executeRag = async (db: LobeChatDatabase, operation: ConversationGenerationOperation) => {
  const model = new ConversationGenerationModel(db, operation.userId);
  await updateOperation(model, operation, { phase: 'retrieving' });
  await emit(model, operation, 'status', { phase: 'retrieving' });
  await finalize(model, operation, 'succeeded', undefined, db);
};

const parseJsonObject = (value?: string) => {
  if (!value) return {};
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return {};
  }
};

const normalizeSupervisorToolCalls = (
  value: unknown,
): Array<{ arguments: Record<string, unknown>; name: string }> => {
  let parsed = value;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [];
    }
  }
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    Array.isArray((parsed as { tool_calls?: unknown[] }).tool_calls)
  ) {
    parsed = (parsed as { tool_calls: unknown[] }).tool_calls;
  }
  if (!Array.isArray(parsed)) return [];

  return parsed.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const record = item as Record<string, unknown>;
    const name =
      typeof record.name === 'string'
        ? record.name
        : typeof record.tool_name === 'string'
          ? record.tool_name
          : undefined;
    if (!name) return [];
    const rawArguments = record.arguments ?? record.parameter;
    const arguments_ =
      typeof rawArguments === 'string'
        ? parseJsonObject(rawArguments)
        : rawArguments && typeof rawArguments === 'object'
          ? (rawArguments as Record<string, unknown>)
          : {};
    return [{ arguments: arguments_, name }];
  });
};

const SUPERVISOR_TOOL_NAMES = new Set<string>(Object.values(SupervisorToolName));

const isValidSupervisorToolSelection = (
  toolCalls: Array<{ arguments: Record<string, unknown>; name: string }>,
): boolean =>
  toolCalls.length > 0 && toolCalls.every((call) => SUPERVISOR_TOOL_NAMES.has(call.name));

const executeSupervisor = async (
  db: LobeChatDatabase,
  operation: ConversationGenerationOperation,
  options?: { runSignal?: AbortSignal },
) => {
  const model = new ConversationGenerationModel(db, operation.userId);
  const groupId = operation.groupId;
  if (!groupId) {
    await finalize(
      model,
      operation,
      'failed',
      {
        message: 'Group is missing for supervisor generation.',
        type: 'InvalidOperation',
      },
      db,
    );
    return;
  }

  const groupModel = new ChatGroupModel(db, operation.userId);
  const group = await groupModel.findById(groupId);
  const members = await groupModel.getEnabledGroupAgents(groupId);
  const agentModel = new AgentModel(db, operation.userId);
  const availableAgents = (
    await Promise.all(members.map((member) => agentModel.getAgentConfigById(member.agentId)))
  ).filter(Boolean) as Array<{
    id?: string | null;
    model?: string | null;
    plugins?: string[] | null;
    provider?: string | null;
    systemRole?: string | null;
    title?: string | null;
  }>;

  const messageModel = new MessageModel(db, operation.userId);
  const user = await UserModel.findById(db, operation.userId);
  const generalInstruction = await loadGeneralInstruction(db, operation.userId);
  const memberOrder = new Map(members.map((member) => [member.agentId, member.order ?? 0]));
  const availableAgentIds = availableAgents
    .filter((agent) => agent.id)
    .map((agent) => agent.id as string);
  const userName = user?.fullName || user?.username || 'User';
  const runtimePayload = await resolveConversationRuntimePayload({
    db,
    provider: operation.config.provider,
    purpose: 'structured',
    userId: operation.userId,
  });
  const runtime = initModelRuntimeWithUserPayload(operation.config.provider, runtimePayload);
  const runtimeState = await loadConversationRuntimeState(db, operation.userId);
  const supervisorResponses =
    resolveOpenAICompatibleChatRoute({
      provider: operation.config.provider,
      providerConfig: runtimeState.runtimeConfig?.[operation.config.provider]?.config,
    }).apiMode === 'responses';

  const persistTodos = async (todos: ReturnType<typeof parseSupervisorTodosFromMessages>) => {
    await messageModel.create({
      content: formatSupervisorTodoContent(todos),
      fromModel: group?.config?.orchestratorModel || operation.config.model,
      fromProvider: group?.config?.orchestratorProvider || operation.config.provider,
      groupId,
      role: 'supervisor',
      sessionId: toPersistedConversationMessageSessionId(operation.sessionId, groupId),
      topicId: operation.topicId ?? undefined,
    });
    await emit(model, operation, 'snapshot', { phase: 'tools', todos });
  };

  const childMessageIds = [...(operation.config.supervisorChildMessageIds || [])];
  let persistChain = Promise.resolve();
  const appendChildId = (id: string) => {
    persistChain = persistChain.then(async () => {
      const updated = await model.appendSupervisorChildMessageId(operation.id, id, {
        attempt: operation.attempt,
        laneGeneration: operation.laneGeneration,
      });
      if (!updated) {
        throw new Error('Conversation generation attempt no longer owns the operation.');
      }
      operation.config = updated.config;
    });
    return persistChain;
  };
  const trackChild = async (id: string) => {
    if (childMessageIds.includes(id)) return;
    childMessageIds.push(id);
    await appendChildId(id);
  };

  await clearUnfinishedPlaceholders(db, operation.userId, childMessageIds);
  if (childMessageIds.length > 0) {
    childMessageIds.length = 0;
    await updateOperation(model, operation, {
      config: {
        ...operation.config,
        supervisorChildMessageIds: [],
      },
    });
  }

  const createChildAssistant = async (decision: {
    id: string;
    instruction?: string;
    target?: string;
  }) => {
    const agent = availableAgents.find((item) => item.id === decision.id);
    if (!agent?.id) return;
    const assistantId = idGenerator('messages', 14);
    try {
      const created = await createAssistantMessageAndAssign({
        assignment: 'supervisorChild',
        db,
        id: assistantId,
        operation,
        params: {
          agentId: agent.id,
          content: LOADING_FLAT,
          fromModel: agent.model || operation.config.model,
          fromProvider: agent.provider || operation.config.provider,
          groupId,
          role: 'assistant',
          sessionId: toPersistedConversationMessageSessionId(operation.sessionId, groupId),
          targetId: decision.target,
          topicId: operation.topicId ?? undefined,
        },
      });
      if (!childMessageIds.includes(assistantId)) childMessageIds.push(assistantId);
      await emit(model, operation, 'snapshot', {
        agentId: agent.id,
        assistantMessageId: created.id,
      });
      return { agent, assistantId: created.id, decision };
    } catch (error) {
      await clearUnfinishedPlaceholders(db, operation.userId, [assistantId]);
      throw error;
    }
  };

  const runAgentDecision = async (
    child: {
      agent: {
        id?: string | null;
        model?: string | null;
        plugins?: string[] | null;
        provider?: string | null;
        systemRole?: string | null;
        title?: string | null;
      };
      assistantId: string;
      decision: { id: string; instruction?: string; target?: string };
    },
    history: UIChatMessage[],
    runSignal?: AbortSignal,
  ) => {
    const agentId = child.agent.id;
    if (!agentId) return { status: 'succeeded' } as ConversationExecutionOutcome;
    const groupChatSystemPrompt = buildGroupChatSystemPrompt({
      agentId,
      baseSystemRole:
        composeSystemRole(generalInstruction, child.agent.systemRole || undefined) || '',
      groupMembers: [
        { id: 'user', title: userName },
        ...availableAgents
          .filter((item) => item.id)
          .map((item) => ({ id: item.id as string, title: item.title || item.id || '' })),
      ],
      instruction: child.decision.instruction,
      messages: history,
      targetId: child.decision.target,
    });
    const childOperation: ConversationGenerationOperation = {
      ...operation,
      agentId,
      assistantMessageId: child.assistantId,
      config: {
        ...operation.config,
        model: child.agent.model || operation.config.model,
        plugins: child.agent.plugins || undefined,
        provider: child.agent.provider || operation.config.provider,
        systemRole: groupChatSystemPrompt,
        targetId: child.decision.target,
      },
      kind: 'group_agent',
    };
    try {
      const outcome = await executeChat(db, childOperation, {
        onAssistantMessageId: trackChild,
        runSignal: runSignal ?? options?.runSignal,
        skipFinalize: true,
      });
      if (outcome.assistantMessageId) child.assistantId = outcome.assistantMessageId;
      return outcome;
    } catch (error) {
      const stopReason = await shouldStopGeneration(
        db,
        model,
        operation,
        runSignal ?? options?.runSignal,
      );
      const latestAssistantId = childOperation.assistantMessageId || child.assistantId;
      child.assistantId = latestAssistantId;
      if (stopReason) {
        return finishChatStop(db, model, operation, latestAssistantId, stopReason, true);
      }
      const normalizedError = toError(error);
      await clearUnfinishedPlaceholders(db, operation.userId, [latestAssistantId]);
      await annotateAssistantError(db, operation.userId, latestAssistantId, normalizedError);
      return {
        assistantMessageId: latestAssistantId,
        error: normalizedError,
        status: 'failed' as const,
      };
    }
  };

  const applyChildOutcome = async (
    outcome: ConversationExecutionOutcome,
    child?: {
      assistantId: string;
      decision: { id: string };
    },
  ): Promise<boolean> => {
    if (outcome.status === 'retrying') {
      throw new Error('Conversation generation attempt lost ownership');
    }
    if (outcome.waitingForUser) {
      await finalize(model, operation, 'succeeded', undefined, db, undefined, childMessageIds);
      return true;
    }
    const terminalOutcome = getSupervisorTerminalOutcome(outcome);
    if (!terminalOutcome) return false;
    const error =
      terminalOutcome.status === 'failed'
        ? terminalOutcome.error || {
            message: child?.decision.id
              ? `Group agent "${child.decision.id}" failed.`
              : 'Group agent failed.',
            type: 'GroupAgentError',
          }
        : undefined;
    const failedAssistantId = outcome.assistantMessageId ?? child?.assistantId;
    await finalize(
      model,
      operation,
      terminalOutcome.status,
      error,
      db,
      error ? failedAssistantId : undefined,
      childMessageIds,
    );
    return true;
  };

  const runDecisions = async (
    decisions: Array<{ id: string; instruction?: string; target?: string }>,
  ) => {
    const children = [];
    for (const decision of decisions) {
      const stopReason = await shouldStopGeneration(db, model, operation, options?.runSignal);
      if (stopReason) {
        await finalizeIfStopped(model, operation, stopReason, db);
        return true;
      }
      const child = await createChildAssistant(decision);
      if (child) children.push(child);
    }
    if (children.length === 0) return false;

    if (group?.config?.responseOrder === 'sequential') {
      for (const child of children) {
        const stopReason = await shouldStopGeneration(db, model, operation, options?.runSignal);
        if (stopReason) {
          await finalizeIfStopped(model, operation, stopReason, db);
          return true;
        }
        const history = await loadScopedMessages(db, operation, {
          groupId,
          topicId: operation.topicId ?? undefined,
        });
        const outcome = await runAgentDecision(child, history);
        if (await applyChildOutcome(outcome, child)) return true;
      }
      return false;
    }

    const latestForAgents = await loadScopedMessages(db, operation, {
      groupId,
      topicId: operation.topicId ?? undefined,
    });
    const siblingControllers = children.map(() => new AbortController());
    const abortSiblings = (exceptIndex: number, reason: unknown) => {
      siblingControllers.forEach((controller, index) => {
        if (index !== exceptIndex && !controller.signal.aborted) {
          controller.abort(reason);
        }
      });
    };
    const onParentAbort = () => {
      siblingControllers.forEach((controller) => {
        if (!controller.signal.aborted) {
          controller.abort(options?.runSignal?.reason ?? 'cancelled');
        }
      });
    };
    options?.runSignal?.addEventListener('abort', onParentAbort);
    if (options?.runSignal?.aborted) onParentAbort();

    try {
      const settled = await Promise.allSettled(
        children.map(async (child, index) => {
          try {
            const outcome = await runAgentDecision(
              child,
              latestForAgents,
              siblingControllers[index]?.signal,
            );
            if (outcome.status === 'retrying' || getSupervisorTerminalOutcome(outcome)) {
              abortSiblings(index, outcome.status === 'retrying' ? 'retrying' : 'sibling_stop');
            }
            return outcome;
          } catch (error) {
            abortSiblings(index, 'sibling_stop');
            throw error;
          }
        }),
      );
      const outcomes = settled.map((result) => {
        if (result.status === 'fulfilled') return result.value;
        const normalizedError = toError(result.reason);
        return {
          error: normalizedError,
          status: 'failed' as const,
        };
      });
      if (outcomes.some((outcome) => outcome.status === 'retrying')) {
        throw new Error('Conversation generation attempt lost ownership');
      }
      for (const [index, outcome] of outcomes.entries()) {
        if (await applyChildOutcome(outcome, children[index])) return true;
      }
      return false;
    } finally {
      options?.runSignal?.removeEventListener('abort', onParentAbort);
    }
  };

  for (let round = 0; round < CONVERSATION_GENERATION_MAX_SUPERVISOR_ROUNDS; round += 1) {
    const stopBefore = await shouldStopGeneration(db, model, operation, options?.runSignal);
    if (stopBefore) {
      await finalizeIfStopped(model, operation, stopBefore, db);
      return;
    }

    const messages = await loadScopedMessages(db, operation, {
      groupId,
      topicId: operation.topicId ?? undefined,
    });
    if (
      round > 0 &&
      shouldAvoidSupervisorDecision(messages, group?.config?.maxResponseInRow, false)
    ) {
      break;
    }

    const todos = parseSupervisorTodosFromMessages(messages);
    const payload = contextSupervisorMakeDecision({
      allowDM: group?.config?.allowDM,
      availableAgents: availableAgents
        .filter((agent) => agent.id)
        .map((agent) => ({ id: agent.id as string, title: agent.title })),
      messages,
      scene: group?.config?.scene,
      systemPrompt: group?.config?.systemPrompt,
      todoList: todos,
      userName,
    });

    await updateOperation(model, operation, { phase: 'model' });
    const supervisorResponse = await runtime.generateObject(
      {
        ...payload,
        model: operation.config.model,
        ...(supervisorResponses ? { responseApi: true } : {}),
      } as any,
      {
        ...(options?.runSignal ? { signal: options.runSignal } : {}),
        user: operation.userId,
      },
    );

    if (supervisorResponse === undefined || supervisorResponse === null) {
      throw new Error('Group supervisor returned no structured tool selection');
    }

    const toolCalls = normalizeSupervisorToolCalls(supervisorResponse);
    if (!isValidSupervisorToolSelection(toolCalls)) {
      throw new Error('Group supervisor returned no structured tool selection');
    }

    const applied = applySupervisorToolCalls({
      allowDM: group?.config?.allowDM,
      availableAgentIds,
      previousTodos: todos,
      scene: group?.config?.scene,
      toolCalls,
    });
    if (applied.todoUpdated) await persistTodos(applied.todos);

    const decisions =
      group?.config?.responseOrder === 'sequential'
        ? [...applied.decisions].sort(
            (left, right) => (memberOrder.get(left.id) ?? 0) - (memberOrder.get(right.id) ?? 0),
          )
        : applied.decisions;

    if (decisions.length === 0) {
      await finalizeUnlessStopped(db, model, operation, options?.runSignal);
      return;
    }

    if (await runDecisions(decisions)) return;
  }

  const current = await model.findById(operation.id);
  if (current && isActiveConversationGenerationStatus(current.status)) {
    await finalizeUnlessStopped(db, model, operation, options?.runSignal);
  }
};
