import { ChatTopic, GroupedTopic, TimeGroupId } from '@lobechat/types';
import dayjs from 'dayjs';

const toTimestamp = (value: Date | number | string | undefined, fallback: number): number => {
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();

  const parsedValue = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(parsedValue) ? fallback : parsedValue;
};

export const normalizeTopic = (topic: ChatTopic): ChatTopic => {
  const createdAt = toTimestamp(topic.createdAt, Date.now());
  const updatedAt = toTimestamp(topic.updatedAt, createdAt);

  return {
    ...topic,
    createdAt,
    lastActivityAt: toTimestamp(topic.lastActivityAt, updatedAt),
    updatedAt,
  };
};

export const getTopicActivityTimestamp = (topic: ChatTopic): number =>
  topic.lastActivityAt ?? topic.updatedAt ?? topic.createdAt;

export const formatTopicActivityTime = (timestamp: number, locale: string): string =>
  new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(timestamp);

const createTopicGroupResolver = () => {
  // Compute calendar boundaries once per list, including local daylight saving changes.
  const now = dayjs();
  const today = now.startOf('day');
  const tomorrow = today.add(1, 'day').valueOf();
  const todayStart = today.valueOf();
  const yesterday = today.subtract(1, 'day').valueOf();
  const weekAgo = now.subtract(7, 'day').valueOf();

  return (timestamp: number): TimeGroupId => {
    if (timestamp >= todayStart && timestamp < tomorrow) return 'today';
    if (timestamp >= yesterday && timestamp < todayStart) return 'yesterday';
    if (timestamp > weekAgo) return 'week';

    const date = dayjs(timestamp);
    if (date.year() !== now.year()) return `${date.year()}`;
    if (date.month() === now.month()) return 'month';

    return `${date.year()}-${(date.month() + 1).toString().padStart(2, '0')}`;
  };
};

// 确保分组的排序
const sortGroups = (groups: GroupedTopic[]): GroupedTopic[] => {
  const orderMap = new Map<string, number>();

  // 设置固定分组的顺序
  orderMap.set('today', 0);
  orderMap.set('yesterday', 1);
  orderMap.set('week', 2);
  orderMap.set('month', 3);

  return groups.sort((a, b) => {
    const orderA = orderMap.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    const orderB = orderMap.get(b.id) ?? Number.MAX_SAFE_INTEGER;

    if (orderA !== Number.MAX_SAFE_INTEGER || orderB !== Number.MAX_SAFE_INTEGER) {
      return orderA - orderB;
    }

    // 对于年月格式和年份格式的分组，按时间倒序排序
    return b.id.localeCompare(a.id);
  });
};

// 时间分组的具体实现
export const groupTopicsByTime = (topics: ChatTopic[]): GroupedTopic[] => {
  if (!topics.length) return [];

  const sortedTopics = [...topics].sort(
    (firstTopic, secondTopic) =>
      getTopicActivityTimestamp(secondTopic) - getTopicActivityTimestamp(firstTopic),
  );
  const groupsMap = new Map<TimeGroupId, ChatTopic[]>();

  const getTopicGroupId = createTopicGroupResolver();
  sortedTopics.forEach((topic) => {
    const groupId = getTopicGroupId(getTopicActivityTimestamp(topic));
    const existingGroup = groupsMap.get(groupId);
    if (existingGroup) existingGroup.push(topic);
    else groupsMap.set(groupId, [topic]);
  });

  const result = Array.from(groupsMap.entries()).map(([id, children]) => ({
    children,
    id,
  }));

  return sortGroups(result);
};
