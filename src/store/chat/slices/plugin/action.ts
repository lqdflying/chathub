/* eslint-disable sort-keys-fix/sort-keys-fix, typescript-sort-keys/interface */
import { LOBE_PROVIDER_BUILTIN_IDENTIFIER, ToolNameResolver } from '@lobechat/context-engine';
import {
  ChatErrorType,
  ChatMessageError,
  ChatPluginPayload,
  ChatToolPayload,
  CreateMessageParams,
  MessageToolCall,
  ToolCacheDebugMetadata,
  ToolDiagnosticRuntimeType,
  ToolDiagnosticTerminalOutcome,
  ToolsCallingContext,
  UIChatMessage,
  createToolCallSetCorrelation,
  createToolResultDebugSummary,
} from '@lobechat/types';
import { LobeChatPluginManifest, PluginErrorType } from '@lobehub/chat-plugin-sdk';
import isEqual from 'fast-deep-equal';
import { t } from 'i18next';
import { nanoid } from 'nanoid';
import { mutate } from 'swr';
import { StateCreator } from 'zustand/vanilla';

import { message as notify } from '@/components/AntdStaticMethods';
import { logDeferredGenerationLane } from '@/libs/logger/generationDebugClient';
import { findRPCResponseError } from '@/libs/trpc/client/toolsResponse';
import { chatService } from '@/services/chat';
import { conversationToolsService } from '@/services/conversationTools';
import { mcpService } from '@/services/mcp';
import { createMCPChatMessageError } from '@/services/mcpError';
import { messageService } from '@/services/message';
import { skillService } from '@/services/skill';
import { latestUserSkillIds } from '@/services/skill/context';
import { toolTelemetryService } from '@/services/toolTelemetry';
import { topicService } from '@/services/topic';
import type { AccountMutationSnapshot } from '@/store/accountMutation';
import { captureAccountMutationSnapshot, isAccountMutationCurrent } from '@/store/accountMutation';
import { getAgentStoreState } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { ChatStore } from '@/store/chat/store';
import type { ConversationContext } from '@/store/chat/types';
import { resolveConversationClearGeneration } from '@/store/chat/utils/conversationClearGeneration';
import { findDeferredBrowserGenerationLaneByAssistantId } from '@/store/chat/utils/deferredBrowserGeneration';
import { messageMapKey, parseMessageMapKey } from '@/store/chat/utils/messageMapKey';
import { currentToolParent } from '@/store/chat/utils/toolTurn';
import { getSessionStoreState } from '@/store/session';
import { getSkillStoreState } from '@/store/skill';
import { useToolStore } from '@/store/tool';
import { pluginSelectors } from '@/store/tool/selectors';
import { useUserStore } from '@/store/user';
import { AskUserIdentifier, RoleIdentifier, isConversationTool } from '@/tools/conversation';
import type { DecisionInput } from '@/tools/conversation/schema';
import { selectionKey } from '@/store/knowledgeBase/selection';
import { KnowledgeIdentifier } from '@/tools/knowledge/model';
import { isSandboxToolIdentifier } from '@/tools/sandbox/const';
import { SkillLoaderManifest } from '@/tools/skills';
import { TopicHistoryIdentifier } from '@/tools/topicHistory';
import { merge } from '@/utils/merge';
import { safeParseJSON } from '@/utils/safeParseJSON';
import { setNamespace } from '@/utils/storeDebug';

import { preventLeavingFn, toggleBooleanList } from '../../utils';
import { chatSelectors } from '../message/selectors';
import { threadSelectors } from '../thread/selectors';
import { beginTopicHistoryRead, prepareTopicHistoryContinuation } from './topicHistoryResults';

const n = setNamespace('plugin');

interface ToolBatchExecutionResult {
  data: unknown;
  diagnosticId?: string;
  id?: string;
  outcome: ToolDiagnosticTerminalOutcome;
  payload: ExecutableChatToolPayload;
  runtimeType?: ToolDiagnosticRuntimeType;
  shouldContinue?: boolean;
}

interface ToolInvocationResult {
  data: unknown;
  outcome?: ToolDiagnosticTerminalOutcome;
  shouldContinue?: boolean;
}

interface PluginMessageResource {
  mapKey: string;
  message: UIChatMessage;
  messageId: string;
  sessionId?: string;
  topicId?: string | null;
}

const createPluginMessageResource = (
  mapKey: string,
  message: UIChatMessage,
): PluginMessageResource => {
  const mapContext = parseMessageMapKey(mapKey);

  return {
    mapKey,
    message,
    messageId: message.id,
    sessionId: message.sessionId ?? message.groupId ?? mapContext?.sessionId,
    topicId: message.topicId ?? mapContext?.topicId,
  };
};

const resolvePluginMessageResource = (
  state: ChatStore,
  messageId: string,
): PluginMessageResource | undefined => {
  for (const [mapKey, messages] of Object.entries(state.messagesMap)) {
    const message = messages.find(({ id }) => id === messageId);
    if (!message) continue;

    return createPluginMessageResource(mapKey, message);
  }
};

const isPluginMessageResourceCurrent = (
  state: ChatStore,
  resource: PluginMessageResource | undefined,
): boolean => {
  if (!resource) return true;

  const currentMessage = state.messagesMap[resource.mapKey]?.find(
    ({ id }) => id === resource.messageId,
  );
  if (!currentMessage) return false;
  const currentResource = createPluginMessageResource(resource.mapKey, currentMessage);

  if (resource.sessionId && currentResource.sessionId !== resource.sessionId) {
    return false;
  }

  if (resource.topicId !== undefined && currentResource.topicId !== resource.topicId) {
    return false;
  }

  return true;
};

const isPluginMutationCurrent = (
  state: ChatStore,
  accountMutationSnapshot: AccountMutationSnapshot,
  resource: PluginMessageResource | undefined,
): boolean =>
  isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
  isPluginMessageResourceCurrent(state, resource);

const createResourceConversationContext = (
  resource: PluginMessageResource | undefined,
  state: Pick<
    ChatStore,
    | 'conversationClearGeneration'
    | 'conversationNavigationGeneration'
    | 'conversationScopedClearGenerations'
  >,
): ConversationContext | undefined => {
  if (!resource?.sessionId) return;

  return {
    clearGeneration: resolveConversationClearGeneration(
      state,
      resource.sessionId,
      resource.topicId,
    ),
    generation: state.conversationNavigationGeneration,
    sessionId: resource.sessionId,
    topicId: resource.topicId,
  };
};

const isPluginMessageResourceActive = (
  state: ChatStore,
  resource: PluginMessageResource | undefined,
): boolean => !resource || resource.mapKey === messageMapKey(state.activeId, state.activeTopicId);

const isToolBatchHardCancelled = (
  state: ChatStore,
  accountMutationSnapshot: AccountMutationSnapshot,
  invocationGeneration: number,
): boolean =>
  !isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) ||
  state.conversationClearGeneration !== invocationGeneration;

const shouldResumeModelAfterTools = (
  state: ChatStore,
  assistantResource: PluginMessageResource,
  hardCancelled: boolean,
): boolean => {
  if (hardCancelled) return false;
  if (isPluginMessageResourceActive(state, assistantResource)) return true;
  // Leave (topic or session) is not Stop: a deferred browser-fallback lane
  // keeps tool → model continue in this tab via conversationContext.
  // Requiring activeId === sessionId left LOADING_FLAT white circles after
  // session switch (prod: tool_loop_continue_skipped reason=session_changed).
  return Boolean(
    findDeferredBrowserGenerationLaneByAssistantId(
      state.deferredBrowserGenerationLanes,
      assistantResource.messageId,
    ),
  );
};

