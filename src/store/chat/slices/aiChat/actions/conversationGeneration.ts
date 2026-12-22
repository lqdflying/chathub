import { INBOX_SESSION_ID, LOADING_FLAT, MESSAGE_CANCEL_FLAT } from '@lobechat/const';
import {
  ConversationGenerationChatFamilyKinds,
  type ConversationGenerationDeferReason,
  type ConversationGenerationEvent,
  type ConversationGenerationKind,
  type ConversationGenerationOperation,
  type ConversationGenerationPhase,
} from '@lobechat/types';
import { TRPCClientError } from '@trpc/client';
import { StateCreator } from 'zustand/vanilla';

import { resolveSyncedPlanningPhaseEnteredAt } from '@/helpers/planningPhaseEnteredAt';
import {
  hashGenerationDebugClientValue,
  logDeferredGenerationLane,
  logGenerationDebugClientSafe,
} from '@/libs/logger/generationDebugClient';
import { mutateAccountSWR } from '@/libs/swr';
import { conversationGenerationService } from '@/services/conversationGeneration';
import { captureAccountMutationSnapshot, isAccountMutationCurrent } from '@/store/accountMutation';
import type { ChatStore } from '@/store/chat/store';
import type { ConversationContext } from '@/store/chat/types';
import { toggleBooleanList } from '@/store/chat/utils';
import {
  isConversationLaneDurableGenerationStopped,
  isConversationTopicDurableGenerationStopped,
  isDurableIdempotencyKeyStopped,
  recordAttachedOperationsStopped,
  recordInFlightEnqueuesForScope,
  recordStoppedDurableOperationsInMarkers,
  resolveConversationClearGeneration,
} from '@/store/chat/utils/conversationClearGeneration';
import {
  bufferInFlightGenerationEvent,
  takeInFlightGenerationEvents,
} from '@/store/chat/utils/inFlightGenerationEventBuffer';
import {
  deferredBrowserGenerationLaneKey,
  deferredBrowserGenerationLaneKeysForTopic,
  hasActiveToolCallingStream,
  hasPendingModelContinue,
  isDeferredLaneProducerAlive,
} from '@/store/chat/utils/deferredBrowserGeneration';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { messageQueueKey } from '@/store/chat/utils/messageQueue';
import { useUserStore } from '@/store/user';
import { isPendingServerToolMessage } from '@/tools/serverToolStatus';
import { setNamespace } from '@/utils/storeDebug';

import { consumeCompletedTopicHistory } from '../../plugin/topicHistoryResults';
import type { ServerGenerationOperation } from '../../topic/initialState';
import type { ConversationGenerationApplyResult } from './conversationGenerationApply';
import { logEventDropped, noteConversationGenerationAttached } from './eventDroppedDebug';

export type { ConversationGenerationApplyResult } from './conversationGenerationApply';
export { shouldPersistConversationGenerationCursor } from './conversationGenerationApply';

const n = setNamespace('durableGeneration');

/**
 * Each `syncActiveConversationGenerations` call claims a generation. After
 * `listActive` returns, a stale snapshot is discarded if a newer sync has
 * already started. Otherwise a delayed initial discovery can attach a
 * processing row that finished during SSE bootstrap.
 */
let conversationGenerationSyncGeneration = 0;

const isAuthoritativeMissingOperationError = (error: unknown): boolean => {
  if (error instanceof TRPCClientError) {
    const code = (error.data as { code?: string } | undefined)?.code;
    return code === 'NOT_FOUND';
  }
  return false;
};

// Orphaned `...` placeholders (interrupted browser turns) are only removed once
// older than this, so a live producer in another tab can still finalize them.
const ORPHAN_PLACEHOLDER_GRACE_MS = 5 * 60 * 1000;

export interface ConversationGenerationAction {
  applyConversationGenerationEvent: (
    event: ConversationGenerationEvent,
  ) => ConversationGenerationApplyResult;
  attachConversationGeneration: (operation: ServerGenerationOperation) => void;
  cancelActiveDurableOpsInScope: (options?: ConversationGenerationScope) => Promise<void>;
  cancelAndDetachDurableOps: (options?: ConversationGenerationScope) => Promise<void>;
  detachConversationGeneration: (operationId: string, conversationKey?: string) => void;
  detachDurableOps: (options?: ConversationGenerationScope) => void;
  internal_abortDeferredBrowserLanesForTopic: (
    sessionId: string,
    topicId?: string | null,
    cause?: 'clear' | 'topic_delete',
  ) => void;
  internal_clearDurableLaneDeferred: (conversationKey: string) => void;
  internal_finalizeDeferredLanePlaceholder: (conversationKey: string) => Promise<void>;
  internal_markDurableGenerating: (id: string, loading: boolean) => void;
  internal_markDurableLaneDeferred: (input: {
    assistantMessageId: string;
    reason: ConversationGenerationDeferReason;
    sessionId: string;
    spanId?: string;
    threadId?: string | null;
    toolName?: string;
    topicId?: string | null;
  }) => void;
  internal_notifyDeferredLanesLeft: (input: {
    sessionId: string;
    threadId?: string | null;
    topicId?: string | null;
    type: 'navigation' | 'visibility';
  }) => void;
  reconcileConversationGeneration: (
    operationId: string,
  ) => Promise<ConversationGenerationOperation | undefined>;
  stopDurableConversationGeneration: (
    options?: ConversationGenerationScope,
  ) => void | Promise<void>;
  syncActiveConversationGenerations: (input?: {
    reason?: 'initial' | 'session_change' | 'thread_change' | 'topic_change' | 'visibility';
  }) => Promise<void>;
}

export interface ConversationGenerationScope {
  /** Match every operation targeting a real (non-default) topic across all sessions. */
  allAccountTopics?: boolean;
  allConversations?: boolean;
  /** Match every operation in the session that targets a real (non-default) topic. */
  allSessionTopics?: boolean;
  allThreads?: boolean;
  assistantMessageIds?: string[];
  groupId?: string;
  kind?: ConversationGenerationKind | ConversationGenerationKind[];
  operationId?: string;
  sessionId?: string;
  threadId?: string | null;
  topicId?: string | null;
  /** Match operations whose topic is one of these ids (topic ids are globally unique). */
  topicIds?: string[];
}

const conversationKeyFor = (sessionId?: string | null, topicId?: string | null) =>
  messageMapKey(sessionId || '', topicId);

