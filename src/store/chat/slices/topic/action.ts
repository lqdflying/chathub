/* eslint-disable sort-keys-fix/sort-keys-fix, typescript-sort-keys/interface */
// Note: To make the code more logic and readable, we just disable the auto sort key eslint rule
// DON'T REMOVE THE FIRST LINE
import { MESSAGE_CANCEL_FLAT } from '@lobechat/const';
import { chainSummaryTitle } from '@lobechat/prompts';
import { type CodeInterpreterFileItem, TraceNameMap, UIChatMessage } from '@lobechat/types';
import { nanoid } from '@lobechat/utils';
import { exportJSONFile } from '@lobechat/utils/client';
import isEqual from 'fast-deep-equal';
import { t } from 'i18next';
import { produce } from 'immer';
import { SWRResponse } from 'swr';
import { StateCreator } from 'zustand/vanilla';

import { message } from '@/components/AntdStaticMethods';
import { LOADING_FLAT } from '@/const/message';
import { idGenerator } from '@/database/utils/idGenerator';
import { conversationGenerationRequestKey } from '@/helpers/conversationGenerationIdempotency';
import { isClientDurableConversationGenerationEnabled } from '@/helpers/durableConversationGeneration';
import { buildTopicExport } from '@/helpers/topicExport';
import { mutateAccountSWR, useClientDataSWR } from '@/libs/swr';
import { chatService } from '@/services/chat';
import {
  asConversationGenerationOperation,
  conversationGenerationService,
  tryEnqueueConversationGeneration,
} from '@/services/conversationGeneration';
import { messageService } from '@/services/message';
import { topicService } from '@/services/topic';
import { CreateTopicParams } from '@/services/topic/type';
import {
  captureAccountMutationSnapshot,
  captureSensitiveAccountMutationSnapshot,
  isAccountMutationCurrent,
} from '@/store/accountMutation';
import type { AccountMutationSnapshot } from '@/store/accountMutation';
import { getAgentStoreState } from '@/store/agent';
import type { ChatStore } from '@/store/chat';
import type { ChatStoreState } from '@/store/chat/initialState';
import {
  bumpTopicScopedClearGeneration,
  isConversationClearFenceCurrent,
  laneScopedClearKey,
  markConversationTopicDurableGenerationStopped,
  resolveConversationClearGeneration,
  trackDurableEnqueue,
  untrackDurableEnqueue,
} from '@/store/chat/utils/conversationClearGeneration';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { buildPendingTopicClientIdKey } from '@/store/chat/utils/pendingTopicClientId';
import { enqueueTitleSummaryPersistence } from '@/store/chat/utils/titleSummaryOperation';
import { globalHelpers } from '@/store/global/helpers';
import { draftNotebookScope, moveNotebookSelection } from '@/store/knowledgeBase/selection';
import { useSessionStore } from '@/store/session';
import { sessionSelectors } from '@/store/session/selectors';
import { getSkillSelectionKey, getSkillStoreState, skillSelectors } from '@/store/skill';
import { useUserStore } from '@/store/user';
import { authSelectors, systemAgentSelectors } from '@/store/user/selectors';
import { ChatTopic } from '@/types/topic';
import { normalizeTopic } from '@/utils/client/topic';
import { merge } from '@/utils/merge';
import { setNamespace } from '@/utils/storeDebug';

import { chatSelectors } from '../message/selectors';
import { ChatTopicDispatch, topicReducer } from './reducer';
import { topicSelectors } from './selectors';

const n = setNamespace('t');

const isGroupTopic = ({ activeSessionType }: ChatStoreState) =>
  activeSessionType === 'group' ||
  (activeSessionType === undefined &&
    sessionSelectors.isCurrentSessionGroupSession(useSessionStore.getState()));

interface TopicDeletionFenceTarget {
  sessionId: string;
  topicIds: string[];
}

type DurableCancellationScope = NonNullable<
  Parameters<ChatStore['cancelActiveDurableOpsInScope']>[0]
>;

/**
 * Bulk topic deletion is a destructive workflow: before the first server
 * await, install a topic-scoped epoch bump + tombstone for every known target
 * topic (which also collects already-registered in-flight enqueue keys and
 * attached operations into the markers), then run scoped server cancellation.
 * Producers re-check the resolved clear fence before registering or attaching,
 * so work that races this fence is rejected instead of orphaned.
 *
 * `cancellationScopes` lets session-wide / account-wide deletes cancel durable
 * work for topic ids the client has not loaded (or that were created in another
 * tab after the map was fetched); when omitted, cancellation falls back to a
 * per-target `topicIds` scope.
 */
const fenceTopicsForDeletion = async (
  set: (partial: (state: ChatStore) => Partial<ChatStore>, replace?: false, name?: string) => void,
  get: () => ChatStore,
  targets: TopicDeletionFenceTarget[],
  cancellationScopes?: DurableCancellationScope[],
) => {
  const scopedTargets = targets.filter((target) => target.topicIds.length > 0);
  if (scopedTargets.length > 0) {
    set(
      (state) => {
        let conversationScopedClearGenerations = state.conversationScopedClearGenerations;
        let conversationLaneStopMarkers = state.conversationLaneStopMarkers;

        for (const { sessionId, topicIds } of scopedTargets) {
          for (const topicId of topicIds) {
            const current = {
              ...state,
              conversationLaneStopMarkers,
              conversationScopedClearGenerations,
            };
            conversationScopedClearGenerations = bumpTopicScopedClearGeneration(
              current,
              sessionId,
              topicId,
            ).conversationScopedClearGenerations;
            conversationLaneStopMarkers = markConversationTopicDurableGenerationStopped(
              current,
              sessionId,
              topicId,
            ).conversationLaneStopMarkers;
          }
        }

        return { conversationLaneStopMarkers, conversationScopedClearGenerations };
      },
      false,
      n('fenceTopicsForDeletion'),
    );
  }

  const scopes: DurableCancellationScope[] =
    cancellationScopes ??
    scopedTargets.map(({ sessionId, topicIds }) => ({ allThreads: true, sessionId, topicIds }));
  if (scopes.length === 0) return;
  await Promise.all(scopes.map((scope) => get().cancelActiveDurableOpsInScope(scope)));
};