const countToolLoopOutcomes = (results: ToolBatchExecutionResult[]) => {
  let cancelledCount = 0;
  let completedCount = 0;
  let failedCount = 0;
  let persistenceFailedCount = 0;
  let skippedCount = 0;

  for (const { outcome } of results) {
    switch (outcome) {
      case 'cancelled': {
        cancelledCount += 1;
        break;
      }
      case 'completed':
      case 'handed_off': {
        completedCount += 1;
        break;
      }
      case 'persistence_failed': {
        persistenceFailedCount += 1;
        break;
      }
      case 'skipped': {
        skippedCount += 1;
        break;
      }
      default: {
        failedCount += 1;
      }
    }
  }

  return {
    cancelledCount,
    completedCount,
    failedCount,
    persistenceFailedCount,
    skippedCount,
  };
};

const logToolLoopContinue = (
  event: 'tool_loop_continue' | 'tool_loop_continue_skipped',
  assistantId: string,
  state: ChatStore,
  fields: Record<string, unknown>,
) => {
  const deferredLane = findDeferredBrowserGenerationLaneByAssistantId(
    state.deferredBrowserGenerationLanes,
    assistantId,
  );
  const resource = resolvePluginMessageResource(state, assistantId);

  void logDeferredGenerationLane(event, {
    assistantMessageId: assistantId,
    hasDeferredLane: Boolean(deferredLane),
    sameSession: !resource?.sessionId || state.activeId === resource.sessionId,
    sessionId: resource?.sessionId ?? state.activeId,
    spanId: deferredLane?.lane.spanId,
    topicId: resource?.topicId ?? state.activeTopicId,
    visible: isPluginMessageResourceActive(state, resource),
    ...fields,
  }).catch(() => undefined);
};

const logBuiltinToolSettled = (
  state: ChatStore,
  toolMessageId: string,
  payload: { apiName?: string; identifier?: string },
  outcome: string,
) => {
  const resource = resolvePluginMessageResource(state, toolMessageId);
  const assistantMessageId = resource?.message.parentId || toolMessageId;
  const match = findDeferredBrowserGenerationLaneByAssistantId(
    state.deferredBrowserGenerationLanes,
    assistantMessageId,
  );

  void logDeferredGenerationLane('builtin_tool_settled', {
    assistantMessageId,
    operation: payload.apiName,
    outcome,
    sessionId: resource?.sessionId ?? state.activeId,
    spanId: match?.lane.spanId,
    threadId: match?.lane.threadId,
    toolName: payload.identifier || payload.apiName,
    topicId: resource?.topicId ?? state.activeTopicId,
    visible: isPluginMessageResourceActive(state, resource),
  }).catch(() => undefined);
};

const createResourceDispatchContext = (
  state: ChatStore,
  resource: PluginMessageResource | undefined,
) => {
  if (!resource?.sessionId || isPluginMessageResourceActive(state, resource)) return;

  return { sessionId: resource.sessionId, topicId: resource.topicId };
};

const dispatchPluginMessage = (
  state: ChatStore,
  resource: PluginMessageResource | undefined,
  payload: Parameters<ChatStore['internal_dispatchMessage']>[0],
) => {
  const dispatchContext = createResourceDispatchContext(state, resource);
  if (dispatchContext) {
    state.internal_dispatchMessage(payload, dispatchContext);
  } else {
    state.internal_dispatchMessage(payload);
  }
};

const getPluginMessageById = (state: ChatStore, messageId: string): UIChatMessage | undefined =>
  resolvePluginMessageResource(state, messageId)?.message;

const resolveToolDiagnosticRuntimeType = (
  payload: ExecutableChatToolPayload,
): ToolDiagnosticRuntimeType => {
  if (payload.identifier === LOBE_PROVIDER_BUILTIN_IDENTIFIER) return 'delegated';
  if (payload.type === 'mcp') return 'mcp';
  if (payload.type === 'builtin') return 'builtin';
  if (payload.type === 'markdown') return 'markdown';
  if (payload.type === 'standalone') return 'standalone';
  return 'default';
};

const isAbortError = (error: unknown) => {
  const seen = new Set<unknown>();
  let current: unknown = error;

  for (let depth = 0; current && depth < 6 && !seen.has(current); depth += 1) {
    seen.add(current);
    if (current instanceof Error) {
      const message = current.message.toLowerCase();
      if (
        current.name === 'AbortError' ||
        message === 'aborterror' ||
        message.includes('user aborted') ||
        message.includes('operation was aborted')
      ) {
        return true;
      }
    }
    current = typeof current === 'object' ? (current as { cause?: unknown }).cause : undefined;
  }

  return false;
};

type MCPChatToolPayload = Omit<ChatToolPayload, 'type'> & { type: 'mcp' };
type ExecutableChatToolPayload = ChatToolPayload | MCPChatToolPayload;

export interface ChatPluginAction {
  createAssistantMessageByPlugin: (content: string, parentId: string) => Promise<void>;
  fillPluginMessageContent: (
    id: string,
    content: string,
    triggerAiMessage?: boolean,
  ) => Promise<void>;

  invokeBuiltinTool: (
    id: string,
    payload: ChatToolPayload,
    diagnosticId?: string,
  ) => Promise<ToolInvocationResult>;
  /** Moonshot-style provider builtins: echo tool arguments as tool result, then continue chat */
  invokeProviderBuiltinTool: (id: string, payload: ChatToolPayload) => Promise<string | undefined>;
  invokeDefaultTypePlugin: (id: string, payload: ChatPluginPayload) => Promise<string | undefined>;
  invokeMarkdownTypePlugin: (id: string, payload: ChatToolPayload) => Promise<void>;
  invokeMCPTypePlugin: (
    id: string,
    payload: MCPChatToolPayload,
    toolCacheDebug?: ToolCacheDebugMetadata,
    requestedDiagnosticId?: string,
  ) => Promise<ToolInvocationResult>;

  invokeStandaloneTypePlugin: (id: string, payload: ChatToolPayload) => Promise<void>;

  reInvokeToolMessage: (id: string) => Promise<void>;
  triggerAIMessage: (params: {
    contextExportCaptureId?: string;
    conversationContext?: ConversationContext;
    expectedConversationVersion?: number;
    parentId?: string;
    traceId?: string;
    threadId?: string;
    inPortalThread?: boolean;
    inSearchWorkflow?: boolean;
    toolCacheDebug?: ToolCacheDebugMetadata;
  }) => Promise<void>;
  summaryPluginContent: (id: string) => Promise<void>;

  /**
   * @deprecated V1 method
   */
  triggerToolCalls: (
    id: string,
    params?: {
      contextExportCaptureId?: string;
      expectedConversationVersion?: number;
      threadId?: string;
      inPortalThread?: boolean;
      inSearchWorkflow?: boolean;
    },
  ) => Promise<void>;
  updatePluginState: (id: string, value: any) => Promise<void>;
  updatePluginArguments: <T = any>(id: string, value: T, replace?: boolean) => Promise<void>;

  internal_addToolToAssistantMessage: (id: string, tool: ChatToolPayload) => Promise<void>;
  internal_removeToolToAssistantMessage: (id: string, tool_call_id?: string) => Promise<void>;
  /**
   * use the optimistic update value to update the message tools to database
   */
  internal_refreshToUpdateMessageTools: (id: string) => Promise<void>;