const hasDurableInFlightEnqueue = (state: Pick<ChatStore, 'durableInFlightEnqueues'>) =>
  Object.values(state.durableInFlightEnqueues).some((entries) => entries.length > 0);

const findAttachedOperation = (
  serverGenerationOperations: ChatStore['serverGenerationOperations'],
  operationId: string,
) =>
  Object.values(serverGenerationOperations)
    .flatMap((ops) => Object.values(ops))
    .find((item) => item.operationId === operationId);

const visibleConversationThreadId = (state: Pick<ChatStore, 'activeThreadId' | 'portalThreadId'>) =>
  state.portalThreadId ?? state.activeThreadId ?? null;

type AttachedOperationApplyBlocker = 'account' | 'stale_fence' | 'stale_generation';

const attachedOperationApplyBlocker = (
  attached: ServerGenerationOperation | undefined,
  state: ChatStore,
): AttachedOperationApplyBlocker | undefined => {
  if (!attached) return 'account';
  const accountSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
  if (
    !accountSnapshot ||
    !isAccountMutationCurrent(useUserStore.getState(), accountSnapshot) ||
    attached.userScope !== accountSnapshot.scope
  ) {
    return 'account';
  }
  if (
    attached.clearGeneration !==
    resolveConversationClearGeneration(
      state,
      attached.sessionId,
      attached.topicId,
      attached.threadId ?? null,
      attached.kind,
    )
  ) {
    return 'stale_fence';
  }
  if (attached.generation !== state.conversationNavigationGeneration) return 'stale_generation';
  return undefined;
};

const APPLIED_OWNED_RESULT: ConversationGenerationApplyResult = {
  applied: true,
  buffered: false,
  owned: true,
};

const DROPPED_OWNED_TERMINAL_RESULT: ConversationGenerationApplyResult = {
  applied: false,
  buffered: false,
  owned: true,
  recoverable: false,
};

const DROPPED_FOREIGN_RESULT: ConversationGenerationApplyResult = {
  applied: false,
  buffered: false,
  owned: false,
};

const BUFFERED_OWNED_RESULT: ConversationGenerationApplyResult = {
  applied: false,
  buffered: true,
  owned: true,
};

const conversationContextFromAttached = (
  attached: Pick<
    ServerGenerationOperation,
    'clearGeneration' | 'generation' | 'sessionId' | 'threadId' | 'topicId'
  >,
): ConversationContext => ({
  clearGeneration: attached.clearGeneration,
  generation: attached.generation,
  sessionId: attached.sessionId,
  threadId: attached.threadId ?? null,
  topicId: attached.topicId,
});

const isSyncAttachableConversationGenerationStatus = (
  status: ConversationGenerationOperation['status'],
) => status === 'pending' || status === 'processing';

const refreshAttachedConversation = async (
  get: () => ChatStore,
  attached?: Pick<
    ServerGenerationOperation,
    'clearGeneration' | 'generation' | 'sessionId' | 'threadId' | 'topicId'
  >,
) => {
  if (attached?.sessionId) {
    await get().refreshMessages(conversationContextFromAttached(attached));
    const snapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (snapshot) {
      await get().refreshTopic({
        accountMutationSnapshot: snapshot,
        containerId: attached.sessionId,
      });
      return;
    }
  }
  await Promise.all([get().refreshMessages(), get().refreshTopic()]);
};

const matchesOperationScope = (
  operation: ServerGenerationOperation,
  options: ConversationGenerationScope | undefined,
  state: ChatStore,
) => {
  if (options?.operationId && operation.operationId !== options.operationId) return false;
  if (options?.allAccountTopics) {
    // Account-wide topic delete: every real-topic operation across sessions,
    // preserving the virtual default topic (null topicId).
    if (!operation.topicId) return false;
  } else if (options?.allSessionTopics) {
    // Session-wide topic delete: every real-topic operation in the session,
    // preserving the virtual default topic (null topicId).
    if (!operation.topicId) return false;
    if (operation.sessionId !== (options?.sessionId ?? state.activeId)) return false;
  } else if (options?.topicIds) {
    // Topic ids are globally unique, so a bulk-delete scope matches by topic
    // alone; operations on the (virtual) default topic have no topicId and are
    // never part of a topic deletion set.
    if (!operation.topicId || !options.topicIds.includes(operation.topicId)) return false;
  } else if (!options?.allConversations) {
    if (operation.sessionId !== (options?.sessionId ?? state.activeId)) return false;
    if ((operation.topicId ?? null) !== (options?.topicId ?? state.activeTopicId ?? null)) {
      return false;
    }
  }
  if (options?.groupId && operation.groupId !== options.groupId) return false;
  if (options?.kind) {
    const kinds = Array.isArray(options.kind) ? options.kind : [options.kind];
    if (!kinds.includes(operation.kind)) return false;
  }
  if (
    options?.assistantMessageIds &&
    (!operation.assistantMessageId ||
      !options.assistantMessageIds.includes(operation.assistantMessageId))
  ) {
    return false;
  }
  if (!options?.allThreads) {
    const threadId =
      options && Object.hasOwn(options, 'threadId')
        ? options.threadId
        : visibleConversationThreadId(state);
    if ((operation.threadId ?? null) !== (threadId ?? null)) return false;
  }
  return true;
};

// Inbox is SQL NULL. A queue handoff can arrive while a different assistant is visible.
const operationSession = (operation: ConversationGenerationOperation, activeId: string) =>
  operation.sessionId === null
    ? operation.groupId || INBOX_SESSION_ID
    : operation.sessionId || activeId;

const matchesActiveServerOperationScope = (
  operation: ConversationGenerationOperation,
  options: ConversationGenerationScope | undefined,
  state: ChatStore,
) => {
  const attachedLike: ServerGenerationOperation = {
    assistantMessageId: operation.assistantMessageId || undefined,
    clearGeneration: 0,
    generation: 0,
    groupId: operation.groupId || undefined,
    kind: operation.kind,
    lane: operation.lane,
    operationId: operation.id,
    sessionId: operationSession(operation, state.activeId),
    threadId: operation.threadId ?? undefined,
    topicId: operation.topicId ?? undefined,
    userScope: '',
  };

  return matchesOperationScope(attachedLike, options, state);
};

const topicExistsInMaps = (
  topicMaps: ChatStore['topicMaps'],
  sessionId: string,
  topicId?: string | null,
) => {
  if (!topicId) return true;
  const topics = topicMaps[sessionId];
  if (topics === undefined) return true;
  if (topics.length === 0) return false;
  return topics.some((topic) => topic.id === topicId);
};