const SWR_USE_FETCH_TOPIC = 'SWR_USE_FETCH_TOPIC';
const SWR_USE_SEARCH_TOPIC = 'SWR_USE_SEARCH_TOPIC';

const topicLoadingOperations = new Map<string, Set<string>>();

const getTopicLoadingOperationKey = (
  scope: string,
  ownershipInvalidationGeneration: number,
  conversationClearGeneration: number,
  conversationNavigationGeneration: number,
  containerId: string,
  topicId: string,
): string =>
  `${scope}:${ownershipInvalidationGeneration}:${conversationClearGeneration}:${conversationNavigationGeneration}:${containerId}:${topicId}`;

const acquireTopicLoadingOperation = (loadingOperationKey: string, operationId: string): void => {
  const operations = topicLoadingOperations.get(loadingOperationKey) ?? new Set<string>();
  operations.add(operationId);
  topicLoadingOperations.set(loadingOperationKey, operations);
};

const releaseTopicLoadingOperation = (loadingOperationKey: string, operationId: string): void => {
  const operations = topicLoadingOperations.get(loadingOperationKey);
  if (!operations?.delete(operationId)) return;
  if (operations.size > 0) return;

  topicLoadingOperations.delete(loadingOperationKey);
};

const hasTopicLoadingOperation = (loadingOperationKey: string): boolean => {
  return (topicLoadingOperations.get(loadingOperationKey)?.size ?? 0) > 0;
};

const hasCurrentTopicLoadingOperation = (
  state: Pick<
    ChatStore,
    'activeId' | 'conversationClearGeneration' | 'conversationNavigationGeneration'
  >,
  topicId: string,
): boolean => {
  const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
  if (!accountMutationSnapshot || !state.activeId) return true;

  const loadingOperationKey = getTopicLoadingOperationKey(
    accountMutationSnapshot.scope,
    accountMutationSnapshot.ownershipInvalidationGeneration,
    state.conversationClearGeneration,
    state.conversationNavigationGeneration,
    state.activeId,
    topicId,
  );

  return hasTopicLoadingOperation(loadingOperationKey);
};

interface TopicRefreshContext {
  accountMutationSnapshot: AccountMutationSnapshot;
  containerId: string;
}

export interface ChatTopicAction {
  favoriteTopic: (id: string, favState: boolean) => Promise<void>;
  openNewTopicOrSaveTopic: () => Promise<void>;
  refreshTopic: (context?: TopicRefreshContext) => Promise<void>;
  removeAllTopics: () => Promise<void>;
  removeSessionTopics: () => Promise<void>;
  removeGroupTopics: (groupId: string) => Promise<void>;
  removeTopic: (id: string) => Promise<void>;
  removeUnstarredTopic: () => Promise<void>;
  saveToTopic: (sessionId?: string, groupId?: string) => Promise<string | undefined>;
  createTopic: (
    sessionId?: string,
    groupId?: string,
    expectedConversationVersion?: number,
    clientTopicId?: string,
  ) => Promise<string | undefined>;

  autoRenameTopicTitle: (id: string) => Promise<void>;
  duplicateTopic: (id: string) => Promise<void>;
  createTopicExportFile: (
    id: string | undefined,
    title: string,
  ) => Promise<CodeInterpreterFileItem | undefined>;
  exportTopic: (id: string | undefined, title: string) => Promise<void>;
  summaryTopicTitle: (topicId: string, messages: UIChatMessage[]) => Promise<void>;
  switchTopic: (id?: string, skipRefreshMessage?: boolean) => Promise<void>;
  updateTopicTitle: (id: string, title: string) => Promise<void>;
  useFetchTopics: (
    enable: boolean,
    sessionId?: string,
    groupId?: string,
  ) => SWRResponse<ChatTopic[]>;
  useSearchTopics: (
    keywords?: string,
    sessionId?: string,
    groupId?: string,
  ) => SWRResponse<ChatTopic[]>;

  internal_updateTopicTitleInSummary: (id: string, title: string) => void;
  internal_updateTopicLoading: (id: string, loading: boolean) => void;
  internal_createTopic: (
    params: CreateTopicParams,
    expectedConversationVersion?: number,
  ) => Promise<string | undefined>;
  internal_updateTopic: (id: string, data: Partial<ChatTopic>) => Promise<void>;
  internal_dispatchTopic: (payload: ChatTopicDispatch, action?: any, sessionId?: string) => void;
}

export const chatTopic: StateCreator<
  ChatStore,
  [['zustand/devtools', never]],
  [],
  ChatTopicAction