  internal_callPluginApi: (id: string, payload: ChatToolPayload) => Promise<string | undefined>;
  internal_invokeDifferentTypePlugin: (
    id: string,
    payload: ExecutableChatToolPayload,
    toolCacheDebug?: ToolCacheDebugMetadata,
    diagnosticId?: string,
  ) => Promise<ToolInvocationResult>;
  internal_togglePluginApiCalling: (
    loading: boolean,
    id?: string,
    action?: string,
    expectedAbortController?: AbortController,
  ) => AbortController | undefined;
  internal_transformToolCalls: (toolCalls: MessageToolCall[]) => ChatToolPayload[];
  internal_updatePluginError: (id: string, error: ChatMessageError) => Promise<void>;
  internal_constructToolsCallingContext: (id: string) => ToolsCallingContext | undefined;
}

const settleToolInput = async (
  get: () => ChatStore,
  messageId: string,
  identifier: string,
  save: () => Promise<{ shouldContinue: boolean; status: string }>,
) => {
  const snapshot = captureAccountMutationSnapshot(useUserStore.getState());
  const resource = resolvePluginMessageResource(get(), messageId);
  if (!snapshot || !resource?.sessionId || resource.message.plugin?.identifier !== identifier)
    throw new Error('Tool request is unavailable');

  const { sessionId, topicId, mapKey } = resource;
  const { parentId, threadId } = resource.message;
  const context: ConversationContext = {
    clearGeneration: resolveConversationClearGeneration(get(), sessionId, topicId, threadId),
    generation: get().conversationNavigationGeneration,
    sessionId,
    threadId,
    topicId,
  };
  const { shouldContinue, ...decision } = await save();
  if (!isPluginMutationCurrent(get(), snapshot, resource)) return;
  dispatchPluginMessage(get(), resource, {
    id: messageId,
    type: 'updateMessage',
    value: { content: JSON.stringify(decision) },
  });
  if (decision.status === 'approved') {
    if (identifier === KnowledgeIdentifier) {
      // The approved change may have created the first page in an empty notebook.
      void mutate(['notebook-selection', selectionKey(snapshot.scope, sessionId, topicId)]);
    }
    if (identifier === SkillLoaderManifest.identifier) void getSkillStoreState().refreshSkills();
    if (identifier === RoleIdentifier) {
      const refreshed = await Promise.allSettled([
        getAgentStoreState().internal_refreshAgentConfigIncludingSiblings(sessionId),
        getSessionStoreState().refreshSessions(),
      ]);
      if (!isPluginMutationCurrent(get(), snapshot, resource)) return;
      if (refreshed.some((item) => item.status === 'rejected')) {
        notify.error(t('conversationTools.refreshFailed', { ns: 'tool' }));
        return;
      }
    }
  }
  if (!shouldContinue || !parentId) return;

  // A decision can finish after navigation, Stop, or another send.
  const parent = currentToolParent(get().messagesMap[mapKey] ?? [], resource.message);
  if (
    !parent ||
    resolveConversationClearGeneration(get(), sessionId, topicId, threadId) !==
      context.clearGeneration
  )
    return;

  const resume = async () => {
    if (parent.groupId) {
      if (!parent.agentId || !isPluginMessageResourceActive(get(), resource)) return;
      await get().internal_processAgentMessage(
        parent.groupId,
        parent.agentId,
        parent.targetId ?? undefined,
        undefined,
        undefined,
        undefined,
        true,
      );
      return;
    }
    await get().triggerAIMessage({
      conversationContext: context,
      parentId: messageId,
      threadId: threadId ?? undefined,
      traceId: parent.traceId,
    });
  };
  logToolLoopContinue('tool_loop_continue', parentId, get(), {
    reason: identifier === SkillLoaderManifest.identifier ? 'skill_decision' : 'tool_input',
  });
  // A failed follow-up must never make a committed decision look like a failed save.
  void resume().catch(() => {
    if (!isPluginMutationCurrent(get(), snapshot, resource)) return;
    logToolLoopContinue('tool_loop_continue_skipped', parentId, get(), {
      reason:
        identifier === SkillLoaderManifest.identifier
          ? 'skill_followup_failed'
          : 'input_followup_failed',
    });
    if (isPluginMessageResourceActive(get(), resource))
      notify.error(t('skillLoader.replyFailed', { ns: 'tool' }));
  });
};

// Keep the approval action outside the store methods that builtin tool names can invoke.
export const decideSkillProposal = async (
  get: () => ChatStore,
  messageId: string,
  proposalHash: string,
  approve: boolean,
) =>
  settleToolInput(get, messageId, SkillLoaderManifest.identifier, () =>
    skillService.decideSkillProposal(messageId, proposalHash, approve),
  );

export const decideConversationTool = (get: () => ChatStore, input: DecisionInput) =>
  settleToolInput(
    get,
    input.messageId,
    input.decision.action === 'approve' || input.decision.action === 'reject'
      ? resolvePluginMessageResource(get(), input.messageId)?.message.plugin?.identifier ===
        KnowledgeIdentifier
        ? KnowledgeIdentifier
        : RoleIdentifier
      : AskUserIdentifier,
    () => conversationToolsService.decide(input),
  );

export const chatPlugin: StateCreator<
  ChatStore,
  [['zustand/devtools', never]],
  [],
  ChatPluginAction
