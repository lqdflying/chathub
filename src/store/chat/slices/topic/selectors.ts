import dayjs from 'dayjs';
import { t } from 'i18next';

import { LOADING_FLAT } from '@/const/message';
import type { TopicBusyFlags } from '@/libs/logger/generationDebugClient';
import { ChatTopic, ChatTopicSummary, GroupedTopic } from '@/types/topic';
import { getTopicActivityTimestamp, groupTopicsByTime } from '@/utils/client/topic';

import { ChatStoreState } from '../../initialState';
import {
  deferredBrowserGenerationLaneKey,
  deferredBrowserGenerationLaneKeysForTopic,
  hasPendingModelContinue,
} from '../../utils/deferredBrowserGeneration';
import { messageMapKey } from '../../utils/messageMapKey';

// Topic reducers replace the array. Drafts and stream updates keep the same snapshot.
const sortedTopics = new WeakMap<ChatTopic[], ChatTopic[]>();
const topicsById = new WeakMap<ChatTopic[], Map<string, ChatTopic>>();

const sortTopicsByActivity = (topics: ChatTopic[]): ChatTopic[] => {
  const cached = sortedTopics.get(topics);
  if (cached) return cached;

  const sorted = topics.slice().sort((firstTopic, secondTopic) => {
    const favoriteDifference = Number(secondTopic.favorite) - Number(firstTopic.favorite);
    if (favoriteDifference !== 0) return favoriteDifference;

    return getTopicActivityTimestamp(secondTopic) - getTopicActivityTimestamp(firstTopic);
  });
  sortedTopics.set(topics, sorted);
  return sorted;
};

const currentTopics = (s: ChatStoreState): ChatTopic[] | undefined => s.topicMaps[s.activeId];

const findTopic = (topics: ChatTopic[] | undefined, id?: string) => {
  if (!topics || !id) return;

  let index = topicsById.get(topics);
  if (!index) {
    index = new Map();
    for (const topic of topics) {
      if (!index.has(topic.id)) index.set(topic.id, topic);
    }
    topicsById.set(topics, index);
  }
  return index.get(id);
};

const currentActiveTopic = (s: ChatStoreState): ChatTopic | undefined =>
  findTopic(currentTopics(s), s.activeTopicId);
const searchTopics = (s: ChatStoreState): ChatTopic[] => sortTopicsByActivity(s.searchTopics);

const displayTopics = (s: ChatStoreState): ChatTopic[] | undefined => {
  const topics = currentTopics(s);
  return topics ? sortTopicsByActivity(topics) : undefined;
};

const currentUnFavTopics = (s: ChatStoreState): ChatTopic[] =>
  sortTopicsByActivity(currentTopics(s)?.filter((topic) => !topic.favorite) || []);

const currentTopicLength = (s: ChatStoreState): number => currentTopics(s)?.length || 0;

const getTopicInContainer =
  (containerId: string, topicId: string) =>
  (s: ChatStoreState): ChatTopic | undefined =>
    findTopic(s.topicMaps[containerId], topicId);

const getTopicById =
  (id: string) =>
  (s: ChatStoreState): ChatTopic | undefined =>
    findTopic(currentTopics(s), id);

const currentActiveTopicSummary = (s: ChatStoreState): ChatTopicSummary | undefined => {
  const activeTopic = currentActiveTopic(s);
  if (!activeTopic) return undefined;

  return {
    content: activeTopic.historySummary || '',
    model: activeTopic.metadata?.model || '',
    provider: activeTopic.metadata?.provider || '',
  };
};

const isCreatingTopic = (s: ChatStoreState) => s.creatingTopic;
const isUndefinedTopics = (s: ChatStoreState) => !currentTopics(s);
const isInSearchMode = (s: ChatStoreState) => s.inSearchingMode;
const isSearchingTopic = (s: ChatStoreState) => s.isSearchingTopic;

const hasActiveToolStream = (s: ChatStoreState, messageId: string): boolean => {
  const flags = s.toolCallingStreamIds?.[messageId];
  return Array.isArray(flags) && flags.some(Boolean);
};

const topicHasPendingToolLoop = (
  s: ChatStoreState,
  mapKey: string,
  assistantMessageId: string,
): boolean => {
  const messages = s.messagesMap[mapKey] || [];
  const assistant = messages.find((message) => message.id === assistantMessageId);
  if (!assistant?.tools?.length) return false;

  return !messages.some(
    (message) => message.role === 'tool' && message.parentId === assistantMessageId,
  );
};