> = (set, get) => ({
  // create
  openNewTopicOrSaveTopic: async () => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    const { switchTopic, saveToTopic, refreshMessages, activeTopicId } = get();
    const hasTopic = !!activeTopicId;

    if (hasTopic) switchTopic();
    else {
      await saveToTopic();
      if (isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot)) {
        await refreshMessages();
      }
    }
  },

  createTopic: async (sessionId, groupId, expectedConversationVersion, clientTopicId) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    const requestedGeneration = get().conversationClearGeneration;
    const { activeId, activeSessionType, internal_createTopic } = get();
    if (!accountMutationSnapshot || !activeId) return;
    const creatingTopicId = `topic-create-${nanoid(8)}`;
    const containerId =
      activeSessionType === 'group' ? groupId || activeId : sessionId || activeId;
    const pendingKey = buildPendingTopicClientIdKey(
      accountMutationSnapshot.scope,
      containerId,
      requestedGeneration,
    );
    const pendingTopicClientIds = get().pendingTopicClientIds;
    const messages = chatSelectors.activeBaseChats(get());
    const reusedIntent = pendingTopicClientIds[pendingKey];
    const stableClientTopicId =
      clientTopicId ?? reusedIntent?.id ?? idGenerator('topics');
    const topicMessageIds = reusedIntent?.topicMessageIds.length
      ? reusedIntent.topicMessageIds
      : messages.map((item) => item.id);
    if (!pendingTopicClientIds[pendingKey]) {
      set(
        {
          pendingTopicClientIds: {
            ...pendingTopicClientIds,
            [pendingKey]: {
              id: stableClientTopicId,
              topicMessageIds,
            },
          },
        },
        false,
        n('creatingTopic/clientId'),
      );
    }
    const isPersistenceCurrent = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      get().conversationClearGeneration === requestedGeneration;
    const clearCurrentTopicCreation = () => {
      if (get().creatingTopicId !== creatingTopicId) return;

      set({ creatingTopic: false, creatingTopicId: undefined }, false, n('creatingTopic/end'));
    };

    set({ creatingTopic: true, creatingTopicId }, false, n('creatingTopic/start'));
    try {
      const topicId = await internal_createTopic(
        {
          clientId: stableClientTopicId,
          id: stableClientTopicId,
          title: t('defaultTitle', { ns: 'topic' }),
          messages: topicMessageIds,
          ...(activeSessionType === 'group'
            ? { groupId: groupId || activeId }
            : { sessionId: sessionId || activeId }),
        },
        expectedConversationVersion,
      );
      if (!isPersistenceCurrent()) return;

      if (topicId) {
        set(
          (state) => {
            if (!state.pendingTopicClientIds[pendingKey]) return state;

            const nextPendingTopicClientIds = { ...state.pendingTopicClientIds };
            delete nextPendingTopicClientIds[pendingKey];
            return { pendingTopicClientIds: nextPendingTopicClientIds };
          },
          false,
          n('creatingTopic/clientId/clear'),
        );
      }

      return topicId;
    } finally {
      clearCurrentTopicCreation();
    }
  },

  saveToTopic: async (sessionId, groupId) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    // if there is no message, stop
    const messages = chatSelectors.activeBaseChats(get());
    if (messages.length === 0) return;

    const { activeId, activeSessionType, summaryTopicTitle, internal_createTopic } = get();
    const requestedGeneration = get().conversationClearGeneration;
    const isCurrentRequest = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      get().conversationClearGeneration === requestedGeneration &&
      get().activeId === activeId;

    // 1. create topic and bind these messages
    const topicId = await internal_createTopic({
      title: t('defaultTitle', { ns: 'topic' }),
      messages: messages.map((m) => m.id),
      ...(activeSessionType === 'group'
        ? { groupId: groupId || activeId }
        : { sessionId: sessionId || activeId }),
    });
    if (!topicId || !isCurrentRequest()) return;

    get().internal_updateTopicLoading(topicId, true);
    // 2. auto summary topic Title
    // we don't need to wait for summary, just let it run async
    summaryTopicTitle(topicId, messages);

    // Clear supervisor todos for temporary topic in current container after saving
    try {
      const { activeId, activeSessionType } = get();
      let isGroupSession = activeSessionType === 'group';
      if (activeSessionType === undefined) {
        const sessionStore = useSessionStore.getState();
        isGroupSession = sessionSelectors.isCurrentSessionGroupSession(sessionStore);
      }

      if (isGroupSession) {
        set(
          produce((state: ChatStoreState) => {
            state.supervisorTodos[messageMapKey(groupId || activeId, null)] = [];
          }),
          false,
          n('resetSupervisorTodosOnSaveToTopic', { groupId: groupId || activeId }),
        );
      }
    } catch (error) {
      if (process.env.NODE_ENV !== 'production') {
        console.error('Failed to reset supervisor todos on save to topic:', error);
      }
    }

    return topicId;
  },

  duplicateTopic: async (id) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    const requestedGeneration = get().conversationClearGeneration;
    const requestedContainerId = get().activeId;
    if (!accountMutationSnapshot || !requestedContainerId) return;
    const isCurrentRequest = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      get().conversationClearGeneration === requestedGeneration &&
      get().activeId === requestedContainerId;

    const expectedConversationVersion = await messageService.getConversationVersion();
    if (!isCurrentRequest()) return;

    const topic = topicSelectors.getTopicById(id)(get());
    if (!topic) return;

    const newTitle = t('duplicateTitle', { ns: 'chat', title: topic?.title });
    const loadingMessageKey = `duplicateTopic-${requestedGeneration}-${id}`;

    message.loading({
      content: t('duplicateLoading', { ns: 'topic' }),
      key: loadingMessageKey,
      duration: 0,
    });

    let newTopicId: string;
    try {
      newTopicId = await topicService.cloneTopic(id, newTitle, {
        expectedConversationVersion,
      });
    } finally {
      if (isCurrentRequest()) message.destroy(loadingMessageKey);
    }
    if (!isCurrentRequest()) return;

    await get().refreshTopic();
    if (!isCurrentRequest()) return;

    message.success(t('duplicateSuccess', { ns: 'topic' }));

    await get().switchTopic(newTopicId);
  },

  createTopicExportFile: async (id, title) => {
    const account = captureSensitiveAccountMutationSnapshot(useUserStore.getState());
    const state = get();
    if (!account || !state.activeId) return;

    const hideLoading = message.loading(t('actions.creatingLink', { ns: 'topic' }), 0);
    try {
      const file = await topicService.createExportFile(
        id
          ? { accountScope: account.scope, topicId: id }
          : {
              accountScope: account.scope,
              containerId: state.activeId,
              isGroup: isGroupTopic(state),
              title,
              topicId: null,
            },
      );
      if (isAccountMutationCurrent(useUserStore.getState(), account)) return file;
    } catch {
      if (isAccountMutationCurrent(useUserStore.getState(), account)) {
        message.error(t('actions.exportFailed', { ns: 'topic' }));
      }
    } finally {
      hideLoading?.();
    }
  },

  exportTopic: async (id, title) => {
    const account = captureSensitiveAccountMutationSnapshot(useUserStore.getState());
    const { activeId } = get();
    if (!account || !activeId) return;

    try {
      // An unopened topic has no cached transcript. Use the same scoped, redacted read as chat.
      const rows = isGroupTopic(get())
        ? await messageService.getGroupMessages(activeId, id)
        : await messageService.getMessages(activeId, id);
      if (!isAccountMutationCurrent(useUserStore.getState(), account)) return;

      const { data, filename } = buildTopicExport(id ?? null, title, rows);
      exportJSONFile(data, filename);
    } catch {
      if (isAccountMutationCurrent(useUserStore.getState(), account)) {
        message.error(t('actions.exportFailed', { ns: 'topic' }));
      }
    }
  },
  // update
  summaryTopicTitle: async (topicId, messages) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    const requestedGeneration = get().conversationClearGeneration;
    const requestedContainerId = get().activeId;
    if (!accountMutationSnapshot || !requestedContainerId) return;
    const requestedScope = accountMutationSnapshot.scope;
    // Full clear fence (global + topic tombstone): topic deletion never bumps
    // the global epoch, so only the resolved fence detects it before the
    // in-flight key is registered or a returned operation is attached.
    const requestedClearFence = resolveConversationClearGeneration(
      get(),
      requestedContainerId,
      topicId,
      null,
      'topic_title',
    );

    const topic = get().topicMaps[requestedContainerId]?.find((item) => item.id === topicId);
    if (!topic) return;

    const previousOperation = get().topicTitleSummaryOperations[topicId];
    previousOperation?.abortController.abort();
    if (previousOperation) {
      releaseTopicLoadingOperation(
        previousOperation.loadingOperationKey,
        previousOperation.operationId,
      );
    }

    const operationId = `topic-summary-${nanoid(8)}`;
    const abortController = new AbortController();
    const originalTitle = previousOperation?.originalTitle ?? topic.title;
    const loadingOperationKey = getTopicLoadingOperationKey(
      accountMutationSnapshot.scope,
      accountMutationSnapshot.ownershipInvalidationGeneration,
      requestedGeneration,
      get().conversationNavigationGeneration,
      requestedContainerId,
      topicId,
    );
    const isCurrentTopicRequest = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      get().conversationClearGeneration === requestedGeneration &&
      get().activeId === requestedContainerId &&
      isConversationClearFenceCurrent(
        get(),
        requestedClearFence,
        requestedContainerId,
        topicId,
        null,
        'topic_title',
      ) &&
      get().topicTitleSummaryOperations[topicId]?.operationId === operationId;
    const updateOwnedTitle = (title: string) => {
      set(
        (state) => {
          const operation = state.topicTitleSummaryOperations[topicId];
          if (operation?.operationId !== operationId) return state;

          const topics = state.topicMaps[requestedContainerId] || [];
          return {
            topicMaps: {
              ...state.topicMaps,
              [requestedContainerId]: topics.map((item) =>
                item.id === topicId ? { ...item, title } : item,
              ),
            },
            topicTitleSummaryOperations: {
              ...state.topicTitleSummaryOperations,
              [topicId]: { ...operation, displayedTitle: title },
            },
          };
        },
        false,
        n('summaryTopicTitle/update', { operationId, requestedContainerId, topicId }),
      );
    };
    const finishOwnedOperation = (restoreOriginalTitle: boolean) => {
      releaseTopicLoadingOperation(loadingOperationKey, operationId);
      const shouldClearLoading = !hasCurrentTopicLoadingOperation(get(), topicId);
      set(
        (state) => {
          const operation = state.topicTitleSummaryOperations[topicId];
          if (operation?.operationId !== operationId) {
            if (!shouldClearLoading || !state.topicLoadingIds.includes(topicId)) return state;

            return {
              topicLoadingIds: state.topicLoadingIds.filter((id) => id !== topicId),
            };
          }

          const nextOperations = { ...state.topicTitleSummaryOperations };
          delete nextOperations[topicId];

          const topics = state.topicMaps[requestedContainerId] || [];
          const nextTopics = restoreOriginalTitle
            ? topics.map((item) =>
                item.id === topicId && item.title === operation.displayedTitle
                  ? { ...item, title: operation.originalTitle }
                  : item,
              )
            : topics;

          return {
            topicLoadingIds: shouldClearLoading
              ? state.topicLoadingIds.filter((id) => id !== topicId)
              : state.topicLoadingIds,
            topicMaps:
              nextTopics === topics
                ? state.topicMaps
                : { ...state.topicMaps, [requestedContainerId]: nextTopics },
            topicTitleSummaryOperations: nextOperations,
          };
        },
        false,
        n('summaryTopicTitle/finish', { operationId, requestedContainerId, topicId }),
      );
    };

    acquireTopicLoadingOperation(loadingOperationKey, operationId);
    set(
      (state) => ({
        topicLoadingIds: state.topicLoadingIds.includes(topicId)
          ? state.topicLoadingIds
          : [...state.topicLoadingIds, topicId],
        topicMaps: {
          ...state.topicMaps,
          [requestedContainerId]: (state.topicMaps[requestedContainerId] || []).map((item) =>
            item.id === topicId ? { ...item, title: LOADING_FLAT } : item,
          ),
        },
        topicTitleSummaryOperations: {
          ...state.topicTitleSummaryOperations,
          [topicId]: {
            abortController,
            containerId: requestedContainerId,
            displayedTitle: LOADING_FLAT,
            loadingOperationKey,
            operationId,
            originalTitle,
          },
        },
      }),
      false,
      n('summaryTopicTitle/start', { operationId, requestedContainerId, topicId }),
    );

    let output = '';
    let didResolveTitle = false;

    // Get current agent for topic
    const topicConfig = systemAgentSelectors.topic(useUserStore.getState());

    if (
      isClientDurableConversationGenerationEnabled() &&
      topicConfig.model &&
      topicConfig.provider
    ) {
      const titleIdempotencyKey = conversationGenerationRequestKey(
        'topic-title',
        operationId,
        topicId,
      );
      const titleLaneKey = laneScopedClearKey(requestedContainerId, topicId, null);
      set(
        (state) =>
          trackDurableEnqueue(state, titleLaneKey, {
            idempotencyKey: titleIdempotencyKey,
            kind: 'topic_title',
          }),
        false,
        n('summaryTopicTitle/trackDurableEnqueue'),
      );
      let enqueueResult: Awaited<ReturnType<typeof tryEnqueueConversationGeneration>> | undefined;
      try {
        enqueueResult = await tryEnqueueConversationGeneration({
          config: {
            locale: globalHelpers.getCurrentLanguage(),
            model: topicConfig.model,
            provider: topicConfig.provider,
            title: { force: true, topicId },
          },
          kind: 'topic_title',
          idempotencyKey: titleIdempotencyKey,
          replaceActive: true,
          sessionId: requestedContainerId,
          topicId,
        });
      } finally {
        set(
          (state) => untrackDurableEnqueue(state, titleLaneKey, titleIdempotencyKey),
          false,
          n('summaryTopicTitle/untrackDurableEnqueue'),
        );
      }
      const operation = asConversationGenerationOperation(enqueueResult);
      if (!isCurrentTopicRequest()) {
        // A destructive action (e.g. topic delete) landed while the enqueue was
        // in flight: cancel the orphaned operation instead of attaching.
        if (operation) {
          await conversationGenerationService.cancel(operation.id).catch(() => undefined);
        }
        finishOwnedOperation(false);
        return;
      }
      if (operation) {
        get().attachConversationGeneration({
          clearGeneration: requestedClearFence,
          generation: get().conversationNavigationGeneration,
          kind: operation.kind,
          lane: operation.lane,
          laneGeneration: operation.laneGeneration,
          operationId: operation.id,
          revision: operation.revision,
          sessionId: requestedContainerId,
          threadId: operation.threadId || undefined,
          topicId,
          userScope: requestedScope,
        });
        finishOwnedOperation(false);
        return;
      }
    }

    // Automatically summarize the topic title
    try {
      await chatService.fetchPresetTaskResult({
        abortController,
        onError: () => {
          if (!isCurrentTopicRequest()) return;

          didResolveTitle = true;
          updateOwnedTitle(originalTitle);
        },
        onFinish: async (text) => {
          if (!isCurrentTopicRequest()) return;

          updateOwnedTitle(text);
          await enqueueTitleSummaryPersistence(`${requestedScope}:topic:${topicId}`, async () => {
            if (!isCurrentTopicRequest()) return;

            await topicService.updateTopic(topicId, { title: text });
          });
          if (isCurrentTopicRequest()) didResolveTitle = true;
        },
        onMessageHandle: (chunk) => {
          if (!isCurrentTopicRequest()) return;

          switch (chunk.type) {
            case 'text': {
              output += chunk.text;
            }
          }

          updateOwnedTitle(output);
        },
        params: merge(topicConfig, chainSummaryTitle(messages, globalHelpers.getCurrentLanguage())),
        trace: get().getCurrentTracePayload({ traceName: TraceNameMap.SummaryTopicTitle, topicId }),
      });
    } finally {
      finishOwnedOperation(!didResolveTitle);
    }
  },
  favoriteTopic: async (id, favorite) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;

    await get().internal_updateTopic(id, { favorite });
  },

  updateTopicTitle: async (id, title) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    const requestedGeneration = get().conversationClearGeneration;
    const requestedContainerId = get().activeId;
    if (!accountMutationSnapshot || !requestedContainerId) return;
    const operationId = `topic-title-update-${nanoid(8)}`;
    const loadingOperationKey = getTopicLoadingOperationKey(
      accountMutationSnapshot.scope,
      accountMutationSnapshot.ownershipInvalidationGeneration,
      requestedGeneration,
      get().conversationNavigationGeneration,
      requestedContainerId,
      id,
    );
    const isCurrentRequest = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      get().conversationClearGeneration === requestedGeneration &&
      get().activeId === requestedContainerId;

    const lastActivityAt = Date.now();
    get().internal_dispatchTopic({
      id,
      touchActivity: true,
      type: 'updateTopic',
      value: { lastActivityAt, title },
    });
    acquireTopicLoadingOperation(loadingOperationKey, operationId);
    get().internal_updateTopicLoading(id, true);
    try {
      await topicService.updateTopic(id, { title }, { touchActivity: true });
      if (!isCurrentRequest()) return;

      await get().refreshTopic();
    } finally {
      releaseTopicLoadingOperation(loadingOperationKey, operationId);
      if (!hasCurrentTopicLoadingOperation(get(), id)) {
        get().internal_updateTopicLoading(id, false);
      }
    }
  },

  autoRenameTopicTitle: async (id) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    const requestedGeneration = get().conversationClearGeneration;
    const { activeId: sessionId, summaryTopicTitle, internal_updateTopicLoading } = get();
    if (!accountMutationSnapshot || !sessionId) return;
    // Capture the full clear fence before the message lookup await: a topic
    // deletion landing during that await must block entry into title summary,
    // which would otherwise capture a fresh (post-tombstone) fence and proceed.
    const requestedClearFence = resolveConversationClearGeneration(
      get(),
      sessionId,
      id,
      null,
      'topic_title',
    );
    const operationId = `topic-auto-rename-${nanoid(8)}`;
    const loadingOperationKey = getTopicLoadingOperationKey(
      accountMutationSnapshot.scope,
      accountMutationSnapshot.ownershipInvalidationGeneration,
      requestedGeneration,
      get().conversationNavigationGeneration,
      sessionId,
      id,
    );
    const isCurrentRequest = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      get().conversationClearGeneration === requestedGeneration &&
      get().activeId === sessionId &&
      isConversationClearFenceCurrent(
        get(),
        requestedClearFence,
        sessionId,
        id,
        null,
        'topic_title',
      );

    acquireTopicLoadingOperation(loadingOperationKey, operationId);
    internal_updateTopicLoading(id, true);
    try {
      const messages = await messageService.getMessages(sessionId, id);
      if (!isCurrentRequest()) return;

      await summaryTopicTitle(id, messages);
    } finally {
      releaseTopicLoadingOperation(loadingOperationKey, operationId);
      if (!hasCurrentTopicLoadingOperation(get(), id)) {
        internal_updateTopicLoading(id, false);
      }
    }
  },

  // query
  useFetchTopics: (enable, containerId) => {
    const requestedScope = useUserStore(authSelectors.currentUserScope);

    return useClientDataSWR<ChatTopic[]>(
      enable && requestedScope ? [SWR_USE_FETCH_TOPIC, requestedScope, containerId] : null,
      async (cacheKey: [string, string, string | undefined]) => {
        const containerId = cacheKey[2];
        const topics = await topicService.getTopics({ containerId });
        return topics.map(normalizeTopic);
      },
      {
        onSuccess: (topics) => {
          if (authSelectors.currentUserScope(useUserStore.getState()) !== requestedScope) return;
          if (!containerId) return;

          const nextMap = { ...get().topicMaps, [containerId]: topics };

          // no need to update map if the topics have been init and the map is the same
          if (get().topicsInit && isEqual(nextMap, get().topicMaps)) return;

          set(
            { topicMaps: nextMap, topicsInit: true },
            false,
            n('useFetchTopics(success)', { containerId }),
          );
        },
      },
    );
  },
  useSearchTopics: (keywords, sessionId, groupId) => {
    const requestedScope = useUserStore(authSelectors.currentUserScope);

    return useClientDataSWR<ChatTopic[]>(
      requestedScope && keywords
        ? [SWR_USE_SEARCH_TOPIC, requestedScope, keywords, sessionId, groupId]
        : null,
      (cacheKey: [string, string, string, string | undefined, string | undefined]) => {
        const keywords = cacheKey[2];
        const sessionId = cacheKey[3];
        const groupId = cacheKey[4];

        return topicService
          .searchTopics(keywords, sessionId, groupId)
          .then((topics) => topics.map(normalizeTopic));
      },
      {
        onSuccess: (data) => {
          if (authSelectors.currentUserScope(useUserStore.getState()) !== requestedScope) return;

          set(
            { searchTopics: data, isSearchingTopic: false },
            false,
            n('useSearchTopics(success)', { keywords }),
          );
        },
      },
    );
  },

  switchTopic: async (id, skipRefreshMessage) => {
    const nextTopicId = id ?? null;
    if ((get().activeTopicId ?? null) === nextTopicId) return;
    if (!skipRefreshMessage) get().internal_invalidateConversation();

    set(
      { activeTopicId: !id ? (null as any) : id, activeThreadId: undefined },
      false,
      n('toggleTopic'),
    );

    // Reset supervisor todos when switching topics in group chats
    try {
      const { activeId, activeSessionType, internal_cancelSupervisorDecision } = get();
      // Determine group session robustly (cached flag or from session store)
      let isGroupSession = activeSessionType === 'group';
      if (activeSessionType === undefined) {
        const sessionStore = useSessionStore.getState();
        isGroupSession = sessionSelectors.isCurrentSessionGroupSession(sessionStore);
      }

      if (isGroupSession) {
        const newKey = messageMapKey(activeId, id ?? null);
        set(
          produce((state: ChatStoreState) => {
            state.supervisorTodos[newKey] = [];
          }),
          false,
          n('resetSupervisorTodosOnTopicSwitch', { groupId: activeId, topicId: id ?? null }),
        );

        // Also cancel any pending supervisor decisions tied to this group
        internal_cancelSupervisorDecision?.(activeId);
      }
    } catch {
      // no-op: resetting todos should not block topic switching
    }

    if (skipRefreshMessage) return;
    await get().refreshMessages();
  },
  // delete
  removeSessionTopics: async () => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    const requestedGeneration = get().conversationClearGeneration;
    const { switchTopic, activeId, refreshTopic } = get();
    if (!accountMutationSnapshot || !activeId) return;
    const isCurrentRequest = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      get().conversationClearGeneration === requestedGeneration &&
      get().activeId === activeId;

    // The server deletes every topic in the session; tombstone every topic id
    // the client can name (loaded map + attached operations) before the delete
    // await, then cancel the whole session's real topics server-authoritatively.
    const sessionTopicIds = new Set<string>();
    for (const topic of get().topicMaps[activeId] || []) {
      if (topic?.id) sessionTopicIds.add(topic.id);
    }
    for (const operations of Object.values(get().serverGenerationOperations)) {
      for (const operation of Object.values(operations)) {
        if (operation.sessionId === activeId && operation.topicId) {
          sessionTopicIds.add(operation.topicId);
        }
      }
    }

    await fenceTopicsForDeletion(
      set,
      get,
      [{ sessionId: activeId, topicIds: [...sessionTopicIds] }],
      // The server deletes every topic in the session, including ids the client
      // has not loaded; cancel durable work for the whole session's real topics.
      [{ allSessionTopics: true, sessionId: activeId }],
    );

    await topicService.removeTopics(activeId);
    if (!isCurrentRequest()) return;

    await refreshTopic();
    if (!isCurrentRequest()) return;

    // switch to default topic
    switchTopic();
  },

  removeGroupTopics: async (groupId: string) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    const requestedGeneration = get().conversationClearGeneration;
    const requestedContainerId = get().activeId;
    if (!accountMutationSnapshot || !requestedContainerId) return;
    const isCurrentRequest = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      get().conversationClearGeneration === requestedGeneration &&
      get().activeId === requestedContainerId;
    const { switchTopic, refreshTopic } = get();

    // Get topics for this specific group from the topic map
    const groupTopics = get().topicMaps[groupId] || [];
    const topicIds = groupTopics.map((t) => t.id);

    if (topicIds.length > 0) {
      await fenceTopicsForDeletion(set, get, [{ sessionId: groupId, topicIds }]);
      await topicService.batchRemoveTopics(topicIds);
      if (!isCurrentRequest()) return;
    }

    await refreshTopic();
    if (!isCurrentRequest()) return;

    // switch to default topic
    switchTopic();
  },
  removeAllTopics: async () => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    const requestedGeneration = get().conversationClearGeneration;
    const requestedContainerId = get().activeId;
    if (!accountMutationSnapshot || !requestedContainerId) return;
    const isCurrentRequest = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      get().conversationClearGeneration === requestedGeneration &&
      get().activeId === requestedContainerId;
    const { refreshTopic } = get();

    // removeAllTopic deletes every topic across sessions: fence every known
    // topic map plus any attached operation whose session map was never loaded.
    const topicIdsBySession = new Map<string, Set<string>>();
    for (const [sessionId, topics] of Object.entries(get().topicMaps)) {
      const ids = topicIdsBySession.get(sessionId) ?? new Set<string>();
      for (const topic of topics || []) {
        if (topic?.id) ids.add(topic.id);
      }
      topicIdsBySession.set(sessionId, ids);
    }
    for (const operations of Object.values(get().serverGenerationOperations)) {
      for (const operation of Object.values(operations)) {
        if (!operation.sessionId || !operation.topicId) continue;
        const ids = topicIdsBySession.get(operation.sessionId) ?? new Set<string>();
        ids.add(operation.topicId);
        topicIdsBySession.set(operation.sessionId, ids);
      }
    }
    await fenceTopicsForDeletion(
      set,
      get,
      [...topicIdsBySession].map(([sessionId, ids]) => ({ sessionId, topicIds: [...ids] })),
      // The server deletes every topic across every session, including ids the
      // client has not loaded; cancel durable work for all real topics.
      [{ allAccountTopics: true }],
    );

    await topicService.removeAllTopic();
    if (isCurrentRequest()) await refreshTopic();
  },
  removeTopic: async (id) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    const requestedContainerId = get().activeId;
    const requestedActiveTopicId = get().activeTopicId;
    const requestedTopicId = id;
    const { mainSendMessageOperations, switchTopic } = get();
    if (!accountMutationSnapshot || !requestedContainerId || !requestedTopicId) return;
    const isPersistenceCurrent = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot);
    const isUiContinuationCurrent = () =>
      isPersistenceCurrent() &&
      get().activeId === requestedContainerId &&
      get().activeTopicId === requestedActiveTopicId;

    set(
      (state) => ({
        ...bumpTopicScopedClearGeneration(state, requestedContainerId, requestedTopicId),
        ...markConversationTopicDurableGenerationStopped(
          state,
          requestedContainerId,
          requestedTopicId,
        ),
      }),
      false,
      n('removeTopic/bumpTopicScopedClearGeneration'),
    );

    await get().cancelActiveDurableOpsInScope({
      allThreads: true,
      sessionId: requestedContainerId,
      topicId: requestedTopicId,
    });
    get().internal_abortDeferredBrowserLanesForTopic(requestedContainerId, requestedTopicId);

    if (requestedActiveTopicId === requestedTopicId) {
      const operationKey = messageMapKey(requestedContainerId, requestedTopicId);
      const sendOperation = mainSendMessageOperations[operationKey];
      if (sendOperation?.abortController) {
        sendOperation.abortController.abort(MESSAGE_CANCEL_FLAT);
      }
    }

    // remove messages in the topic
    // TODO: Need to remove because server service don't need to call it
    await messageService.removeMessagesByAssistant(requestedContainerId, requestedTopicId);
    if (!isPersistenceCurrent()) return;

    // remove topic
    await topicService.removeTopic(requestedTopicId);
    if (!isPersistenceCurrent()) return;

    await get().refreshTopic({ accountMutationSnapshot, containerId: requestedContainerId });
    if (!isUiContinuationCurrent()) return;

    // switch bach to default topic
    if (requestedActiveTopicId === requestedTopicId) {
      switchTopic();
    }
  },
  removeUnstarredTopic: async () => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    const requestedGeneration = get().conversationClearGeneration;
    const requestedContainerId = get().activeId;
    if (!accountMutationSnapshot || !requestedContainerId) return;
    const isCurrentRequest = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      get().conversationClearGeneration === requestedGeneration &&
      get().activeId === requestedContainerId;
    const { refreshTopic, switchTopic } = get();
    const topics = topicSelectors.currentUnFavTopics(get());

    await fenceTopicsForDeletion(set, get, [
      { sessionId: requestedContainerId, topicIds: topics.map((t) => t.id) },
    ]);

    await topicService.batchRemoveTopics(topics.map((t) => t.id));
    if (!isCurrentRequest()) return;

    await refreshTopic();
    if (!isCurrentRequest()) return;

    // 切换到默认 topic
    switchTopic();
  },

  // Internal process method of the topics
  internal_updateTopicTitleInSummary: (id, title) => {
    get().internal_dispatchTopic(
      { type: 'updateTopic', id, value: { title } },
      'updateTopicTitleInSummary',
    );
  },
  refreshTopic: async (context) => {
    const accountMutationSnapshot =
      context?.accountMutationSnapshot ?? captureAccountMutationSnapshot(useUserStore.getState());
    if (!accountMutationSnapshot) return;
    const containerId = context?.containerId ?? get().activeId;
    if (!containerId) return;
    if (!isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot)) return;

    await mutateAccountSWR([SWR_USE_FETCH_TOPIC, accountMutationSnapshot.scope, containerId]);
    if (!isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot)) return;
  },

  internal_updateTopicLoading: (id, loading) => {
    set(
      (state) => {
        if (loading) {
          if (state.topicLoadingIds.includes(id)) return state;

          return { topicLoadingIds: [...state.topicLoadingIds, id] };
        }
        if (!state.topicLoadingIds.includes(id)) return state;

        return { topicLoadingIds: state.topicLoadingIds.filter((i) => i !== id) };
      },
      false,
      n('updateTopicLoading'),
    );
  },

  internal_updateTopic: async (id, data) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    const requestedGeneration = get().conversationClearGeneration;
    const requestedContainerId = get().activeId;
    if (!accountMutationSnapshot || !requestedContainerId) return;
    const operationId = `topic-update-${nanoid(8)}`;
    const loadingOperationKey = getTopicLoadingOperationKey(
      accountMutationSnapshot.scope,
      accountMutationSnapshot.ownershipInvalidationGeneration,
      requestedGeneration,
      get().conversationNavigationGeneration,
      requestedContainerId,
      id,
    );
    const isCurrentRequest = () =>
      isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
      get().conversationClearGeneration === requestedGeneration &&
      get().activeId === requestedContainerId;

    get().internal_dispatchTopic({ type: 'updateTopic', id, value: data });

    acquireTopicLoadingOperation(loadingOperationKey, operationId);
    get().internal_updateTopicLoading(id, true);
    try {
      await topicService.updateTopic(id, data);
      if (!isCurrentRequest()) return;

      await get().refreshTopic();
    } finally {
      releaseTopicLoadingOperation(loadingOperationKey, operationId);
      if (!hasCurrentTopicLoadingOperation(get(), id)) {
        get().internal_updateTopicLoading(id, false);
      }
    }
  },
  internal_createTopic: async (input, expectedConversationVersion) => {
    const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
    const requestedGeneration = get().conversationClearGeneration;
    const requestedContainerId = get().activeId;
    if (!accountMutationSnapshot || !requestedContainerId) return;
    const operationId = `topic-create-${nanoid(8)}`;
    const loadingOperationKey = getTopicLoadingOperationKey(
      accountMutationSnapshot.scope,
      accountMutationSnapshot.ownershipInvalidationGeneration,
      requestedGeneration,
      get().conversationNavigationGeneration,
      requestedContainerId,
      operationId,
    );
    const skillIds = get().activeTopicId
      ? []
      : skillSelectors.selectedSkillIds(getSkillSelectionKey({ sessionId: requestedContainerId }))(
          getSkillStoreState(),
        );
    const knowledge = !get().activeTopicId
      ? draftNotebookScope(
          accountMutationSnapshot.scope,
          requestedContainerId,
          input.groupId ? undefined : getAgentStoreState().agentMap[requestedContainerId],
        )
      : undefined;
    const params =
      skillIds.length || knowledge
        ? {
            ...input,
            metadata: { ...(skillIds.length && { skillIds }), ...(knowledge && { knowledge }) },
          }
        : input;
    const tmpId = `topic-temp-${nanoid(8)}`;
    get().internal_dispatchTopic(
      { type: 'addTopic', value: { ...params, id: tmpId } },
      'internal_createTopic',
      requestedContainerId,
    );

    acquireTopicLoadingOperation(loadingOperationKey, operationId);
    get().internal_updateTopicLoading(tmpId, true);
    const pinCommittedTopic = (topicId: string) => {
      set(
        (state) => {
          const topics = state.topicMaps[requestedContainerId] || [];
          const withoutTemp = topics.filter((topic) => topic.id !== tmpId && topic.id !== topicId);
          const committedTopic: ChatTopic = {
            createdAt: Date.now(),
            favorite: params.favorite ?? false,
            id: topicId,
            metadata: params.metadata ?? {},
            sessionId: params.sessionId ?? undefined,
            title: params.title ?? t('defaultTitle', { ns: 'topic' }),
            updatedAt: Date.now(),
          };

          return {
            topicMaps: {
              ...state.topicMaps,
              [requestedContainerId]: [committedTopic, ...withoutTemp],
            },
          };
        },
        false,
        n('internal_createTopic/pin', { requestedContainerId, topicId }),
      );
    };
    try {
      const invokeCreate = () =>
        topicService.createTopic(
          params,
          expectedConversationVersion === undefined ? undefined : { expectedConversationVersion },
        );

      let topicId: string | undefined;
      try {
        topicId = await invokeCreate();
      } catch (firstError) {
        if (!params.clientId) throw firstError;
        topicId = await invokeCreate();
      }
      const persistenceCurrent =
        isAccountMutationCurrent(useUserStore.getState(), accountMutationSnapshot) &&
        get().conversationClearGeneration === requestedGeneration;
      if (!persistenceCurrent) return;

      moveNotebookSelection(
        accountMutationSnapshot.scope,
        requestedContainerId,
        topicId,
        knowledge,
      );
      pinCommittedTopic(topicId);
      try {
        await get().refreshTopic({
          accountMutationSnapshot,
          containerId: requestedContainerId,
        });
      } catch {
        // The topic is already committed; send recovery continues with this id.
      }

      return topicId;
    } finally {
      releaseTopicLoadingOperation(loadingOperationKey, operationId);
      set(
        (state) => {
          const topics = state.topicMaps[requestedContainerId];
          const hasTemporaryTopic = topics?.some((topic) => topic.id === tmpId) ?? false;
          const hasTemporaryLoading = state.topicLoadingIds.includes(tmpId);
          if (!hasTemporaryTopic && !hasTemporaryLoading) return state;

          return {
            topicLoadingIds: hasTemporaryLoading
              ? state.topicLoadingIds.filter((topicId) => topicId !== tmpId)
              : state.topicLoadingIds,
            topicMaps: hasTemporaryTopic
              ? {
                  ...state.topicMaps,
                  [requestedContainerId]: topics!.filter((topic) => topic.id !== tmpId),
                }
              : state.topicMaps,
          };
        },
        false,
        n('internal_createTopic/cleanup', { operationId, requestedContainerId, tmpId }),
      );
    }
  },

  internal_dispatchTopic: (payload, action, sessionId) => {
    const containerId = sessionId ?? get().activeId;
    const nextTopics = topicReducer(get().topicMaps[containerId] || [], payload);
    const nextMap = { ...get().topicMaps, [containerId]: nextTopics };

    // no need to update map if is the same
    if (isEqual(nextMap, get().topicMaps)) return;

    set({ topicMaps: nextMap }, false, action ?? n(`dispatchTopic/${payload.type}`));
  },
});