> = (set, get, store) => ({
  createAssistantMessageByPlugin: async (content, parentId) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const requestedGeneration = get().conversationClearGeneration;
    const requestedSessionId = get().activeId;
    const requestedTopicId = get().activeTopicId;
    const isCurrentRequest = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      get().conversationClearGeneration === requestedGeneration &&
      get().activeId === requestedSessionId &&
      get().activeTopicId === requestedTopicId;
    const newMessage: CreateMessageParams = {
      content,
      parentId,
      role: 'assistant',
      sessionId: get().activeId,
      topicId: get().activeTopicId, // if there is activeTopicId，then add it to topicId
    };

    await messageService.createMessage(newMessage);
    if (isCurrentRequest()) await get().refreshMessages();
  },

  fillPluginMessageContent: async (id, content, triggerAiMessage) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const messageResource = resolvePluginMessageResource(get(), id);
    const conversationContext = createResourceConversationContext(messageResource, get());
    const invocationIsCurrent = () =>
      isPluginMutationCurrent(get(), accountMutationSnapshot, messageResource);
    const { triggerAIMessage, internal_updateMessageContent } = get();

    if (conversationContext && !isPluginMessageResourceActive(get(), messageResource)) {
      await internal_updateMessageContent(id, content, { conversationContext });
    } else {
      await internal_updateMessageContent(id, content);
    }
    if (!invocationIsCurrent()) return;

    if (triggerAiMessage && isPluginMessageResourceActive(get(), messageResource)) {
      await triggerAIMessage({ parentId: id });
    }
  },
  invokeBuiltinTool: async (id, payload, diagnosticId) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) {
      logBuiltinToolSettled(get(), id, payload, 'cancelled');
      return { data: undefined, outcome: 'cancelled', shouldContinue: false };
    }

    const { internal_togglePluginApiCalling } = get();
    const messageResource = resolvePluginMessageResource(get(), id);
    const conversationContext = createResourceConversationContext(messageResource, get());
    const params =
      payload.identifier === TopicHistoryIdentifier || isConversationTool(payload.identifier)
        ? safeParseJSON(payload.arguments)
        : JSON.parse(payload.arguments);
    const invocationGeneration = get().conversationClearGeneration;
    const abortController = internal_togglePluginApiCalling(
      true,
      id,
      n('invokeBuiltinTool/start') as string,
    );
    const isHardCancelled = () =>
      isToolBatchHardCancelled(get(), accountMutationSnapshot, invocationGeneration);
    let settledOutcome: string | undefined;

    try {
      if (payload.identifier === TopicHistoryIdentifier) {
        const retain = beginTopicHistoryRead(store, accountMutationSnapshot, messageResource);
        const parentId = messageResource?.message.parentId;
        const agentId =
          messageResource?.message.agentId ||
          (parentId && getPluginMessageById(get(), parentId)?.agentId);
        const selectAgent = agentId
          ? agentSelectors.getAgentConfigByAgentId(agentId)
          : agentSelectors.getAgentConfigById(messageResource?.sessionId ?? get().activeId);
        const enabled = selectAgent(getAgentStoreState()).plugins?.includes(TopicHistoryIdentifier);
        const result = enabled
          ? await topicService
              .runHistoryTool(
                {
                  accountScope: accountMutationSnapshot.scope,
                  apiName: payload.apiName,
                  args: params,
                  currentTopicId: messageResource ? messageResource.topicId : get().activeTopicId,
                },
                abortController?.signal,
              )
              .catch(() => ({ error: 'Topic History unavailable.' }))
          : { error: 'Topic History is disabled.' };
        if (isHardCancelled() || abortController?.signal.aborted) {
          settledOutcome = 'cancelled';
          return { data: undefined, outcome: 'cancelled', shouldContinue: false };
        }
        const data = JSON.stringify(result);
        await get().internal_updateMessageContent(id, data, { conversationContext });
        const outcome = 'error' in result ? 'failed' : 'completed';
        settledOutcome = outcome;
        const shouldContinue = !isHardCancelled() && !abortController?.signal.aborted;
        if (shouldContinue) retain?.(data);
        return { data, outcome, shouldContinue };
      }
      if (
        payload.identifier === SkillLoaderManifest.identifier ||
        isConversationTool(payload.identifier)
      ) {
        const retainKnowledge =
          payload.identifier === KnowledgeIdentifier
            ? beginTopicHistoryRead(store, accountMutationSnapshot, messageResource)
            : undefined;
        const rows = messageResource ? get().messagesMap[messageResource.mapKey] : [];
        const result =
          payload.identifier === SkillLoaderManifest.identifier
            ? await skillService.prepareSkillTool({
                apiName: payload.apiName,
                args: params,
                parentId: messageResource?.message.parentId,
                selectedIds: latestUserSkillIds(rows ?? []),
                topicId: messageResource?.topicId,
              })
            : await conversationToolsService.prepare({
                apiName: payload.apiName,
                args: params,
                identifier: payload.identifier,
                parentId: messageResource?.message.parentId ?? '',
              });
        if (isHardCancelled()) {
          settledOutcome = 'cancelled';
          return { data: undefined, outcome: 'cancelled', shouldContinue: false };
        }
        const data = JSON.stringify(result);
        await get().internal_updateMessageContent(id, data, { conversationContext });
        const outcome = 'error' in result ? 'failed' : 'completed';
        if ('data' in result) retainKnowledge?.(data);
        settledOutcome = outcome;
        return {
          data,
          outcome,
          shouldContinue:
            !isHardCancelled() &&
            !('status' in result && result.status === 'pending') &&
            !('retryBlocked' in result && result.retryBlocked),
        };
      }
      let data;
      try {
        data = await useToolStore
          .getState()
          .transformApiArgumentsToAiState(payload.apiName, params, () => !isHardCancelled());
      } catch (error) {
        if (isHardCancelled()) {
          settledOutcome = 'cancelled';
          return { data: undefined, outcome: 'cancelled', shouldContinue: false };
        }

        const err = error as Error;
        console.error(err);

        const tool = useToolStore
          .getState()
          .builtinTools.find((tool) => tool.identifier === payload.identifier);
        const schema = tool?.manifest?.api.find((api) => api.name === payload.apiName)?.parameters;

        await get().internal_updatePluginError(id, {
          type: ChatErrorType.PluginFailToTransformArguments,
          body: {
            message:
              "[plugin] fail to transform plugin arguments to ai state, it may due to model's limited tools calling capacity. You can refer to https://lobehub.com/docs/usage/tools-calling for more detail.",
            stack: err.stack,
            arguments: params,
            schema,
          },
          message: '',
        });
      }

      if (isHardCancelled()) {
        settledOutcome = 'cancelled';
        return data
          ? { data, shouldContinue: false }
          : { data: undefined, outcome: 'cancelled', shouldContinue: false };
      }

      if (!data) {
        settledOutcome = 'skipped';
        return {
          data: undefined,
          outcome: 'skipped',
          shouldContinue: false,
        };
      }

      if (conversationContext) {
        await get().internal_updateMessageContent(id, data, { conversationContext });
      } else {
        await get().internal_updateMessageContent(id, data);
      }
      if (isHardCancelled()) {
        settledOutcome = 'cancelled';
        return { data, shouldContinue: false };
      }

      // run tool api call
      // postToolCalling
      // Sandbox APIs share one action; their names would otherwise need a store
      // key each, and legacy Code Interpreter messages still say `python`.
      const action = isSandboxToolIdentifier(payload.identifier)
        ? (messageId: string, args: Record<string, unknown>) =>
            get().invokeSandboxTool(messageId, payload.apiName, args, payload.identifier, {
              groupId: messageResource?.message.groupId,
              sessionId: conversationContext?.sessionId ?? messageResource?.sessionId,
              threadId: messageResource?.message.threadId,
              topicId:
                conversationContext?.topicId !== undefined
                  ? conversationContext.topicId
                  : messageResource?.topicId,
            })
        : // @ts-ignore
          get()[payload.apiName];
      if (!action) {
        settledOutcome = 'skipped';
        return {
          data: undefined,
          outcome: 'skipped',
          shouldContinue: false,
        };
      }

      let content;

      try {
        content = JSON.parse(data);
      } catch {
        /* empty block */
      }

      if (!content) {
        settledOutcome = 'skipped';
        return {
          data: undefined,
          outcome: 'skipped',
          shouldContinue: false,
        };
      }

      const actionResult = await action(id, content, undefined, diagnosticId);
      if (isHardCancelled()) {
        settledOutcome = 'cancelled';
        return {
          data:
            actionResult && typeof actionResult === 'object' && 'data' in actionResult
              ? actionResult.data
              : data,
          shouldContinue: false,
        };
      }

      if (
        actionResult &&
        typeof actionResult === 'object' &&
        'data' in actionResult &&
        'outcome' in actionResult
      ) {
        const invocation = actionResult as ToolInvocationResult;
        settledOutcome = invocation.outcome ?? 'completed';
        return invocation;
      }

      const updatedMessage = getPluginMessageById(get(), id);
      const diagnosticError = updatedMessage?.error ?? updatedMessage?.pluginError;

      settledOutcome = diagnosticError
        ? 'failed'
        : actionResult === undefined
          ? 'skipped'
          : 'completed';
      return {
        data: diagnosticError ?? updatedMessage?.content,
        outcome: settledOutcome as ToolInvocationResult['outcome'],
        shouldContinue: actionResult === true,
      };
    } finally {
      logBuiltinToolSettled(get(), id, payload, settledOutcome ?? 'error');
      if (abortController) {
        internal_togglePluginApiCalling(
          false,
          id,
          n('invokeBuiltinTool/end') as string,
          abortController,
        );
      } else {
        internal_togglePluginApiCalling(false, id, n('invokeBuiltinTool/end') as string);
      }
    }
  },

  invokeProviderBuiltinTool: async (id, payload) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const { internal_updateMessageContent } = get();
    const messageResource = resolvePluginMessageResource(get(), id);
    const conversationContext = createResourceConversationContext(messageResource, get());
    // Kimi / Moonshot `$web_search`: submit `tool_call.function.arguments` verbatim as the
    // tool message content so the next completion can run search (see Moonshot docs).
    const content =
      typeof payload.arguments === 'string' && payload.arguments.trim().length > 0
        ? payload.arguments
        : '{}';
    if (conversationContext && !isPluginMessageResourceActive(get(), messageResource)) {
      await internal_updateMessageContent(id, content, { conversationContext });
    } else {
      await internal_updateMessageContent(id, content);
    }
    return content;
  },

  invokeDefaultTypePlugin: async (id, payload) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const { internal_callPluginApi } = get();

    const data = await internal_callPluginApi(id, payload);

    if (!data) return;

    return data;
  },

  invokeMarkdownTypePlugin: async (id, payload) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const { internal_callPluginApi } = get();

    await internal_callPluginApi(id, payload);
  },

  invokeStandaloneTypePlugin: async (id, payload) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const messageResource = resolvePluginMessageResource(get(), id);
    const conversationContext = createResourceConversationContext(messageResource, get());
    const invocationIsCurrent = () =>
      isPluginMutationCurrent(get(), accountMutationSnapshot, messageResource);
    const result = await useToolStore.getState().validatePluginSettings(payload.identifier);
    if (!result || !invocationIsCurrent()) return;

    // if the plugin settings is not valid, then set the message with error type
    if (!result.valid) {
      await messageService.updateMessageError(id, {
        body: {
          error: result.errors,
          message: '[plugin] your settings is invalid with plugin manifest setting schema',
        },
        message: t('response.PluginSettingsInvalid', { ns: 'error' }),
        type: PluginErrorType.PluginSettingsInvalid as any,
      });

      if (invocationIsCurrent()) {
        await get().refreshMessages(
          isPluginMessageResourceActive(get(), messageResource) ? undefined : conversationContext,
        );
      }
      return;
    }
  },

  reInvokeToolMessage: async (id) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const message = getPluginMessageById(get(), id);
    if (!message || message.role !== 'tool' || !message.plugin) return;

    // if there is error content, then clear the error
    if (!!message.pluginError) {
      get().internal_updateMessagePluginError(id, null);
    }

    const payload: ChatToolPayload = { ...message.plugin, id: message.tool_call_id! };

    await get().internal_invokeDifferentTypePlugin(id, payload);
  },

  triggerAIMessage: async ({
    contextExportCaptureId,
    conversationContext,
    expectedConversationVersion,
    parentId,
    traceId,
    threadId,
    inPortalThread,
    inSearchWorkflow,
    toolCacheDebug,
  }) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const { internal_coreProcessMessage } = get();

    // Pass the complete conversation to the shared context-engine truncation.
    // Pre-slicing here makes automatic tool continuations use a different
    // history boundary than the user request that produced the tool calls,
    // which breaks byte-identical prompt-cache prefixes.
    const chats = inPortalThread
      ? threadSelectors.portalAIChats(get())
      : conversationContext
        ? chatSelectors.conversationAIChats(
            conversationContext.sessionId,
            conversationContext.topicId,
            conversationContext.threadId,
          )(get())
        : chatSelectors.mainAIChats(get());

    // Skill decisions and deferred resumes may continue through a sibling tool.
    const parent = parentId ? chats.find((row) => row.id === parentId) : chats.at(-1);
    const mapKey = conversationContext
      ? messageMapKey(conversationContext.sessionId, conversationContext.topicId)
      : messageMapKey(get().activeId, get().activeTopicId);
    const history = prepareTopicHistoryContinuation(
      store,
      chats,
      mapKey,
      parent?.role === 'tool' ? parent.parentId : undefined,
    );
    const requestChats = history?.messages ?? chats;
    const finalized = await internal_coreProcessMessage(requestChats, parentId ?? chats.at(-1)!.id, {
      contextExportCaptureId,
      conversationContext,
      expectedConversationVersion,
      ...(history && { onContinuationEnqueued: history.trackOperation }),
      traceId,
      threadId: threadId ?? conversationContext?.threadId ?? undefined,
      inPortalThread,
      inSearchWorkflow,
      isToolContinuation: true,
      toolCacheDebug,
    });
    if (finalized) history?.consume();
  },

  summaryPluginContent: async (id) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const messageResource = resolvePluginMessageResource(get(), id);
    const message = isPluginMessageResourceActive(get(), messageResource)
      ? chatSelectors.getMessageById(id)(get())
      : messageResource?.message;
    if (!message || message.role !== 'tool') return;

    await get().internal_coreProcessMessage(
      [
        {
          role: 'assistant',
          content: '作为一名总结专家，请结合以上系统提示词，将以下内容进行总结：',
        },
        {
          ...message,
          content: message.content,
          role: 'assistant',
          name: undefined,
          tool_call_id: undefined,
        },
      ] as UIChatMessage[],
      message.id,
    );
  },

  triggerToolCalls: async (
    assistantId,
    {
      contextExportCaptureId,
      expectedConversationVersion,
      threadId,
      inPortalThread,
      inSearchWorkflow,
    } = {},
  ) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const invocationGeneration = get().conversationClearGeneration;
    const assistantResource = resolvePluginMessageResource(get(), assistantId);
    const invocationIsHardCancelled = () =>
      isToolBatchHardCancelled(get(), accountMutationSnapshot, invocationGeneration);
    const canRunToolBatch = () =>
      !invocationIsHardCancelled() &&
      (isPluginMessageResourceActive(get(), assistantResource) ||
        Boolean(
          findDeferredBrowserGenerationLaneByAssistantId(
            get().deferredBrowserGenerationLanes,
            assistantId,
          ),
        ));
    if (!assistantResource || !canRunToolBatch()) {
      logToolLoopContinue('tool_loop_continue_skipped', assistantId, get(), {
        reason:
          !assistantResource || invocationIsHardCancelled() ? 'not_alive' : 'batch_gated',
      });
      return;
    }
    const message = assistantResource.message;
    if (!message.tools) {
      logToolLoopContinue('tool_loop_continue_skipped', assistantId, get(), {
        reason: 'no_tools',
      });
      return;
    }
    const resolvedConversationVersion =
      expectedConversationVersion ?? (await messageService.getConversationVersion());
    if (invocationIsHardCancelled()) {
      logToolLoopContinue('tool_loop_continue_skipped', assistantId, get(), {
        reason: 'not_alive',
      });
      return;
    }

    const { cacheContinuationEnabled, toolLifecycleEnabled } =
      await toolTelemetryService.getCapabilities();
    if (invocationIsHardCancelled()) {
      logToolLoopContinue('tool_loop_continue_skipped', assistantId, get(), {
        reason: 'not_alive',
      });
      return;
    }

    const collectToolCorrelation = cacheContinuationEnabled || toolLifecycleEnabled;
    const deferredLane = findDeferredBrowserGenerationLaneByAssistantId(
      get().deferredBrowserGenerationLanes,
      assistantId,
    );
    const toolCorrelation: ToolCacheDebugMetadata | undefined = collectToolCorrelation
      ? {
          ...createToolCallSetCorrelation(message.tools.map((tool) => tool.id)),
          batchId: `tb_${nanoid(20)}`,
          continuationId: `tc_${nanoid(20)}`,
          ...(deferredLane?.lane.spanId ? { generationSpanId: deferredLane.lane.spanId } : {}),
        }
      : undefined;
    if (toolLifecycleEnabled && toolCorrelation) {
      void toolTelemetryService.reportToolBatch(toolCorrelation, 'started').catch(() => undefined);
    }

    const messagePools = message.tools.map(async (payload): Promise<ToolBatchExecutionResult> => {
      const diagnosticId = toolLifecycleEnabled ? `td_${nanoid(20)}` : undefined;
      const runtimeType = toolLifecycleEnabled
        ? resolveToolDiagnosticRuntimeType(payload)
        : undefined;
      if (invocationIsHardCancelled()) {
        return {
          data: undefined,
          diagnosticId,
          outcome: 'cancelled',
          payload,
          runtimeType,
        };
      }

      const toolMessage: CreateMessageParams = {
        content: '',
        parentId: assistantId,
        plugin: payload,
        role: 'tool',
        sessionId: assistantResource.sessionId,
        tool_call_id: payload.id,
        threadId,
        topicId: assistantResource.topicId,
        groupId: message.groupId, // Propagate groupId from parent message for group chat
      };

      const id = await get().internal_createMessage(toolMessage, {
        expectedConversationVersion: resolvedConversationVersion,
      });
      if (invocationIsHardCancelled()) {
        return {
          data: undefined,
          diagnosticId,
          id,
          outcome: 'cancelled',
          payload,
          runtimeType,
        };
      }

      if (!id) {
        return {
          data: undefined,
          diagnosticId,
          outcome: 'skipped',
          payload,
          runtimeType,
        };
      }

      try {
        const rawInvocationResult = await get().internal_invokeDifferentTypePlugin(
          id,
          payload,
          toolCorrelation,
          diagnosticId,
        );
        const invocationResult =
          rawInvocationResult &&
          typeof rawInvocationResult === 'object' &&
          'data' in rawInvocationResult
            ? rawInvocationResult
            : { data: rawInvocationResult };
        const hasResumableData = Boolean(invocationResult.data);
        if (invocationIsHardCancelled() && !hasResumableData) {
          return {
            data: undefined,
            diagnosticId,
            id,
            outcome: 'cancelled',
            payload,
            runtimeType,
          };
        }

        const updatedMessage = getPluginMessageById(get(), id);
        const outcome =
          invocationResult.outcome ??
          (updatedMessage?.error || updatedMessage?.pluginError ? 'failed' : 'completed');

        return {
          data: invocationResult.data,
          diagnosticId,
          id,
          outcome,
          payload,
          runtimeType,
          shouldContinue: invocationIsHardCancelled() ? false : invocationResult.shouldContinue,
        };
      } catch (error) {
        return {
          data: undefined,
          diagnosticId,
          id,
          outcome: invocationIsHardCancelled() || isAbortError(error) ? 'cancelled' : 'failed',
          payload,
          runtimeType,
        };
      }
    });

    const settledResults = await Promise.allSettled(messagePools).finally(async () => {
      await get().internal_toggleMessageInToolsCalling(false, assistantId);
    });

    const completedResults = settledResults.flatMap((result, index): ToolBatchExecutionResult[] => {
      if (result.status === 'fulfilled') return [result.value];

      const payload = message.tools![index] as ExecutableChatToolPayload;
      return [
        {
          data: undefined,
          diagnosticId: toolLifecycleEnabled ? `td_${nanoid(20)}` : undefined,
          outcome: isAbortError(result.reason) ? 'cancelled' : 'failed',
          payload,
          runtimeType: toolLifecycleEnabled ? resolveToolDiagnosticRuntimeType(payload) : undefined,
        },
      ];
    });
    const outcomeCounts = countToolLoopOutcomes(completedResults);
    if (invocationIsHardCancelled()) {
      logToolLoopContinue('tool_loop_continue_skipped', assistantId, get(), {
        reason: 'not_alive',
        ...outcomeCounts,
      });
      return;
    }
    let settledToolCacheDebug: ToolCacheDebugMetadata | undefined;
    if (toolCorrelation) {
      const successfulOutcomes = new Set<ToolDiagnosticTerminalOutcome>([
        'completed',
        'handed_off',
      ]);
      const resultCount = completedResults.filter(({ outcome }) =>
        successfulOutcomes.has(outcome),
      ).length;
      const failureCount = completedResults.length - resultCount;
      settledToolCacheDebug = {
        ...toolCorrelation,
        failureCount,
        resultCount,
        toolResults: completedResults.map(({ data, payload }) =>
          createToolResultDebugSummary({
            callIdHash: createToolResultDebugSummary(payload.id).valueHash,
            data,
          }),
        ),
      };

      if (toolLifecycleEnabled) {
        completedResults.forEach(({ data, diagnosticId, outcome, payload, runtimeType }) => {
          if (!diagnosticId || !runtimeType || !settledToolCacheDebug) return;

          const callIdHash = createToolResultDebugSummary(payload.id).valueHash;
          void toolTelemetryService
            .reportToolCompletion({
              callIdHash,
              correlation: settledToolCacheDebug,
              diagnosticId,
              outcome,
              result: createToolResultDebugSummary({ callIdHash, data }),
              runtimeType,
              toolNameHash: createToolResultDebugSummary(payload.apiName).valueHash,
            })
            .catch(() => undefined);
        });
        void toolTelemetryService
          .reportToolBatch(settledToolCacheDebug, 'settled')
          .catch(() => undefined);
      }
    }
    // A successful sibling must not restart a blocked retry or bypass an approval.
    const blockedRetry = completedResults.some(
      ({ outcome, payload, shouldContinue }) =>
        payload.identifier === KnowledgeIdentifier && outcome === 'failed' && shouldContinue === false,
    );
    if (
      blockedRetry ||
      completedResults.some(
        ({ outcome, payload, shouldContinue }) =>
          (payload.identifier === SkillLoaderManifest.identifier || isConversationTool(payload.identifier)) &&
          outcome === 'completed' &&
          shouldContinue === false,
      )
    ) {
      logToolLoopContinue('tool_loop_continue_skipped', assistantId, get(), {
        reason: blockedRetry ? 'knowledge_retry_blocked' : 'tool_input_pending',
        ...outcomeCounts,
      });
      if (deferredLane) get().internal_clearDurableLaneDeferred(deferredLane.key);
      return;
    }

    // Group continuations run as the proposing member in internal_processAgentMessage.
    if (
      message.groupId &&
      completedResults.some(({ payload }) => isConversationTool(payload.identifier))
    )
      return;

    const latestCompletedTool = completedResults.findLast(
      ({ data, outcome, payload, shouldContinue }) => {
        const hasResumableOutcome = ['completed', 'handed_off', 'persistence_failed'].includes(
          outcome,
        );
        const shouldResumeModel =
          shouldContinue === true || (shouldContinue !== false && hasResumableOutcome);

        return shouldResumeModel && data && !['markdown', 'standalone'].includes(payload.type);
      },
    );

    // only default type tool calls should trigger AI message
    if (!latestCompletedTool) {
      logToolLoopContinue('tool_loop_continue_skipped', assistantId, get(), {
        reason: 'no_resumable_tool',
        ...outcomeCounts,
      });
      return;
    }
    if (!shouldResumeModelAfterTools(get(), assistantResource, invocationIsHardCancelled())) {
      logToolLoopContinue('tool_loop_continue_skipped', assistantId, get(), {
        reason: 'not_visible',
        ...outcomeCounts,
      });
      return;
    }

    logToolLoopContinue('tool_loop_continue', assistantId, get(), {
      parentPresent: Boolean(latestCompletedTool.id),
      ...outcomeCounts,
    });

    const continuationContext = createResourceConversationContext(assistantResource, get());
    const traceId = chatSelectors.getTraceIdByMessageId(latestCompletedTool.id)(get());
    await get().triggerAIMessage({
      contextExportCaptureId,
      conversationContext: continuationContext
        ? { ...continuationContext, threadId: threadId ?? continuationContext.threadId ?? null }
        : undefined,
      expectedConversationVersion: resolvedConversationVersion,
      parentId: latestCompletedTool.id,
      traceId,
      threadId,
      inPortalThread,
      inSearchWorkflow,
      toolCacheDebug: cacheContinuationEnabled ? settledToolCacheDebug : undefined,
    });
  },
  updatePluginState: async (id, value) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const messageResource = resolvePluginMessageResource(get(), id);
    const conversationContext = createResourceConversationContext(messageResource, get());
    const isCurrentRequest = () =>
      isPluginMutationCurrent(get(), accountMutationSnapshot, messageResource);
    if (!isCurrentRequest()) return;
    const { refreshMessages } = get();

    // optimistic update
    dispatchPluginMessage(get(), messageResource, {
      id,
      type: 'updateMessage',
      value: { pluginState: value },
    });

    await messageService.updateMessagePluginState(id, value);
    if (isCurrentRequest()) {
      if (isPluginMessageResourceActive(get(), messageResource)) {
        await refreshMessages();
      } else {
        await refreshMessages(conversationContext);
      }
    }
  },

  updatePluginArguments: async (id, value, replace = false) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const toolMessageResource = resolvePluginMessageResource(get(), id);
    const conversationContext = createResourceConversationContext(toolMessageResource, get());
    const isCurrentRequest = () =>
      isPluginMutationCurrent(get(), accountMutationSnapshot, toolMessageResource);
    const { refreshMessages } = get();
    const toolMessage = toolMessageResource?.message;
    if (!toolMessage || !toolMessage?.tool_call_id || !isCurrentRequest()) return;

    const assistantResource = toolMessage.parentId
      ? resolvePluginMessageResource(get(), toolMessage.parentId)
      : undefined;
    let assistantMessage = assistantResource?.message;

    const prevArguments = toolMessage?.plugin?.arguments;
    const prevJson = safeParseJSON(prevArguments || '');
    const nextValue = replace ? (value as any) : merge(prevJson || {}, value);
    if (isEqual(prevJson, nextValue)) return;

    // optimistic update
    dispatchPluginMessage(get(), toolMessageResource, {
      id,
      type: 'updateMessagePlugin',
      value: { arguments: JSON.stringify(nextValue) },
    });

    // 同样需要更新 assistantMessage 的 pluginArguments
    if (assistantMessage) {
      dispatchPluginMessage(get(), assistantResource, {
        id: assistantMessage.id,
        type: 'updateMessageTools',
        tool_call_id: toolMessage?.tool_call_id,
        value: { arguments: JSON.stringify(nextValue) },
      });
      assistantMessage = getPluginMessageById(get(), assistantMessage.id);
    }

    const updateAssistantMessage = async () => {
      if (!assistantMessage) return;
      if (!isCurrentRequest()) return;
      await messageService.updateMessage(assistantMessage!.id, {
        tools: assistantMessage?.tools,
      });
    };

    await Promise.all([
      messageService.updateMessagePluginArguments(id, nextValue),
      updateAssistantMessage(),
    ]);

    if (isCurrentRequest()) {
      if (isPluginMessageResourceActive(get(), toolMessageResource)) {
        await refreshMessages();
      } else {
        await refreshMessages(conversationContext);
      }
    }
  },

  internal_addToolToAssistantMessage: async (id, tool) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const assistantResource = resolvePluginMessageResource(get(), id);
    const assistantMessage = assistantResource?.message;
    if (!assistantMessage) return;

    const { internal_refreshToUpdateMessageTools } = get();
    dispatchPluginMessage(get(), assistantResource, {
      type: 'addMessageTool',
      value: tool,
      id: assistantMessage.id,
    });

    await internal_refreshToUpdateMessageTools(id);
  },

  internal_removeToolToAssistantMessage: async (id, tool_call_id) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const messageResource = resolvePluginMessageResource(get(), id);
    const message = messageResource?.message;
    if (!message || !tool_call_id) return;

    const { internal_refreshToUpdateMessageTools } = get();

    // optimistic update
    dispatchPluginMessage(get(), messageResource, {
      type: 'deleteMessageTool',
      tool_call_id,
      id: message.id,
    });

    // update the message tools
    await internal_refreshToUpdateMessageTools(id);
  },
  internal_refreshToUpdateMessageTools: async (id) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const messageResource = resolvePluginMessageResource(get(), id);
    const conversationContext = createResourceConversationContext(messageResource, get());
    const isCurrentRequest = () =>
      isPluginMutationCurrent(get(), accountMutationSnapshot, messageResource);
    const message = messageResource?.message;
    if (!message || !message.tools || !isCurrentRequest()) return;

    const { internal_toggleMessageLoading, refreshMessages } = get();

    internal_toggleMessageLoading(true, id);
    await messageService.updateMessage(id, { tools: message.tools });
    if (!isCurrentRequest()) return;
    internal_toggleMessageLoading(false, id);

    if (isPluginMessageResourceActive(get(), messageResource)) {
      await refreshMessages();
    } else {
      await refreshMessages(conversationContext);
    }
  },

  internal_callPluginApi: async (id, payload) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const messageResource = resolvePluginMessageResource(get(), id);
    const conversationContext = createResourceConversationContext(messageResource, get());
    const { internal_updateMessageContent, refreshMessages, internal_togglePluginApiCalling } =
      get();
    let data: string;
    let abortController: AbortController | undefined;
    const invocationIsCurrent = () =>
      isPluginMutationCurrent(get(), accountMutationSnapshot, messageResource) &&
      !abortController?.signal.aborted;

    try {
      abortController = internal_togglePluginApiCalling(true, id, n('fetchPlugin/start') as string);

      const message = messageResource?.message;

      const res = await chatService.runPluginApi(payload, {
        signal: abortController?.signal,
        trace: { observationId: message?.observationId, traceId: message?.traceId },
      });
      if (!invocationIsCurrent()) return;
      data = res.text;

      // save traceId
      if (res.traceId) {
        await messageService.updateMessage(id, { traceId: res.traceId });
        if (!invocationIsCurrent()) return;
      }
    } catch (error) {
      if (!invocationIsCurrent()) return;
      console.log(error);
      const err = error as Error;

      // ignore the aborted request error
      if (!err.message.includes('The user aborted a request.')) {
        await messageService.updateMessageError(id, error as any);
        if (invocationIsCurrent()) {
          if (isPluginMessageResourceActive(get(), messageResource)) {
            await refreshMessages();
          } else {
            await refreshMessages(conversationContext);
          }
        }
      }

      data = '';
    } finally {
      if (abortController) {
        internal_togglePluginApiCalling(
          false,
          id,
          n('fetchPlugin/end') as string,
          abortController,
        );
      } else {
        internal_togglePluginApiCalling(false, id, n('fetchPlugin/end') as string);
      }
    }

    // 如果报错则结束了
    if (!data || !invocationIsCurrent()) return;

    if (conversationContext && !isPluginMessageResourceActive(get(), messageResource)) {
      await internal_updateMessageContent(id, data, { conversationContext });
    } else {
      await internal_updateMessageContent(id, data);
    }

    return data;
  },

  internal_invokeDifferentTypePlugin: async (id, payload, toolCacheDebug, diagnosticId) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) {
      return { data: undefined, outcome: 'cancelled', shouldContinue: false };
    }

    if (payload.identifier === LOBE_PROVIDER_BUILTIN_IDENTIFIER) {
      const data = await get().invokeProviderBuiltinTool(id, payload);
      return { data, outcome: 'handed_off' };
    }

    switch (payload.type) {
      case 'standalone': {
        const data = await get().invokeStandaloneTypePlugin(id, payload);
        return { data };
      }

      case 'markdown': {
        const data = await get().invokeMarkdownTypePlugin(id, payload);
        return { data };
      }

      case 'builtin': {
        const invocationResult = await get().invokeBuiltinTool(id, payload, diagnosticId);
        if (
          invocationResult &&
          typeof invocationResult === 'object' &&
          'data' in invocationResult &&
          'outcome' in invocationResult
        ) {
          return invocationResult;
        }

        const updatedMessage = getPluginMessageById(get(), id);
        const diagnosticError = updatedMessage?.error ?? updatedMessage?.pluginError;

        return {
          data: diagnosticError ?? updatedMessage?.content,
          outcome: diagnosticError
            ? 'failed'
            : invocationResult === undefined
              ? 'skipped'
              : 'completed',
          shouldContinue: invocationResult === true,
        };
      }

      case 'mcp': {
        return await get().invokeMCPTypePlugin(id, payload, toolCacheDebug, diagnosticId);
      }

      default: {
        const data = await get().invokeDefaultTypePlugin(id, payload);
        return { data };
      }
    }
  },
  invokeMCPTypePlugin: async (id, payload, toolCacheDebug, requestedDiagnosticId) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) {
      return { data: undefined, outcome: 'cancelled', shouldContinue: false };
    }

    const messageResource = resolvePluginMessageResource(get(), id);
    const { internal_togglePluginApiCalling, internal_constructToolsCallingContext } = get();
    let data: string = '';
    const diagnosticId = requestedDiagnosticId || `td_${nanoid(20)}`;
    const invocationGeneration = get().conversationClearGeneration;
    const abortController = internal_togglePluginApiCalling(
      true,
      id,
      n('fetchPlugin/start') as string,
    );
    const isHardCancelled = () =>
      isToolBatchHardCancelled(get(), accountMutationSnapshot, invocationGeneration);
    const invocationIsCurrent = () =>
      isPluginMutationCurrent(get(), accountMutationSnapshot, messageResource) &&
      !abortController?.signal.aborted;

    const reportMessagePersistenceFailure = (error: unknown) => {
      const responseError = findRPCResponseError(error);
      if (!responseError) return false;

      mcpService.reportClientRPCFailure(responseError.details, {
        attempt: 1,
        diagnosticId,
        operation: 'persist_tool_result',
        procedure: 'message.update',
        rpcEndpoint: 'lambda',
      });
      return true;
    };

    try {
      const context = internal_constructToolsCallingContext(id);
      const result = await mcpService.invokeMcpToolCall(payload, {
        diagnosticId,
        messageId: id,
        signal: abortController?.signal,
        toolCacheDebug,
        topicId: context?.topicId,
      });

      if (!result) {
        if (isHardCancelled() || abortController?.signal.aborted) {
          return { data: undefined, outcome: 'cancelled', shouldContinue: false };
        }
        return { data: undefined, outcome: 'skipped' };
      }

      data = result.content;

      if (!data) return { data: undefined, outcome: 'skipped' };

      switch (result.persistence) {
        case 'persisted': {
          dispatchPluginMessage(get(), messageResource, {
            id,
            type: 'updateMessage',
            value: { content: data, pluginError: result.pluginError },
          });
          if (result.pluginError) {
            return { data, outcome: 'failed', shouldContinue: !isHardCancelled() };
          }
          return isHardCancelled() ? { data, shouldContinue: false } : { data };
        }

        case 'superseded': {
          return { data: undefined, outcome: 'cancelled', shouldContinue: false };
        }

        case 'failed': {
          dispatchPluginMessage(get(), messageResource, {
            id,
            type: 'updateMessage',
            value: { content: data, pluginError: result.pluginError },
          });
          if (!isHardCancelled()) {
            const { notification } = await import('@/components/AntdStaticMethods');
            notification.warning({
              description: t('mcpResultPersistence.description', { ns: 'error' }),
              message: t('mcpResultPersistence.title', { ns: 'error' }),
            });
          }
          return isHardCancelled()
            ? { data, outcome: 'persistence_failed', shouldContinue: false }
            : { data, outcome: 'persistence_failed' };
        }
      }
    } catch (error) {
      const wasCancelled = !invocationIsCurrent() || isAbortError(error);
      if (!wasCancelled) {
        const messageError = createMCPChatMessageError(error, (type) =>
          t(`response.${type}`, { ns: 'error' }),
        );
        dispatchPluginMessage(get(), messageResource, {
          id,
          type: 'updateMessage',
          value: { error: messageError },
        });

        try {
          await messageService.updateMessage(
            id,
            { error: messageError },
            {
              diagnosticId,
              diagnosticOperation: 'persist_tool_result',
              showNotification: false,
            },
          );
        } catch (persistenceError) {
          reportMessagePersistenceFailure(persistenceError);
        }
      }
      return {
        data: undefined,
        outcome: wasCancelled ? 'cancelled' : 'failed',
      };
    } finally {
      internal_togglePluginApiCalling(false, id, n('fetchPlugin/end') as string, abortController);
    }
  },

  internal_togglePluginApiCalling: (loading, id, action, expectedAbortController) => {
    if (loading) {
      if (!id) return;

      window.addEventListener('beforeunload', preventLeavingFn);
      get().pluginApiAbortControllers[id]?.abort();

      const abortController = new AbortController();
      set(
        {
          pluginApiAbortControllers: {
            ...get().pluginApiAbortControllers,
            [id]: abortController,
          },
          pluginApiLoadingIds: toggleBooleanList(get().pluginApiLoadingIds, id, true),
        },
        false,
        action,
      );

      return abortController;
    }

    if (!id) {
      set({ pluginApiAbortControllers: {}, pluginApiLoadingIds: [] }, false, action);
      window.removeEventListener('beforeunload', preventLeavingFn);
      return;
    }

    const activeAbortController = get().pluginApiAbortControllers[id];
    if (expectedAbortController && activeAbortController !== expectedAbortController) {
      return activeAbortController;
    }

    const pluginApiAbortControllers = { ...get().pluginApiAbortControllers };
    delete pluginApiAbortControllers[id];
    const pluginApiLoadingIds = toggleBooleanList(get().pluginApiLoadingIds, id, false);
    set({ pluginApiAbortControllers, pluginApiLoadingIds }, false, action);

    if (pluginApiLoadingIds.length === 0) {
      window.removeEventListener('beforeunload', preventLeavingFn);
    }
  },

  internal_transformToolCalls: (toolCalls) => {
    const toolNameResolver = new ToolNameResolver();

    // Build manifests map from tool store
    const toolStoreState = useToolStore.getState();
    const manifests: Record<string, LobeChatPluginManifest> = {};

    // Get all installed plugins
    const installedPlugins = pluginSelectors.installedPlugins(toolStoreState);
    for (const plugin of installedPlugins) {
      if (plugin.manifest) {
        manifests[plugin.identifier] = plugin.manifest as LobeChatPluginManifest;
      }
    }

    // Get all builtin tools
    for (const tool of toolStoreState.builtinTools) {
      if (tool.manifest) {
        manifests[tool.identifier] = tool.manifest as LobeChatPluginManifest;
      }
    }

    return toolNameResolver.resolve(toolCalls, manifests);
  },
  internal_updatePluginError: async (id, error) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const messageResource = resolvePluginMessageResource(get(), id);
    const conversationContext = createResourceConversationContext(messageResource, get());
    const isCurrentRequest = () =>
      isPluginMutationCurrent(get(), accountMutationSnapshot, messageResource);
    if (!isCurrentRequest()) return;
    const { refreshMessages } = get();

    dispatchPluginMessage(get(), messageResource, {
      id,
      type: 'updateMessage',
      value: { error },
    });
    await messageService.updateMessage(id, { error });
    if (isCurrentRequest()) {
      if (isPluginMessageResourceActive(get(), messageResource)) {
        await refreshMessages();
      } else {
        await refreshMessages(conversationContext);
      }
    }
  },

  internal_constructToolsCallingContext: (id: string) => {
    const messageResource = resolvePluginMessageResource(get(), id);
    if (!messageResource) return;

    return {
      topicId: messageResource.topicId,
    };
  },
});