export const isDeferredBrowserTopicBusy = (
  s: ChatStoreState,
  topicId: string | null,
  mapKey: string,
  threadId?: string | null,
): boolean => {
  const laneKeys = deferredBrowserGenerationLaneKeysForTopic(
    s.deferredBrowserGenerationLanes,
    s.activeId,
    topicId,
  );
  // Omit the argument to scan every thread in the topic (topic-row spinner).
  // Pass null for the main lane, or a thread id, to match one Stop lane.
  const scopedLaneKeys =
    threadId === undefined
      ? laneKeys
      : laneKeys.filter(
          (laneKey) => laneKey === deferredBrowserGenerationLaneKey(s.activeId, topicId, threadId),
        );

  return scopedLaneKeys.some((laneKey) => {
    const lane = s.deferredBrowserGenerationLanes[laneKey];
    if (!lane) return false;

    const assistantId = lane.assistantMessageId;
    if (s.chatLoadingIds.includes(assistantId)) return true;
    if (s.messageInToolsCallingIds.includes(assistantId)) return true;
    if (hasActiveToolStream(s, assistantId)) return true;

    const assistant = (s.messagesMap[mapKey] || []).find((message) => message.id === assistantId);
    if (assistant?.content === LOADING_FLAT) return true;

    return (
      topicHasPendingToolLoop(s, mapKey, assistantId) ||
      hasPendingModelContinue(s.messagesMap[mapKey] || [], assistantId)
    );
  });
};

const topicHasMessageIn = (s: ChatStoreState, mapKey: string, ids: readonly string[]): boolean => {
  if (ids.length === 0) return false;
  const idSet = new Set(ids);
  return (s.messagesMap[mapKey] || []).some((message) => idSet.has(message.id));
};

const topicBusyFlags =
  (topicId?: string | null) =>
  (s: ChatStoreState): TopicBusyFlags => {
    const resolvedTopicId = topicId ?? null;
    const mapKey = messageMapKey(s.activeId, resolvedTopicId);
    const lanePrefix = `${mapKey}:`;

    return {
      deferredLane: isDeferredBrowserTopicBusy(s, resolvedTopicId, mapKey),
      durableJob: Object.keys(s.serverGenerationOperations[mapKey] || {}).length > 0,
      producing:
        Object.values(s.chatLoadingLaneByMessageId || {}).some((laneKey) =>
          laneKey.startsWith(lanePrefix),
        ) ||
        topicHasMessageIn(s, mapKey, [
          ...(s.chatLoadingIds || []),
          ...(s.reasoningLoadingIds || []),
          ...(s.messageRAGLoadingIds || []),
        ]),
      sendRpc: Boolean(s.mainSendMessageOperations[mapKey]?.isLoading),
      tools: topicHasMessageIn(s, mapKey, [
        ...(s.pluginApiLoadingIds || []),
        ...(s.messageInToolsCallingIds || []),
        ...(s.searchWorkflowLoadingIds || []),
      ]),
      topicCrud: Boolean(resolvedTopicId && s.topicLoadingIds.includes(resolvedTopicId)),
    };
  };

/**
 * True while this topic still has in-flight work: CRUD, a durable server job,
 * browser-fallback generation, tool/plugin calls, or a leftover loading
 * placeholder. The topic list uses this to spin the item icon.
 */
const isTopicLoading =
  (topicId?: string | null) =>
  (s: ChatStoreState): boolean => {
    const flags = topicBusyFlags(topicId)(s);
    return (
      flags.topicCrud ||
      flags.durableJob ||
      flags.sendRpc ||
      flags.producing ||
      flags.deferredLane ||
      flags.tools
    );
  };

const groupedTopics = new WeakMap<
  ChatTopic[],
  { day: number; groups: GroupedTopic[]; oldestWeekActivity: number; weekAgo: number }
>();

const groupedTopicsSelector = (s: ChatStoreState): GroupedTopic[] => {
  const topics = currentTopics(s);
  if (!topics) return [];

  // The rolling week can lose a topic between midnights, even with no writes.
  const now = dayjs();
  const day = now.startOf('day').valueOf();
  const weekAgo = now.subtract(7, 'day').valueOf();
  const cached = groupedTopics.get(topics);
  if (cached?.day === day && weekAgo >= cached.weekAgo && weekAgo < cached.oldestWeekActivity) {
    const first = cached.groups[0];
    if (first?.id === 'favorite') {
      const title = t('favorite', { ns: 'topic' });
      if (first.title !== title) cached.groups = [{ ...first, title }, ...cached.groups.slice(1)];
    }
    return cached.groups;
  }

  const favorites = topics.filter((topic) => topic.favorite);
  const groups = groupTopicsByTime(
    favorites.length ? topics.filter((topic) => !topic.favorite) : topics,
  );
  if (favorites.length) {
    groups.unshift({
      children: sortTopicsByActivity(favorites),
      id: 'favorite',
      title: t('favorite', { ns: 'topic' }),
    });
  }
  const oldest = groups.find((group) => group.id === 'week')?.children.at(-1);
  groupedTopics.set(topics, {
    day,
    groups,
    oldestWeekActivity: oldest ? getTopicActivityTimestamp(oldest) : Infinity,
    weekAgo,
  });
  return groups;
};

export const topicSelectors = {
  currentActiveTopic,
  currentActiveTopicSummary,
  currentTopicLength,
  currentTopics,
  currentUnFavTopics,
  displayTopics,
  getTopicById,
  getTopicInContainer,
  groupedTopicsSelector,
  isCreatingTopic,
  isInSearchMode,
  isSearchingTopic,
  isTopicLoading,
  isUndefinedTopics,
  searchTopics,
  topicBusyFlags,
};

export { type TopicBusyFlags } from '@/libs/logger/generationDebugClient';
