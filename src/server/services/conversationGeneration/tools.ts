import type { LobeChatDatabase, Transaction } from '@lobechat/database';
import type {
  AssistantMemoryMeta,
  ChatToolPayload,
  ConversationGenerationConfigSnapshot,
  ConversationGenerationError,
  UIChatMessage,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, desc, eq } from 'drizzle-orm';
import { ModelProvider } from 'model-bank';
import { createHash } from 'node:crypto';

import { ConversationGenerationModel } from '@/database/models/conversationGeneration';
import { MessageModel } from '@/database/models/message';
import { PluginModel } from '@/database/models/plugin';
import { SkillModel } from '@/database/models/skill';
import { agents, agentsToSessions, messagePlugins, messages } from '@/database/schemas';
import {
  MEMORY_TAINT_WINDOW,
  appendFixedMemoryEntry,
  deleteFixedMemoryEntry,
  formatFixedMemoryEntries,
  isMemoryWriteTainted,
  mergeNewEntryOrigins,
  readAssistantMemory,
  readAssistantMemoryEntry,
  searchAssistantMemory,
  updateFixedMemoryEntry,
} from '@/helpers/assistantMemory';
import { hashGenerationDebugValue, logGenerationDebugSafe } from '@/libs/logger/generationDebug';
import { prepareConversationTool } from '@/server/services/conversationTools';
import { mcpService } from '@/server/services/mcp';
import { McpOAuthService } from '@/server/services/mcp/oauth';
import { invokeSandboxTool } from '@/server/services/sandbox';
import { SearchService } from '@/server/services/search';
import { resolveSkillToolIds } from '@/server/services/skillLinks';
import { prepareSkillTool } from '@/server/services/skillTools';
import { runTopicHistoryTool } from '@/server/services/topicHistory';
import { builtinTools, isBuiltinToolIdentifier } from '@/tools';
import { conversationToolIds, isConversationTool } from '@/tools/conversation';
import { DalleManifest } from '@/tools/dalle';
import { KnowledgeIdentifier } from '@/tools/knowledge/model';
import { MemoryApiName, MemoryManifest } from '@/tools/memory';
import { isSandboxToolIdentifier } from '@/tools/sandbox/const';
import { SkillLoaderManifest } from '@/tools/skills';
import { TopicHistoryIdentifier } from '@/tools/topicHistory';
import { WebBrowsingApiName, WebBrowsingManifest } from '@/tools/web-browsing';
import { WebBrowsingExecutionRuntime } from '@/tools/web-browsing/ExecutionRuntime';

import { resolveConversationRuntimePayload } from './credentials';
import { invokeDalleTool, retryDalleTool } from './dalle';
import { toPersistedConversationMessageSessionId } from './inboxSession';

const searchRuntime = new WebBrowsingExecutionRuntime({ searchService: new SearchService() });

const hashInput = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

const stringifyToolResult = (value: unknown) =>
  typeof value === 'string' ? value : JSON.stringify(value ?? '');

const parseArgs = (value?: string) => {
  if (!value) return {};
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
};

export interface ConversationToolInvocationResult {
  content: string;
  inputHash: string;
  isHttpMcp?: boolean;
  messageId?: string;
  metadata?: Record<string, unknown>;
  shouldContinue: boolean;
  state?: unknown;
  success: boolean;
}

const toToolError = (error: unknown): ConversationGenerationError => ({
  body: error instanceof Error ? { name: error.name } : undefined,
  message: error instanceof Error ? error.message : String(error),
  type: 'ToolExecutionError',
});

export const getConversationToolInputHash = (operationId: string, payload: ChatToolPayload) =>
  hashInput({
    apiName: payload.apiName,
    arguments: payload.arguments,
    identifier: payload.identifier,
    operationId,
    toolCallId: payload.id,
  });