export const conversationGeneration: StateCreator<
  ChatStore,
  [['zustand/devtools', never]],
  [],
  ConversationGenerationAction
> = (set, get, store) => ({
  applyConversationGenerationEvent: (event): ConversationGenerationApplyResult => {
    const state = get();
    // Queue changes do not consume a stream revision. The new job can start
    // without an attached browser, including while a different topic is open.
    if (event.type === 'queue') {
      const account = captureAccountMutationSnapshot(useUserStore.getState());
      const { assistantMessageId, lane, laneGeneration, previousLane, sessionId, started } =
        event.payload;
      const topicId = typeof event.payload.topicId === 'string' ? event.payload.topicId : undefined;
      const threadId =
        typeof event.payload.threadId === 'string' ? event.payload.threadId : undefined;
      if (
        !account ||
        typeof sessionId !== 'string' ||
        (account.scope.startsWith('user:') && account.scope !== `user:${event.userId}`)
      ) {
        return DROPPED_FOREIGN_RESULT;
      }
      void mutateAccountSWR(messageQueueKey(account.scope, { sessionId, threadId, topicId })).catch(
        console.error,
      );
      const moved = !!topicId && typeof previousLane === 'string';
      const sourceKey = conversationKeyFor(sessionId, null);
      const source = moved
        ? state.serverGenerationOperations[sourceKey]?.[event.operationId]
        : undefined;
      if (moved) {
        void mutateAccountSWR(messageQueueKey(account.scope, { sessionId })).catch(console.error);
        if (!started && source?.lane === previousLane) {
          get().detachConversationGeneration(event.operationId, sourceKey);
          if (source.assistantMessageId)
            get().internal_markDurableGenerating(source.assistantMessageId, false);
        }
      }
      if (
        !started ||
        (!moved && typeof assistantMessageId !== 'string') ||
        typeof lane !== 'string' ||
        typeof laneGeneration !== 'number'
      )
        return APPLIED_OWNED_RESULT;
      const ref = { lane, laneGeneration, operationId: event.operationId };
      if (
        moved &&
        (isConversationLaneDurableGenerationStopped(state, sessionId, null, null, {
          operationId: event.operationId,
        }) ||
          isConversationTopicDurableGenerationStopped(state, sessionId, null, {
            operationId: event.operationId,
          }))
      ) {
        void conversationGenerationService.cancel(event.operationId).catch(() => undefined);
        return DROPPED_OWNED_TERMINAL_RESULT;
      }
      if (
        isConversationLaneDurableGenerationStopped(state, sessionId, topicId, threadId, ref) ||
        isConversationTopicDurableGenerationStopped(state, sessionId, topicId, ref) ||
        (!source && !topicExistsInMaps(state.topicMaps, sessionId, topicId))
      )
        return DROPPED_OWNED_TERMINAL_RESULT;
      const operation: ServerGenerationOperation = {
        ...ref,
        assistantMessageId: typeof assistantMessageId === 'string' ? assistantMessageId : undefined,
        clearGeneration: resolveConversationClearGeneration(state, sessionId, topicId, threadId),
        generation: state.conversationNavigationGeneration,
        kind:
          event.payload.kind === 'continue' || event.payload.kind === 'regenerate'
            ? event.payload.kind
            : 'chat',
        revision: 0,
        sessionId,
        threadId,
        topicId,
        userScope: account.scope,
      };
      get().attachConversationGeneration(operation);
      void refreshAttachedConversation(get, operation).catch(console.error);
      return APPLIED_OWNED_RESULT;
    }
    let attached = findAttachedOperation(state.serverGenerationOperations, event.operationId);
    if (!attached) {
      if (hasDurableInFlightEnqueue(state)) {
        bufferInFlightGenerationEvent(event);
        return BUFFERED_OWNED_RESULT;
      }
      logEventDropped(event.operationId, 'not_attached', event.type);
      return DROPPED_FOREIGN_RESULT;
    }
    const isTerminal = event.type === 'done' || event.type === 'error';
    let applyBlocker = attachedOperationApplyBlocker(attached, state);
    if (applyBlocker === 'stale_generation' && isTerminal) {
      get().attachConversationGeneration(attached);
      attached = findAttachedOperation(get().serverGenerationOperations, event.operationId);
      applyBlocker = attachedOperationApplyBlocker(attached, get());
    }
    if (applyBlocker || !attached) {
      if (isTerminal && (applyBlocker === 'stale_fence' || applyBlocker === 'stale_generation')) {
        logEventDropped(event.operationId, applyBlocker, event.type, event.revision);
      }
      return DROPPED_OWNED_TERMINAL_RESULT;
    }
    if (attached.revision !== undefined && event.revision <= attached.revision) {
      logEventDropped(event.operationId, 'stale_revision', event.type, event.revision);
      return DROPPED_OWNED_TERMINAL_RESULT;
    }

    const payload = event.payload || {};
    const nextPhase =
      typeof payload.phase === 'string' ? (payload.phase as ConversationGenerationPhase) : undefined;
    const nextPhaseEnteredAt =
      typeof payload.phaseEnteredAt === 'string' ? payload.phaseEnteredAt : undefined;

    set(
      (current) => ({
        serverGenerationOperations: Object.fromEntries(
          Object.entries(current.serverGenerationOperations).map(([key, operations]) => [
            key,
            operations[event.operationId]
              ? {
                  ...operations,
                  [event.operationId]: {
                    ...operations[event.operationId],
                    revision: event.revision,
                    ...(nextPhase !== undefined ? { phase: nextPhase } : {}),
                    ...(nextPhaseEnteredAt !== undefined
                      ? { phaseEnteredAt: nextPhaseEnteredAt }
                      : nextPhase && nextPhase !== 'planning'
                        ? { phaseEnteredAt: undefined }
                        : {}),
                  },
                }
              : operations,
          ]),
        ),
      }),
      false,
      n('applyRevision', { operationId: event.operationId, revision: event.revision }),
    );

    const dispatchContext = attached
      ? { sessionId: attached.sessionId, topicId: attached.topicId }
      : undefined;
    let assistantMessageId = attached?.assistantMessageId;

    if (event.type === 'snapshot') {
      if (payload.assistantMessageId && payload.assistantMessageId !== assistantMessageId) {
        if (assistantMessageId) get().internal_markDurableGenerating(assistantMessageId, false);
        get().internal_markDurableGenerating(payload.assistantMessageId as string, true);
        set(
          (current) => {
            const serverGenerationOperations = { ...current.serverGenerationOperations };
            for (const [key, ops] of Object.entries(serverGenerationOperations)) {
              const currentOp = ops[event.operationId];
              if (!currentOp) continue;
              serverGenerationOperations[key] = {
                ...ops,
                [event.operationId]: {
                  ...currentOp,
                  assistantMessageId: payload.assistantMessageId as string,
                },
              };
            }
            return { serverGenerationOperations };
          },
          false,
          n('applyAssistantId'),
        );
        assistantMessageId = payload.assistantMessageId as string;
      }
      const shouldRefreshMessages =
        Boolean(payload.assistantMessageId) ||
        payload.phase === 'tools' ||
        payload.phase === 'planning' ||
        payload.stopReason === 'tool_cap' ||
        Boolean(payload.tools);
      if (shouldRefreshMessages) {
        void refreshAttachedConversation(get, attached);
      }
      if (assistantMessageId && (payload.content !== undefined || payload.reasoning)) {
        get().internal_dispatchMessage(
          {
            id: assistantMessageId,
            type: 'updateMessage',
            value: {
              ...(payload.content !== undefined ? { content: payload.content as string } : {}),
              ...(payload.reasoning ? { reasoning: payload.reasoning as any } : {}),
            },
          },
          dispatchContext,
        );
      }
      if (payload.title && payload.topicId) {
        const topicId = payload.topicId as string;
        const title = payload.title as string;
        set(
          (current) => ({
            topicMaps: Object.fromEntries(
              Object.entries(current.topicMaps).map(([containerId, topics]) => [
                containerId,
                topics.map((topic) => (topic.id === topicId ? { ...topic, title } : topic)),
              ]),
            ),
          }),
          false,
          n('applyTitleSnapshot'),
        );
      }
      if (payload.translate && payload.messageId) {
        get().internal_dispatchMessage(
          {
            id: payload.messageId as string,
            key: 'translate',
            type: 'updateMessageExtra',
            value: payload.translate,
          },
          dispatchContext,
        );
      }
    }

    if (event.type === 'done' || event.type === 'error') {
      if (event.type === 'done' && payload.status === 'succeeded') {
        consumeCompletedTopicHistory(store, event.operationId);
      }
      void hashGenerationDebugClientValue(event.operationId).then((operationHash) => {
        logGenerationDebugClientSafe('event_applied_terminal', {
          operationHash,
          type: event.type,
        });
      });
      if (assistantMessageId) {
        get().internal_markDurableGenerating(assistantMessageId, false);
      }
      if (attached?.groupId) {
        get().internal_toggleSupervisorLoading(false, attached.groupId);
      }
      get().detachConversationGeneration(event.operationId);
      void refreshAttachedConversation(get, attached);
    }
    return APPLIED_OWNED_RESULT;
  },

  attachConversationGeneration: (operation) => {
    const state = get();
    const accountSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (
      !accountSnapshot ||
      !isAccountMutationCurrent(useUserStore.getState(), accountSnapshot) ||
      operation.userScope !== accountSnapshot.scope
    ) {
      return;
    }
    const clearGeneration =
      operation.clearGeneration ??
      resolveConversationClearGeneration(
        state,
        operation.sessionId,
        operation.topicId,
        operation.threadId ?? null,
        operation.kind,
      );
    if (
      clearGeneration !==
      resolveConversationClearGeneration(
        state,
        operation.sessionId,
        operation.topicId,
        operation.threadId ?? null,
        operation.kind,
      )
    ) {
      return;
    }

    const attached = {
      ...operation,
      clearGeneration,
      generation: state.conversationNavigationGeneration,
    };
    const key = conversationKeyFor(attached.sessionId, attached.topicId);
    const operations = state.serverGenerationOperations[key] || {};
    // Save Topic moves the same operation. An older listActive response must
    // never put it back in the default conversation.
    if (
      !attached.topicId &&
      findAttachedOperation(state.serverGenerationOperations, attached.operationId)?.topicId
    )
      return;
    const defaultKey = conversationKeyFor(attached.sessionId, null);
    const moved = attached.topicId
      ? state.serverGenerationOperations[defaultKey]?.[attached.operationId]
      : undefined;
    if (moved) {
      get().detachConversationGeneration(attached.operationId, defaultKey);
      if (moved.assistantMessageId)
        get().internal_markDurableGenerating(moved.assistantMessageId, false);
    }
    const { laneGeneration } = attached;
    if (
      laneGeneration !== undefined &&
      Object.values(operations).some(
        (item) => item.lane === attached.lane && (item.laneGeneration ?? 0) > laneGeneration,
      )
    )
      return;
    const current = operations[attached.operationId] ?? moved;
    // A snapshot can advance the tool loop while listActive is in flight.
    // Keep that progress while rebasing the attachment to the current navigation.
    if (
      current?.revision !== undefined &&
      attached.revision !== undefined &&
      current.revision > attached.revision
    ) {
      attached.assistantMessageId = current.assistantMessageId;
      attached.phase = current.phase;
      attached.phaseEnteredAt = current.phaseEnteredAt;
      attached.revision = current.revision;
    }

    // A reconnect can skip the snapshot that moved a tool loop to its next assistant.
    const replaced = Object.values(operations).filter(
      (item) =>
        (item.operationId === attached.operationId || item.lane === attached.lane) &&
        item.assistantMessageId !== attached.assistantMessageId,
    );
    for (const item of replaced) {
      if (item.assistantMessageId) {
        get().internal_markDurableGenerating(item.assistantMessageId, false);
      }
    }
    set(
      (state) => ({
        serverGenerationOperations: {
          ...state.serverGenerationOperations,
          [key]: {
            ...Object.fromEntries(
              Object.entries(state.serverGenerationOperations[key] || {}).filter(
                ([, item]) => item.lane !== operation.lane,
              ),
            ),
            [attached.operationId]: attached,
          },
        },
      }),
      false,
      n('attach', { operationId: attached.operationId }),
    );
    noteConversationGenerationAttached(attached.operationId);
    if (attached.assistantMessageId) {
      get().internal_markDurableGenerating(attached.assistantMessageId, true);
    }
    const bufferedEvents = takeInFlightGenerationEvents(attached.operationId);
    for (const bufferedEvent of bufferedEvents) {
      get().applyConversationGenerationEvent(bufferedEvent);
    }
  },

  cancelActiveDurableOpsInScope: async (options) => {
    const state = get();
    // Fence in-flight enqueues AND already-attached operations matching the
    // scope BEFORE the first await. In-flight server operations are invisible
    // to the listActive snapshot below, and an attached operation whose
    // best-effort cancel fails or is lost must stay fenced so a rediscovering
    // sync cannot reattach it.
    set(
      (current) => {
        const withInFlight = recordInFlightEnqueuesForScope(current, {
          allAccountTopics: options?.allAccountTopics,
          allConversations: options?.allConversations,
          allSessionTopics: options?.allSessionTopics,
          allThreads: options?.allThreads,
          kinds: options?.kind
            ? Array.isArray(options.kind)
              ? options.kind
              : [options.kind]
            : undefined,
          sessionId:
            options?.allConversations || options?.allAccountTopics
              ? undefined
              : (options?.sessionId ?? state.activeId),
          threadId:
            options?.allThreads || options?.allConversations
              ? undefined
              : options && Object.hasOwn(options, 'threadId')
                ? options.threadId
                : visibleConversationThreadId(state),
          topicId:
            options?.allConversations ||
            options?.topicIds ||
            options?.allSessionTopics ||
            options?.allAccountTopics
              ? undefined
              : (options?.topicId ?? state.activeTopicId ?? null),
          topicIds: options?.topicIds,
        });
        const attachedInScope = Object.values(current.serverGenerationOperations)
          .flatMap((items) => Object.values(items))
          .filter((operation) => matchesOperationScope(operation, options, current));

        return recordAttachedOperationsStopped(
          { conversationLaneStopMarkers: withInFlight.conversationLaneStopMarkers },
          attachedInScope,
        );
      },
      false,
      n('cancelActive/fenceScopedOperations'),
    );
    try {
      const activeOps = (await conversationGenerationService.listActive({
        quiet: true,
      })) as ConversationGenerationOperation[];
      const scoped = activeOps.filter((operation) =>
        matchesActiveServerOperationScope(operation, options, state),
      );
      if (scoped.length > 0) {
        set(
          (current) => {
            let conversationLaneStopMarkers = current.conversationLaneStopMarkers;
            for (const operation of scoped) {
              const sessionId = operationSession(operation, state.activeId);
              const stoppedOperations = [
                {
                  idempotencyKey: operation.idempotencyKey,
                  lane: operation.lane,
                  laneGeneration: operation.laneGeneration,
                  operationId: operation.id,
                },
              ];
              const nextMarkers = recordStoppedDurableOperationsInMarkers(
                { conversationLaneStopMarkers },
                sessionId,
                stoppedOperations,
                operation.topicId,
                operation.threadId ?? null,
              );
              conversationLaneStopMarkers = nextMarkers.conversationLaneStopMarkers;
            }
            return { conversationLaneStopMarkers };
          },
          false,
          n('cancelActive/recordStoppedMarkers'),
        );
      }
      await Promise.allSettled(
        scoped.map((operation) => conversationGenerationService.cancel(operation.id)),
      );
    } catch {
      // Best-effort server cancel for detached durable ops.
    }
    await get().cancelAndDetachDurableOps(options);
  },

  cancelAndDetachDurableOps: async (options) => {
    const state = get();
    const operations = Object.values(state.serverGenerationOperations)
      .flatMap((items) => Object.values(items))
      .filter((operation) => matchesOperationScope(operation, options, state));

    await Promise.allSettled(
      operations.map((operation) => conversationGenerationService.cancel(operation.operationId)),
    );
    for (const operation of operations) {
      if (operation.assistantMessageId) {
        get().internal_markDurableGenerating(operation.assistantMessageId, false);
      }
      if (operation.groupId) {
        get().internal_toggleSupervisorLoading(false, operation.groupId);
      }
      get().detachConversationGeneration(operation.operationId);
    }
  },

  detachConversationGeneration: (operationId, conversationKey) => {
    set(
      (state) => {
        const serverGenerationOperations = { ...state.serverGenerationOperations };
        const keys = conversationKey ? [conversationKey] : Object.keys(serverGenerationOperations);
        for (const key of keys) {
          const current = serverGenerationOperations[key];
          if (!current?.[operationId]) continue;
          const remaining = { ...current };
          delete remaining[operationId];
          if (Object.keys(remaining).length === 0) delete serverGenerationOperations[key];
          else serverGenerationOperations[key] = remaining;
        }
        return { serverGenerationOperations };
      },
      false,
      n('detach', { operationId }),
    );
  },

  detachDurableOps: (options) => {
    const state = get();
    const operations = Object.values(state.serverGenerationOperations)
      .flatMap((items) => Object.values(items))
      .filter((operation) => matchesOperationScope(operation, options, state));

    for (const operation of operations) {
      if (operation.assistantMessageId) {
        get().internal_markDurableGenerating(operation.assistantMessageId, false);
      }
      if (operation.groupId) {
        get().internal_toggleSupervisorLoading(false, operation.groupId);
      }
      get().detachConversationGeneration(operation.operationId);
    }
  },

  internal_markDurableGenerating: (id, loading) => {
    set(
      {
        chatLoadingIds: toggleBooleanList(get().chatLoadingIds, id, loading),
      },
      false,
      n(loading ? 'generating/start' : 'generating/end', { id }),
    );
  },

  internal_markDurableLaneDeferred: ({
    assistantMessageId,
    reason,
    sessionId,
    spanId,
    toolName,
    topicId,
    threadId,
  }) => {
    const conversationKey = deferredBrowserGenerationLaneKey(sessionId, topicId, threadId);
    set(
      (state) => ({
        deferredBrowserGenerationLanes: {
          ...state.deferredBrowserGenerationLanes,
          [conversationKey]: {
            assistantMessageId,
            reason,
            spanId,
            threadId: threadId ?? null,
            toolName,
          },
        },
      }),
      false,
      n('deferredLane/mark', { conversationKey, reason }),
    );
    void logDeferredGenerationLane('deferred_lane_marked', {
      assistantMessageId,
      reason,
      sessionId,
      spanId,
      threadId,
      toolName,
      topicId,
    });
  },

  internal_clearDurableLaneDeferred: (conversationKey) => {
    set(
      (state) => {
        if (!state.deferredBrowserGenerationLanes[conversationKey]) return state;
        const deferredBrowserGenerationLanes = { ...state.deferredBrowserGenerationLanes };
        delete deferredBrowserGenerationLanes[conversationKey];
        return { deferredBrowserGenerationLanes };
      },
      false,
      n('deferredLane/clear', { conversationKey }),
    );
  },

  internal_abortDeferredBrowserLanesForTopic: (sessionId, topicId, cause = 'topic_delete') => {
    const keys = deferredBrowserGenerationLaneKeysForTopic(
      get().deferredBrowserGenerationLanes,
      sessionId,
      topicId,
    );
    if (keys.length === 0) return;

    const ids = new Set<string>();
    for (const key of keys) {
      const lane = get().deferredBrowserGenerationLanes[key];
      if (!lane) continue;
      ids.add(lane.assistantMessageId);
      void logDeferredGenerationLane('deferred_lane_aborted', {
        assistantMessageId: lane.assistantMessageId,
        producerAlive: isDeferredLaneProducerAlive(get(), lane.assistantMessageId),
        reason: lane.reason,
        sessionId,
        spanId: lane.spanId,
        threadId: lane.threadId,
        toolName: lane.toolName,
        topicId,
        type: cause,
      });
    }
    for (const messageId of ids) {
      const laneKey = get().chatLoadingLaneByMessageId[messageId];
      if (laneKey) {
        get().chatLoadingAbortControllersByLane[laneKey]?.abort(MESSAGE_CANCEL_FLAT);
      }
      get().internal_toggleChatLoading(false, messageId, n('deferredLane/abortTopic') as string);
    }
    for (const key of keys) {
      get().internal_clearDurableLaneDeferred(key);
    }
  },

  internal_notifyDeferredLanesLeft: ({ sessionId, topicId, threadId, type }) => {
    const keys =
      threadId === undefined
        ? deferredBrowserGenerationLaneKeysForTopic(
            get().deferredBrowserGenerationLanes,
            sessionId,
            topicId,
          )
        : [deferredBrowserGenerationLaneKey(sessionId, topicId, threadId)].filter(
            (key) => get().deferredBrowserGenerationLanes[key],
          );

    for (const key of keys) {
      const lane = get().deferredBrowserGenerationLanes[key];
      if (!lane) continue;
      void logDeferredGenerationLane('deferred_lane_left', {
        assistantMessageId: lane.assistantMessageId,
        producerAlive: isDeferredLaneProducerAlive(get(), lane.assistantMessageId),
        reason: lane.reason,
        sessionId,
        spanId: lane.spanId,
        threadId: lane.threadId,
        toolName: lane.toolName,
        topicId,
        type,
      });
    }
  },

  internal_finalizeDeferredLanePlaceholder: async (conversationKey) => {
    const deferred = get().deferredBrowserGenerationLanes[conversationKey];
    if (!deferred) return;
    if (isDeferredLaneProducerAlive(get(), deferred.assistantMessageId)) {
      return;
    }

    // Never clear loading on a leftover LOADING_FLAT row: that is the white
    // circle. Only drop the marker after persist wrote real content.
    const mapKey = conversationKeyFor(get().activeId, get().activeTopicId);
    const message = (get().messagesMap[mapKey] || []).find(
      (item) => item.id === deferred.assistantMessageId && item.role === 'assistant',
    );
    if (!message || message.content === LOADING_FLAT) return;

    get().internal_clearDurableLaneDeferred(conversationKey);
    await logDeferredGenerationLane('deferred_placeholder_finalized', {
      assistantMessageId: deferred.assistantMessageId,
      reason: deferred.reason,
      sessionId: get().activeId,
      spanId: deferred.spanId,
      threadId: deferred.threadId,
      toolName: deferred.toolName,
      topicId: get().activeTopicId,
    });
  },

  reconcileConversationGeneration: async (operationId) => {
    const existingAttached = findAttachedOperation(get().serverGenerationOperations, operationId);
    if (
      existingAttached &&
      (existingAttached.generation !== get().conversationNavigationGeneration ||
        existingAttached.clearGeneration !==
          resolveConversationClearGeneration(
            get(),
            existingAttached.sessionId,
            existingAttached.topicId,
            existingAttached.threadId ?? null,
            existingAttached.kind,
          ))
    ) {
      get().attachConversationGeneration(existingAttached);
    }
    let operation: ConversationGenerationOperation | undefined;
    try {
      operation = (await conversationGenerationService.getOperation(
        operationId,
      )) as ConversationGenerationOperation;
    } catch (error) {
      if (!isAuthoritativeMissingOperationError(error)) {
        return;
      }
    }
    const attached = findAttachedOperation(get().serverGenerationOperations, operationId);
    if (!operation) {
      if (attached?.assistantMessageId) {
        get().internal_markDurableGenerating(attached.assistantMessageId, false);
      }
      if (attached?.groupId) {
        get().internal_toggleSupervisorLoading(false, attached.groupId);
      }
      get().detachConversationGeneration(operationId);
      await refreshAttachedConversation(get, attached);
      return;
    }
    if (operation.status === 'cancelling') {
      if (attached?.assistantMessageId) {
        get().internal_markDurableGenerating(attached.assistantMessageId, false);
      }
      if (attached?.groupId) {
        get().internal_toggleSupervisorLoading(false, attached.groupId);
      }
      get().detachConversationGeneration(operationId);
      return operation;
    }
    if (isSyncAttachableConversationGenerationStatus(operation.status)) return operation;

    if (attached?.assistantMessageId) {
      get().internal_markDurableGenerating(attached.assistantMessageId, false);
    }
    if (attached?.groupId) {
      get().internal_toggleSupervisorLoading(false, attached.groupId);
    }
    if (operation.status === 'succeeded') consumeCompletedTopicHistory(store, operationId);
    get().detachConversationGeneration(operationId);
    void hashGenerationDebugClientValue(operationId).then((operationHash) => {
      logGenerationDebugClientSafe('event_applied_terminal', {
        operationHash,
        type: operation.status === 'failed' ? 'error' : 'done',
      });
    });
    await refreshAttachedConversation(
      get,
      attached ??
        (operation.sessionId
          ? {
              clearGeneration: resolveConversationClearGeneration(
                get(),
                operation.sessionId,
                operation.topicId,
                operation.threadId ?? null,
              ),
              generation: get().conversationNavigationGeneration,
              sessionId: operation.sessionId,
              threadId: operation.threadId ?? undefined,
              topicId: operation.topicId ?? undefined,
            }
          : undefined),
    );
    return operation;
  },

  stopDurableConversationGeneration: async (options) => {
    const { activeId, activeTopicId } = get();
    await get().cancelActiveDurableOpsInScope({
      ...options,
      kind: options?.kind ?? ConversationGenerationChatFamilyKinds,
    });

    // Stop detaches before the final event can refresh a pending tool card.
    const state = get();
    if (state.activeId !== activeId || state.activeTopicId !== activeTopicId) return;
    const visible = state.messagesMap[conversationKeyFor(activeId, activeTopicId)];
    if (visible?.some(isPendingServerToolMessage)) await state.refreshMessages();
  },

  syncActiveConversationGenerations: async (input) => {
    const syncGeneration = ++conversationGenerationSyncGeneration;
    // Snapshot the visible lane before listActive. A first-send adopt flips
    // activeTopicId and starts this sync; attach can land while the snapshot
    // is in flight. Evicting those post-start ids drops the terminal `done`.
    const startedState = get();
    const startedSessionId = startedState.activeId;
    const startedTopicId = startedState.activeTopicId ?? null;
    const startedThreadId = visibleConversationThreadId(startedState);
    const attachedAtStart = new Set(
      Object.values(
        startedState.serverGenerationOperations[
          conversationKeyFor(startedSessionId, startedTopicId)
        ] || {},
      )
        .filter((operation) => (operation.threadId ?? null) === startedThreadId)
        .map((operation) => operation.operationId),
    );

    const operations = (await conversationGenerationService.listActive()) as Array<
      ConversationGenerationOperation & { assistantMessageId?: string | null }
    >;
    if (syncGeneration !== conversationGenerationSyncGeneration) {
      return;
    }
    const { activeId, activeTopicId, conversationNavigationGeneration, topicMaps } = get();
    const accountSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    const currentScope = accountSnapshot?.scope;
    const visibleThreadId = visibleConversationThreadId(get());
    if (currentScope && activeId && (!input || input.reason === 'visibility')) {
      // A reset skips older queue notifications when the stream resumes at the live tail.
      void mutateAccountSWR(
        messageQueueKey(currentScope, {
          sessionId: activeId,
          threadId: get().activeThreadId,
          topicId: activeTopicId,
        }),
      ).catch(console.error);
    }
    const activeOperationIds = new Set<string>();
    let attachedCount = 0;
    let fencedCancelCount = 0;
    for (const operation of operations) {
      const operationSessionId = operationSession(operation, activeId);
      const saved =
        operation.topicId &&
        get().serverGenerationOperations[conversationKeyFor(operationSessionId, null)]?.[
          operation.id
        ];
      if (
        isDurableIdempotencyKeyStopped(get(), operation.idempotencyKey) ||
        isConversationLaneDurableGenerationStopped(
          get(),
          operationSessionId,
          operation.topicId,
          operation.threadId ?? null,
          {
            idempotencyKey: operation.idempotencyKey,
            lane: operation.lane,
            laneGeneration: operation.laneGeneration,
            operationId: operation.id,
          },
        ) ||
        isConversationTopicDurableGenerationStopped(get(), operationSessionId, operation.topicId, {
          idempotencyKey: operation.idempotencyKey,
          lane: operation.lane,
          laneGeneration: operation.laneGeneration,
          operationId: operation.id,
        })
      ) {
        if (isSyncAttachableConversationGenerationStatus(operation.status)) {
          fencedCancelCount += 1;
          await conversationGenerationService.cancel(operation.id).catch(() => undefined);
        }
        continue;
      }
      const visible =
        operationSessionId === activeId &&
        (operation.topicId ?? null) === (activeTopicId ?? null) &&
        (operation.threadId ?? null) === visibleThreadId;
      if (visible || saved) {
        if (visible) activeOperationIds.add(operation.id);
        if (
          !currentScope ||
          !isSyncAttachableConversationGenerationStatus(operation.status) ||
          (!saved && !topicExistsInMaps(topicMaps, operationSessionId, operation.topicId))
        ) {
          continue;
        }
        const operationClearGeneration = resolveConversationClearGeneration(
          get(),
          operationSessionId,
          operation.topicId,
          operation.threadId ?? null,
          operation.kind,
        );
        const attached = findAttachedOperation(get().serverGenerationOperations, operation.id);
        get().attachConversationGeneration({
          assistantMessageId: operation.assistantMessageId || undefined,
          clearGeneration: operationClearGeneration,
          generation: conversationNavigationGeneration,
          groupId: operation.groupId || undefined,
          kind: operation.kind,
          lane: operation.lane,
          laneGeneration: operation.laneGeneration,
          operationId: operation.id,
          phase: operation.phase ?? undefined,
          phaseEnteredAt: resolveSyncedPlanningPhaseEnteredAt({
            attached,
            operation,
          }),
          revision: operation.revision,
          sessionId: operationSessionId,
          threadId: operation.threadId || undefined,
          topicId: operation.topicId || undefined,
          userScope: currentScope,
        });
        attachedCount += 1;
        if (operation.kind === 'group_supervisor' && operation.groupId) {
          get().internal_toggleSupervisorLoading(true, operation.groupId);
        }
      }
    }

    const attachedForCurrentLane = Object.values(
      get().serverGenerationOperations[conversationKeyFor(activeId, activeTopicId)] || {},
    ).filter((operation) => (operation.threadId ?? null) === visibleThreadId);
    let detachedTerminal = false;
    let detachedCount = 0;
    let keptPostStartAttachCount = 0;
    for (const operation of attachedForCurrentLane) {
      if (activeOperationIds.has(operation.operationId)) continue;
      if (!attachedAtStart.has(operation.operationId)) {
        keptPostStartAttachCount += 1;
        continue;
      }
      // Leftover: reconcile instead of detach. Still-running jobs stay
      // attached; finished or missing jobs refresh the persisted answer.
      await get().reconcileConversationGeneration(operation.operationId);
      if (
        !findAttachedOperation(get().serverGenerationOperations, operation.operationId)
      ) {
        detachedTerminal = true;
        detachedCount += 1;
      }
    }
    if (detachedTerminal) {
      await Promise.all([get().refreshMessages(), get().refreshTopic()]);
    }

    // Orphan cleanup runs whether or not something detached: the dead row may
    // belong to the turn whose local operation was just detached above. A
    // browser-run turn interrupted before producing content (Stop, closed tab,
    // or a pre-fix client that dropped a finished reply on navigation) leaves a
    // `...` row with no live producer, rendered as a dead empty bubble forever.
    // Remove it once old enough that no live producer can still finalize it.
    const visibleMessages = get().messagesMap[conversationKeyFor(activeId, activeTopicId)] || [];
    const attachedAssistantIds = new Set(
      Object.values(
        get().serverGenerationOperations[conversationKeyFor(activeId, activeTopicId)] || {},
      )
        .filter((operation) => (operation.threadId ?? null) === visibleThreadId)
        .map((operation) => operation.assistantMessageId)
        .filter((id): id is string => !!id),
    );
    const orphanedPlaceholders = visibleMessages.filter(
      (message) =>
        message.role === 'assistant' &&
        message.content === LOADING_FLAT &&
        // a row carrying tool calls is a mid-tool turn, not a dead placeholder
        !(message.tools && message.tools.length > 0) &&
        !get().chatLoadingIds.includes(message.id) &&
        !get().messageInToolsCallingIds.includes(message.id) &&
        !hasActiveToolCallingStream(get().toolCallingStreamIds[message.id]) &&
        !attachedAssistantIds.has(message.id) &&
        typeof message.createdAt === 'number' &&
        Date.now() - message.createdAt > ORPHAN_PLACEHOLDER_GRACE_MS,
    );
    for (const placeholder of orphanedPlaceholders) {
      logGenerationDebugClientSafe('orphan_deleted', {
        ageMs:
          typeof placeholder.createdAt === 'number'
            ? Math.max(0, Date.now() - placeholder.createdAt)
            : undefined,
        messageHash: await hashGenerationDebugClientValue(placeholder.id),
      });
      await get()
        .internal_deleteMessage(placeholder.id)
        .catch(() => undefined);
    }
    if (orphanedPlaceholders.length > 0) {
      await Promise.all([get().refreshMessages(), get().refreshTopic()]);
    } else if (!detachedTerminal) {
      const hasLoadingPlaceholder = visibleMessages.some(
        (message) => message.role === 'assistant' && message.content === LOADING_FLAT,
      );
      if (hasLoadingPlaceholder && activeOperationIds.size === 0) {
        await Promise.all([get().refreshMessages(), get().refreshTopic()]);
      }
    }

    const currentConversationKey = deferredBrowserGenerationLaneKey(
      activeId,
      activeTopicId,
      visibleThreadId,
    );
    const deferredLaneCount = Object.keys(get().deferredBrowserGenerationLanes).length;
    let resumedTools = false;
    let resumedModel = false;
    const deferredLane = get().deferredBrowserGenerationLanes[currentConversationKey];
    if (deferredLane) {
      const deferredMessage = visibleMessages.find(
        (message) => message.id === deferredLane.assistantMessageId && message.role === 'assistant',
      );
      const chatLoading = get().chatLoadingIds.includes(deferredLane.assistantMessageId);
      const toolsCalling = get().messageInToolsCallingIds.includes(deferredLane.assistantMessageId);
      const streamFlags = get().toolCallingStreamIds?.[deferredLane.assistantMessageId];
      const streamActive = hasActiveToolCallingStream(streamFlags);
      const attached = attachedAssistantIds.has(deferredLane.assistantMessageId);
      const deferredStillProducing =
        isDeferredLaneProducerAlive(get(), deferredLane.assistantMessageId) || attached;
      const hasPendingTools =
        Boolean(deferredMessage?.tools && deferredMessage.tools.length > 0) &&
        !visibleMessages.some(
          (message) =>
            message.role === 'tool' && message.parentId === deferredLane.assistantMessageId,
        );
      const pendingModelContinue = hasPendingModelContinue(
        visibleMessages,
        deferredLane.assistantMessageId,
      );
      const resumeFields = {
        assistantMessageId: deferredLane.assistantMessageId,
        reason: deferredLane.reason,
        sessionId: activeId,
        spanId: deferredLane.spanId,
        threadId: deferredLane.threadId,
        toolName: deferredLane.toolName,
        topicId: activeTopicId,
      };
      if (!deferredStillProducing && hasPendingTools) {
        resumedTools = true;
        await logDeferredGenerationLane('deferred_lane_resumed', {
          ...resumeFields,
          outcome: 'resume_tools',
        });
        get().internal_toggleMessageInToolsCalling(true, deferredLane.assistantMessageId);
        await get()
          .triggerToolCalls(deferredLane.assistantMessageId, {
            inPortalThread: Boolean(get().portalThreadId),
            threadId: visibleThreadId ?? undefined,
          })
          .catch(console.error);
      } else if (!deferredStillProducing && pendingModelContinue) {
        const lastTool = [...visibleMessages]
          .reverse()
          .find(
            (message) =>
              message.role === 'tool' && message.parentId === deferredLane.assistantMessageId,
          );
        resumedModel = true;
        await logDeferredGenerationLane('deferred_lane_resumed', {
          ...resumeFields,
          outcome: 'resume_model',
        });
        await get()
          .triggerAIMessage({
            conversationContext: {
              clearGeneration: resolveConversationClearGeneration(
                get(),
                activeId,
                activeTopicId,
                visibleThreadId,
              ),
              generation: get().conversationNavigationGeneration,
              sessionId: activeId,
              threadId: visibleThreadId,
              topicId: activeTopicId,
            },
            inPortalThread: Boolean(get().portalThreadId),
            parentId: lastTool?.id,
            threadId: visibleThreadId ?? undefined,
          })
          .catch(console.error);
      } else if (
        !deferredStillProducing &&
        deferredMessage &&
        deferredMessage.content !== LOADING_FLAT
      ) {
        await logDeferredGenerationLane('deferred_lane_resumed', {
          ...resumeFields,
          outcome: 'finalize',
        });
        await get().internal_finalizeDeferredLanePlaceholder(currentConversationKey);
      } else {
        await logDeferredGenerationLane('deferred_lane_resumed', {
          ...resumeFields,
          attached,
          chatLoading,
          outcome: deferredStillProducing ? 'still_producing' : 'loading_flat',
          pendingModelContinue,
          pendingTools: hasPendingTools,
          streamActive,
          streamFlagCount: Array.isArray(streamFlags) ? streamFlags.length : 0,
          toolsCalling,
        });
      }
    }

    const topicHash = activeTopicId
      ? await hashGenerationDebugClientValue(activeTopicId)
      : undefined;
    logGenerationDebugClientSafe('sync_summary', {
      activeCount: operations.length,
      attachedCount,
      deferredLaneCount,
      detachedCount,
      fencedCancelCount,
      keptPostStartAttachCount,
      orphanDeleted: orphanedPlaceholders.length,
      reason: input?.reason,
      resumedModel,
      resumedTools,
      topicHash,
    });
  },
});