const parseStepResult = (
  result: Record<string, unknown> | null | undefined,
  inputHash: string,
): ConversationToolInvocationResult | undefined => {
  if (!result || typeof result.content !== 'string') return;

  return {
    content: result.content,
    inputHash,
    isHttpMcp: result.isHttpMcp === true,
    messageId: typeof result.messageId === 'string' ? result.messageId : undefined,
    metadata:
      result.metadata && typeof result.metadata === 'object'
        ? (result.metadata as Record<string, unknown>)
        : undefined,
    shouldContinue: result.shouldContinue !== false,
    state: result.state,
    success: result.success !== false,
  };
};

const serializeStepResult = (result: ConversationToolInvocationResult) => ({
  content: result.content,
  ...(result.isHttpMcp ? { isHttpMcp: true } : {}),
  ...(result.messageId ? { messageId: result.messageId } : {}),
  ...(result.metadata ? { metadata: result.metadata } : {}),
  shouldContinue: result.shouldContinue,
  ...(result.state === undefined ? {} : { state: result.state }),
  success: result.success,
});

const persistConversationToolMessage = async ({
  assistantMessage,
  db,
  payload,
  result,
  userId,
}: {
  assistantMessage: UIChatMessage;
  db: LobeChatDatabase | Transaction;
  payload: ChatToolPayload;
  result: ConversationToolInvocationResult;
  userId: string;
}) => {
  const messageModel = new MessageModel(db, userId);
  const existing = result.messageId
    ? { id: result.messageId }
    : await messageModel.findToolMessageByCall(assistantMessage.id, payload.id);
  const metadata =
    payload.identifier === DalleManifest.identifier
      ? result.metadata
      : {
          ...result.metadata,
          serverExecuted: true,
          serverToolSuccess: result.success !== false,
        };
  const pluginState =
    result.state && typeof result.state === 'object'
      ? (result.state as Record<string, any>)
      : payload.identifier === DalleManifest.identifier
        ? undefined
        : { success: result.success !== false };

  if (existing?.id) {
    // The image executor owns its final row after write-first preparation.
    if (payload.identifier === DalleManifest.identifier && result.messageId) {
      return existing.id;
    }
    if (!result.messageId) {
      await messageModel.update(existing.id, {
        content: result.content,
        metadata,
      });
    }
    if (pluginState) await messageModel.updatePluginState(existing.id, pluginState);
    if (metadata) await messageModel.updateMetadata(existing.id, metadata);
    return existing.id;
  }

  const created = await messageModel.create({
    content: result.content,
    groupId: assistantMessage.groupId,
    metadata,
    parentId: assistantMessage.id,
    plugin: payload,
    pluginState,
    role: 'tool',
    sessionId: toPersistedConversationMessageSessionId(
      assistantMessage.sessionId,
      assistantMessage.groupId,
    ),
    threadId: assistantMessage.threadId,
    tool_call_id: payload.id,
    topicId: assistantMessage.topicId,
  });
  return created.id;
};

const invokeMemoryTool = async ({
  assistantMessage,
  db,
  inputHash,
  payload,
  userId,
}: {
  assistantMessage: UIChatMessage;
  db: Transaction;
  inputHash: string;
  payload: ChatToolPayload;
  userId: string;
}): Promise<ConversationToolInvocationResult> => {
  const sessionId = assistantMessage.sessionId;
  if (!sessionId) {
    return {
      content: JSON.stringify({ error: 'Memory writes require an assistant session.' }),
      inputHash,
      shouldContinue: true,
      success: false,
    };
  }

  const [agent] = await db
    .select({
      assistantMemory: agents.assistantMemory,
      assistantMemoryMeta: agents.assistantMemoryMeta,
      fixedMemory: agents.fixedMemory,
      id: agents.id,
    })
    .from(agentsToSessions)
    .innerJoin(agents, and(eq(agents.id, agentsToSessions.agentId), eq(agents.userId, userId)))
    .where(and(eq(agentsToSessions.sessionId, sessionId), eq(agentsToSessions.userId, userId)))
    .for('update')
    .limit(1);
  if (!agent) {
    return {
      content: JSON.stringify({ error: 'The assistant for this memory write was not found.' }),
      inputHash,
      shouldContinue: true,
      success: false,
    };
  }

  const args = parseArgs(payload.arguments);
  let content: Record<string, unknown>;
  let nextDocument: string | undefined;

  switch (payload.apiName) {
    case MemoryApiName.saveMemory: {
      const value = typeof args.content === 'string' ? args.content.trim() : '';
      if (!value) {
        content = { error: 'saveMemory requires non-empty content' };
      } else {
        const outcome = appendFixedMemoryEntry(agent.fixedMemory, value);
        nextDocument = outcome.doc;
        content = { content: value, index: outcome.index, saved: true };
      }
      break;
    }
    case MemoryApiName.updateMemory: {
      const index = Number(args.index);
      const match = typeof args.match === 'string' ? args.match.trim() : '';
      const value = typeof args.content === 'string' ? args.content.trim() : '';
      if (!Number.isInteger(index) || !match || !value) {
        content = { error: 'updateMemory requires index, match, and content' };
      } else {
        const outcome = updateFixedMemoryEntry(agent.fixedMemory, index, match, value);
        if ('error' in outcome) {
          content = {
            currentEntries: formatFixedMemoryEntries(outcome.entries),
            error: outcome.error,
          };
        } else {
          nextDocument = outcome.doc;
          content = { content: outcome.entry.content, index, updated: true };
        }
      }
      break;
    }
    case MemoryApiName.deleteMemory: {
      const index = Number(args.index);
      const match = typeof args.match === 'string' ? args.match.trim() : '';
      if (!Number.isInteger(index) || !match) {
        content = { error: 'deleteMemory requires index and match' };
      } else {
        const outcome = deleteFixedMemoryEntry(agent.fixedMemory, index, match);
        if ('error' in outcome) {
          content = {
            currentEntries: formatFixedMemoryEntries(outcome.entries),
            error: outcome.error,
          };
        } else {
          nextDocument = outcome.doc;
          content = { deleted: true, index, renumbered: true };
        }
      }
      break;
    }
    case MemoryApiName.searchMemory: {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) {
        content = { error: 'searchMemory requires a non-empty query' };
      } else {
        content = {
          hits: searchAssistantMemory({
            dynamicMemory: agent.assistantMemory,
            fixedMemory: agent.fixedMemory,
            limit: typeof args.limit === 'number' ? args.limit : undefined,
            query,
          }),
        };
      }
      break;
    }
    case MemoryApiName.readMemory: {
      const source = args.source;
      const index = typeof args.index === 'number' ? args.index : Number.NaN;
      if ((source === 'fixed' || source === 'dynamic') && Number.isInteger(index)) {
        content = readAssistantMemoryEntry({
          dynamicMemory: agent.assistantMemory,
          fixedMemory: agent.fixedMemory,
          index,
          offset: typeof args.offset === 'number' ? args.offset : undefined,
          source,
        });
      } else {
        content = readAssistantMemory({
          dynamicMemory: agent.assistantMemory,
          fixedMemory: agent.fixedMemory,
        });
      }
      break;
    }
    default: {
      content = { error: `Unknown memory operation "${payload.apiName}".` };
    }
  }

  if (nextDocument !== undefined) {
    // M2 provenance: entries authored by this write are tagged `agent`,
    // downgraded to `untrusted` when the writing turn's recent history
    // contains external (MCP / web) tool output — a prompt-injection
    // persistence vector.
    const recentToolOutput = await db
      .select({ identifier: messagePlugins.identifier })
      .from(messages)
      .innerJoin(
        messagePlugins,
        and(eq(messagePlugins.id, messages.id), eq(messagePlugins.userId, userId)),
      )
      .where(
        and(
          eq(messages.userId, userId),
          eq(messages.role, 'tool'),
          assistantMessage.topicId
            ? eq(messages.topicId, assistantMessage.topicId)
            : eq(messages.sessionId, sessionId),
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(MEMORY_TAINT_WINDOW);

    const tainted = isMemoryWriteTainted(
      recentToolOutput.map(({ identifier }) => ({ plugin: { identifier }, role: 'tool' })),
      isBuiltinToolIdentifier,
    );
    const meta = (agent.assistantMemoryMeta ?? {}) as AssistantMemoryMeta;
    const newOrigins = mergeNewEntryOrigins(
      agent.fixedMemory,
      nextDocument,
      meta.entryOrigins,
      tainted ? 'untrusted' : 'agent',
    );

    await db
      .update(agents)
      .set({
        assistantMemoryMeta: { ...meta, entryOrigins: { ...meta.entryOrigins, ...newOrigins } },
        fixedMemory: nextDocument,
        updatedAt: new Date(),
      })
      .where(and(eq(agents.id, agent.id), eq(agents.userId, userId)));
  }

  return {
    content: JSON.stringify(content),
    inputHash,
    shouldContinue: true,
    success: !('error' in content),
  };
};

export const invokeConversationTool = async ({
  assistantMessage,
  config,
  db,
  inputHash,
  onPrepared,
  operationId,
  payload,
  signal,
  userId,
}: {
  assistantMessage: UIChatMessage;
  attempt: number;
  config: ConversationGenerationConfigSnapshot;
  db: LobeChatDatabase;
  inputHash: string;
  onPrepared?: (prepared: { messageId: string }) => Promise<void>;
  operationId?: string;
  payload: ChatToolPayload;
  signal?: AbortSignal;
  userId: string;
}): Promise<ConversationToolInvocationResult> => {
  const messageModel = new MessageModel(db, userId);
  const identifier = payload.identifier;
  const args = parseArgs(payload.arguments);

  if (identifier === KnowledgeIdentifier && !config.plugins?.includes(identifier))
    return {
      content: JSON.stringify({ error: 'Knowledge Base is disabled.' }),
      inputHash,
      shouldContinue: true,
      success: false,
    };
  if (isConversationTool(identifier)) {
    signal?.throwIfAborted();
    const result = await prepareConversationTool(db, userId, {
      apiName: payload.apiName, args, identifier, parentId: assistantMessage.id,
    });
    return {
      content: JSON.stringify(result),
      inputHash,
      shouldContinue:
        !('status' in result && result.status === 'pending') &&
        !('retryBlocked' in result && result.retryBlocked),
      success: !('error' in result),
    };
  }

  if (identifier === TopicHistoryIdentifier) {
    signal?.throwIfAborted();
    const result = config.plugins?.includes(identifier)
      ? await runTopicHistoryTool(db, userId, {
          apiName: payload.apiName,
          args,
          currentTopicId: assistantMessage.topicId,
        })
      : { error: 'Topic History is disabled.' };
    signal?.throwIfAborted();
    const success = !('error' in result);
    logGenerationDebugSafe('builtin_tool_settled', {
      operation: payload.apiName,
      outcome: success ? 'completed' : 'failed',
      spanId: config.debugSpanId,
      toolName: identifier,
    });
    return { content: JSON.stringify(result), inputHash, shouldContinue: true, success };
  }

  if (identifier === WebBrowsingManifest.identifier) {
    let result;
    if (payload.apiName === WebBrowsingApiName.search) {
      result = await searchRuntime.search(args);
    } else if (payload.apiName === WebBrowsingApiName.crawlSinglePage) {
      result = await searchRuntime.crawlSinglePage(args);
    } else {
      result = await searchRuntime.crawlMultiPages(args);
    }
    return {
      content: result.content,
      inputHash,
      shouldContinue: true,
      state: result.state,
      success: result.success !== false,
    };
  }

  if (identifier === MemoryManifest.identifier) {
    return {
      content: JSON.stringify({
        error: 'Memory execution was not serialized with its durable step.',
      }),
      inputHash,
      shouldContinue: false,
      success: false,
    };
  }

  if (identifier === DalleManifest.identifier) {
    const invoke = config.imageRetry ? retryDalleTool : invokeDalleTool;
    const result = await invoke({
      assistantMessage,
      config,
      db,
      inputHash,
      onPrepared,
      operationId: operationId || '',
      payload,
      signal,
      userId,
    });
    return result;
  }

  if (isSandboxToolIdentifier(identifier)) {
    const result = await invokeSandboxTool({
      apiName: payload.apiName,
      args,
      db,
      groupId: assistantMessage.groupId,
      identifier,
      operationHash: operationId ? hashGenerationDebugValue(operationId) : undefined,
      sessionId: assistantMessage.sessionId,
      signal,
      threadId: assistantMessage.threadId,
      topicId: assistantMessage.topicId,
      userId,
    });
    return {
      content: JSON.stringify(result),
      inputHash,
      shouldContinue: true,
      success: result.success !== false,
    };
  }

  if (identifier === SkillLoaderManifest.identifier) {
    const result = await prepareSkillTool(new SkillModel(db, userId), {
      apiName: payload.apiName,
      args,
      getToolIds: () => resolveSkillToolIds(db, userId, config.plugins ?? []),
      selectedIds: config.activatedSkillIds ?? [],
      topicId: assistantMessage.topicId,
    });
    const success = !('error' in result);
    logGenerationDebugSafe('builtin_tool_settled', {
      operation: payload.apiName,
      outcome: success ? result.status : 'failed',
      spanId: config.debugSpanId,
      toolName: identifier,
    });
    return {
      content: JSON.stringify(result),
      inputHash,
      shouldContinue: !success || result.status === 'loaded',
      success,
    };
  }

  const plugin = await new PluginModel(db, userId).findById(identifier);
  const mcp = plugin?.customParams?.mcp as
    | { auth?: any; headers?: Record<string, string>; type?: string; url?: string }
    | undefined;

  if (mcp?.type === 'http' && mcp.url) {
    const invocationId = `mi_${inputHash}`;
    const existingToolMessage = await messageModel.findToolMessageByCall(
      assistantMessage.id,
      payload.id,
    );
    const toolMessage =
      existingToolMessage ||
      (await messageModel.create({
        content: '',
        groupId: assistantMessage.groupId,
        metadata: { serverExecuted: true },
        parentId: assistantMessage.id,
        plugin: payload,
        role: 'tool',
        sessionId: toPersistedConversationMessageSessionId(
          assistantMessage.sessionId,
          assistantMessage.groupId,
        ),
        threadId: assistantMessage.threadId,
        tool_call_id: payload.id,
        topicId: assistantMessage.topicId,
      }));
    const recovered = await messageModel.recoverPersistedMCPResult(toolMessage.id);
    if (recovered) {
      return {
        content: recovered.content,
        inputHash,
        isHttpMcp: true,
        messageId: toolMessage.id,
        shouldContinue: true,
        success: !recovered.error,
      };
    }

    const began = await messageModel.beginMCPResultInvocation(toolMessage.id, invocationId, {
      stalePendingMs: 90_000,
    });
    if (!began) {
      const raced = await messageModel.recoverPersistedMCPResult(toolMessage.id);
      if (raced) {
        return {
          content: raced.content,
          inputHash,
          isHttpMcp: true,
          messageId: toolMessage.id,
          shouldContinue: true,
          success: !raced.error,
        };
      }
      throw new Error('MCP result invocation is already in progress.');
    }
    const oauthService = new McpOAuthService(db);
    const oauthContext = {
      oauthService,
      pluginIdentifier: identifier,
      userId,
    };
    const token = await oauthService.getOAuthToken(userId, identifier);
    const params = {
      auth: token?.accessToken
        ? { ...mcp.auth, accessToken: token.accessToken, type: mcp.auth?.type || 'oauth2' }
        : mcp.auth,
      headers: mcp.headers,
      name: identifier,
      type: 'http' as const,
      url: mcp.url,
    };
    try {
      signal?.throwIfAborted();
      const { data, error } = await mcpService.callTool(
        params,
        payload.apiName,
        payload.arguments,
        oauthContext,
        { signal },
      );
      const content = stringifyToolResult(data);
      const persisted = await messageModel.persistMCPResult(
        toolMessage.id,
        invocationId,
        content,
        error,
      );
      if (!persisted) throw new Error('MCP result was superseded before it could be persisted.');
      return {
        content,
        inputHash,
        isHttpMcp: true,
        messageId: toolMessage.id,
        shouldContinue: true,
        success: !error,
      };
    } catch (error) {
      // A stopped operation resolves pending calls as cancelled on read.
      // Heartbeat loss must leave the invocation recoverable by the next attempt.
      if (signal?.aborted) throw error;
      const normalized = toToolError(error);
      const content = JSON.stringify({ error: normalized.message, type: normalized.type });
      const persisted = await messageModel.persistMCPResult(
        toolMessage.id,
        invocationId,
        content,
        normalized,
      );
      if (!persisted) throw error;
      return {
        content,
        inputHash,
        isHttpMcp: true,
        messageId: toolMessage.id,
        shouldContinue: true,
        success: false,
      };
    }
  }

  if (plugin) {
    return {
      content: JSON.stringify({
        error: 'This plugin cannot be executed on the server. Re-run it from a connected client.',
        identifier,
      }),
      inputHash,
      shouldContinue: false,
      success: false,
    };
  }

  return {
    content: JSON.stringify({
      error: `Unknown tool "${identifier}" was not re-invoked because it may have side effects.`,
      identifier,
    }),
    inputHash,
    shouldContinue: false,
    success: false,
  };
};

export const resolveConversationToolHttpMcp = async ({
  db,
  payload,
  userId,
}: {
  db: LobeChatDatabase;
  payload: ChatToolPayload;
  userId: string;
}): Promise<boolean> => {
  const plugin = await new PluginModel(db, userId).findById(payload.identifier);
  const mcp = plugin?.customParams?.mcp as { type?: string; url?: string } | undefined;
  return mcp?.type === 'http' && Boolean(mcp.url);
};

export const executeConversationToolStep = async ({
  assistantMessage,
  attempt,
  config,
  db,
  debugSpanId,
  onPrepared,
  operationId,
  payload,
  signal,
  userId,
}: {
  assistantMessage: UIChatMessage;
  attempt: number;
  config: ConversationGenerationConfigSnapshot;
  db: LobeChatDatabase;
  debugSpanId?: string;
  onPrepared?: (prepared: { messageId: string }) => Promise<void>;
  operationId: string;
  payload: ChatToolPayload;
  signal?: AbortSignal;
  userId: string;
}): Promise<ConversationToolInvocationResult> => {
  const inputHash = getConversationToolInputHash(operationId, payload);
  const model = new ConversationGenerationModel(db, userId);
  const completed = await model.findCompletedStepByHash(operationId, inputHash);
  const replay = parseStepResult(completed?.result, inputHash);
  if (replay) return replay;

  const execute = async (database: LobeChatDatabase | Transaction) => {
    const stepModel = new ConversationGenerationModel(database, userId);
    const step = await stepModel.claimStep({
      attempt,
      inputHash,
      kind: `tool:${payload.identifier}:${payload.apiName}`,
      operationId,
    });
    if (!step) throw new Error('Conversation tool step could not be claimed.');
    const claimedReplay = parseStepResult(
      step.status === 'succeeded' ? step.result : undefined,
      inputHash,
    );
    if (claimedReplay) return claimedReplay;

    const isImageStep = payload.identifier === DalleManifest.identifier;
    const imageDebugFields = {
      operationHash: hashGenerationDebugValue(operationId),
      runtime: 'worker',
      spanId: debugSpanId,
      toolName: DalleManifest.identifier,
    };
    if (isImageStep) logGenerationDebugSafe('chat_image_step_started', imageDebugFields);

    try {
      const result =
        payload.identifier === MemoryManifest.identifier
          ? await invokeMemoryTool({
              assistantMessage,
              db: database as Transaction,
              inputHash,
              payload,
              userId,
            })
          : await invokeConversationTool({
              assistantMessage,
              attempt,
              config,
              db: database as LobeChatDatabase,
              inputHash,
              onPrepared,
              operationId,
              payload,
              signal,
              userId,
            });
      const messageId = await persistConversationToolMessage({
        assistantMessage,
        db: database,
        payload,
        result,
        userId,
      });
      const finalized = { ...result, messageId };
      await stepModel.updateStep(step.id, {
        finishedAt: new Date(),
        result: serializeStepResult(finalized),
        status: 'succeeded',
      });
      if (isImageStep) {
        const items = (
          result.metadata?.chatImage as { items?: Array<{ status?: string }> } | undefined
        )?.items;
        const succeededCount = items?.filter((item) => item.status === 'success').length ?? 0;
        const cancelledCount = items?.filter((item) => item.status === 'cancelled').length ?? 0;
        const failedCount = items?.filter((item) => item.status === 'error').length ?? 0;
        logGenerationDebugSafe('chat_image_step_settled', {
          ...imageDebugFields,
          cancelledCount,
          failedCount,
          itemCount: items?.length ?? 0,
          outcome: !result.shouldContinue
            ? 'cancelled'
            : result.success
              ? 'ok'
              : succeededCount > 0
                ? 'partial'
                : 'failed',
          succeededCount,
        });
      }
      return finalized;
    } catch (error) {
      if (isImageStep) {
        logGenerationDebugSafe('chat_image_step_settled', {
          ...imageDebugFields,
          errorType: error instanceof Error ? error.name : typeof error,
          outcome: 'failed',
        });
      }
      await stepModel.updateStep(step.id, {
        error: toToolError(error),
        finishedAt: new Date(),
        status: 'failed',
      });
      throw error;
    }
  };

  if (payload.identifier === MemoryManifest.identifier) {
    return db.transaction((transaction) => execute(transaction));
  }
  return execute(db);
};

export const findUnsupportedConversationTool = async ({
  config,
  db,
  userId,
}: {
  config: ConversationGenerationConfigSnapshot;
  db: LobeChatDatabase;
  userId: string;
}): Promise<
  { deferReason?: 'fetch_on_client'; identifier: string; reason: string } | undefined
> => {
  const allowedBuiltins = new Set([
    ...conversationToolIds,
    KnowledgeIdentifier,
    MemoryManifest.identifier,
    SkillLoaderManifest.identifier,
    TopicHistoryIdentifier,
    WebBrowsingManifest.identifier,
  ]);
  const pluginIds = [...new Set(config.plugins || [])];
  for (const identifier of pluginIds) {
    if (allowedBuiltins.has(identifier)) continue;
    const builtin = builtinTools.find((tool) => tool.identifier === identifier);
    // Prompt-only builtins (empty api, e.g. lobe-artifacts) only inject a
    // system role. The worker already includes that prompt; the UI renders
    // the tagged model output. They do not need a browser runtime.
    if (builtin && (builtin.manifest.api?.length ?? 0) === 0) continue;
    // The Sandbox is often always-on. Presence must not defer the whole turn:
    // Graphile runs it on OpenSandbox at invoke time.
    if (isSandboxToolIdentifier(identifier)) continue;
    if (identifier === DalleManifest.identifier) {
      const imageGeneration = config.imageGeneration;
      if (!imageGeneration) continue;
      try {
        await resolveConversationRuntimePayload({
          db,
          provider: imageGeneration.provider,
          userId,
        });
      } catch (error) {
        if (
          error instanceof TRPCError &&
          error.code === 'PRECONDITION_FAILED' &&
          imageGeneration.provider !== ModelProvider.OpenAIImage
        ) {
          return {
            deferReason: 'fetch_on_client',
            identifier,
            reason: 'Image generation credentials are only available in the browser.',
          };
        }
        throw error;
      }
      continue;
    }

    const plugin = await new PluginModel(db, userId).findById(identifier);
    const mcp = plugin?.customParams?.mcp as { type?: string; url?: string } | undefined;
    if (mcp?.type !== 'http' || !mcp?.url) {
      return {
        identifier,
        reason: plugin
          ? 'Only HTTP MCP plugins can run in the durable server worker.'
          : 'The durable server worker does not recognize this tool.',
      };
    }
  }
};
