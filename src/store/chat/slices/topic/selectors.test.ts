import { t } from 'i18next';
import { describe, expect, it, vi } from 'vitest';

import { LOADING_FLAT } from '@/const/message';
import { ChatStore } from '@/store/chat';
import { initialState } from '@/store/chat/initialState';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { merge } from '@/utils/merge';

import { topicSelectors } from './selectors';

// Mock i18next
vi.mock('i18next', () => ({
  t: vi.fn().mockImplementation((key) => key),
}));

const initialStore = initialState as ChatStore;

const topicMaps = {
  test: [
    { id: 'topic1', name: 'Topic 1', favorite: true },
    { id: 'topic2', name: 'Topic 2' },
  ],
};

describe('topicSelectors', () => {
  it('reuses topic lists while typing and refreshes them after a topic update', () => {
    const topics = [
      { createdAt: 1, favorite: true, id: 'topic1', title: 'One', updatedAt: 1 },
      { createdAt: 2, favorite: false, id: 'topic2', title: 'Two', updatedAt: 2 },
    ];
    const state = {
      ...initialStore,
      activeId: 'test',
      searchTopics: topics,
      topicMaps: { test: topics },
    };
    const typing = { ...state, inputMessage: 'draft' };
    expect(topicSelectors.getTopicById('topic1')(state)).toBe(topics[0]);
    const grouped = topicSelectors.groupedTopicsSelector(state);
    const flat = topicSelectors.displayTopics(state);
    const results = topicSelectors.searchTopics(state);

    expect(topicSelectors.groupedTopicsSelector(typing)).toBe(grouped);
    expect(topicSelectors.displayTopics(typing)).toBe(flat);
    expect(topicSelectors.searchTopics(typing)).toBe(results);

    const updated = { ...topics[1], favorite: true, title: 'Updated' };
    const changed = {
      ...typing,
      activeTopicId: updated.id,
      searchTopics: [updated],
      topicMaps: { test: [updated] },
    };
    expect(topicSelectors.currentActiveTopic(changed)).toBe(updated);
    expect(topicSelectors.getTopicById('topic1')(changed)).toBeUndefined();
    expect(topicSelectors.groupedTopicsSelector(changed)[0].children).toEqual([updated]);
    expect(topicSelectors.displayTopics(changed)).toEqual([updated]);
    expect(topicSelectors.searchTopics(changed)).toEqual([updated]);
  });

  it('refreshes unchanged groups at the rolling week boundary, midnight and language changes', () => {
    vi.useFakeTimers();
    try {
      const noon = new Date(2026, 4, 15, 12);
      vi.setSystemTime(noon);
      const state = merge(initialStore, {
        activeId: 'test',
        topicMaps: {
          test: [
            { favorite: true, id: 'star' },
            { id: 'today', updatedAt: noon.getTime() },
            { id: 'week', updatedAt: new Date(2026, 4, 8, 12, 1).getTime() },
          ],
        },
      });
      const groups = () => topicSelectors.groupedTopicsSelector(state);
      expect(groups().map((group) => group.id)).toEqual(['favorite', 'today', 'week']);
      vi.setSystemTime(new Date(2026, 4, 15, 12, 1));
      expect(groups().map((group) => group.id)).toEqual(['favorite', 'today', 'month']);
      vi.setSystemTime(new Date(2026, 4, 16));
      expect(groups().map((group) => group.id)).toEqual(['favorite', 'yesterday', 'month']);
      vi.mocked(t).mockReturnValueOnce('Favoriten');
      expect(groups()[0].title).toBe('Favoriten');
    } finally {
      vi.useRealTimers();
    }
  });

  describe('currentTopics', () => {
    it('should return undefined if there are no topics with activeId', () => {
      const topics = topicSelectors.currentTopics(initialStore);
      expect(topics).toBeUndefined();
    });

    it('should return all current topics from the store', () => {
      const state = merge(initialStore, { topicMaps, activeId: 'test' });

      const topics = topicSelectors.currentTopics(state);
      expect(topics).toEqual(topicMaps.test);
    });
  });

  describe('currentTopicLength', () => {
    it('should return 0 if there are no topics', () => {
      const length = topicSelectors.currentTopicLength(initialStore);
      expect(length).toBe(0);
    });

    it('should return the number of current topics', () => {
      const state = merge(initialStore, { topicMaps, activeId: 'test' });
      const length = topicSelectors.currentTopicLength(state);
      expect(length).toBe(topicMaps.test.length);
    });
  });

  describe('isTopicLoading', () => {
    it('returns true for generic topic work', () => {
      const state = merge(initialStore, {
        activeId: 'test',
        topicLoadingIds: ['topic1'],
      });

      expect(topicSelectors.isTopicLoading('topic1')(state)).toBe(true);
    });

    it('returns true for an active session generation operation', () => {
      const state = merge(initialStore, {
        activeId: 'test',
        serverGenerationOperations: {
          [messageMapKey('test', 'topic1')]: {
            'generation-operation-one': {
              generation: 2,
              kind: 'chat',
              lane: 'lane-one',
              operationId: 'generation-operation-one',
              sessionId: 'test',
              topicId: 'topic1',
              userScope: 'user:account-a',
            },
            'generation-operation-two': {
              generation: 2,
              kind: 'chat',
              lane: 'lane-two',
              operationId: 'generation-operation-two',
              sessionId: 'test',
              topicId: 'topic1',
              userScope: 'user:account-a',
            },
          },
        },
      });

      expect(topicSelectors.isTopicLoading('topic1')(state)).toBe(true);
      expect(topicSelectors.isTopicLoading('topic2')(state)).toBe(false);
    });

    it('ignores another session generation operation', () => {
      const state = merge(initialStore, {
        activeId: 'test',
        serverGenerationOperations: {
          [messageMapKey('another', 'topic1')]: {
            'generation-operation': {
              generation: 2,
              kind: 'chat',
              lane: 'lane-another',
              operationId: 'generation-operation',
              sessionId: 'another',
              topicId: 'topic1',
              userScope: 'user:account-a',
            },
          },
        },
      });

      expect(topicSelectors.isTopicLoading('topic1')(state)).toBe(false);
    });

    it('returns false for an empty active conversation operation bucket', () => {
      const state = merge(initialStore, {
        activeId: 'test',
        serverGenerationOperations: {
          [messageMapKey('test', 'topic1')]: {},
        },
      });

      expect(topicSelectors.isTopicLoading('topic1')(state)).toBe(false);
    });

    it('returns true while a browser generation lane is loading for the topic', () => {
      const state = merge(initialStore, {
        activeId: 'test',
        chatLoadingLaneByMessageId: {
          'assistant-1': `${messageMapKey('test', 'topic1')}:main`,
        },
      });

      expect(topicSelectors.isTopicLoading('topic1')(state)).toBe(true);
      expect(topicSelectors.isTopicLoading('topic2')(state)).toBe(false);
    });

    it('returns true while the default topic send is in flight', () => {
      const state = merge(initialStore, {
        activeId: 'test',
        mainSendMessageOperations: {
          [messageMapKey('test', null)]: { isLoading: true },
        },
      });

      expect(topicSelectors.isTopicLoading()(state)).toBe(true);
      expect(topicSelectors.isTopicLoading('topic1')(state)).toBe(false);
    });

    it('returns true while a deferred browser placeholder is still LOADING_FLAT', () => {
      const mapKey = messageMapKey('test', 'topic1');
      const state = merge(initialStore, {
        activeId: 'test',
        deferredBrowserGenerationLanes: {
          [`${mapKey}:main`]: {
            assistantMessageId: 'assistant-deferred',
            reason: 'unsupported_tool',
            toolName: 'lobe-code-interpreter',
          },
        },
        messagesMap: {
          [mapKey]: [
            {
              content: LOADING_FLAT,
              id: 'assistant-deferred',
              role: 'assistant',
            },
          ],
        },
      });

      expect(topicSelectors.isTopicLoading('topic1')(state)).toBe(true);
    });

    it('returns true while a deferred topic is waiting to resume tools', () => {
      const mapKey = messageMapKey('test', 'topic1');
      const state = merge(initialStore, {
        activeId: 'test',
        deferredBrowserGenerationLanes: {
          [`${mapKey}:main`]: {
            assistantMessageId: 'assistant-deferred',
            reason: 'unsupported_tool',
            toolName: 'lobe-code-interpreter',
          },
        },
        messagesMap: {
          [mapKey]: [
            {
              content: 'calling tools',
              id: 'assistant-deferred',
              role: 'assistant',
              tools: [{ id: 'call-1', identifier: 'lobe-code-interpreter', type: 'builtin' }],
            },
          ],
        },
      });

      expect(topicSelectors.isTopicLoading('topic1')(state)).toBe(true);
    });

    it('returns true while a deferred topic has tool results but no follow-up assistant', () => {
      const mapKey = messageMapKey('test', 'topic1');
      const state = merge(initialStore, {
        activeId: 'test',
        deferredBrowserGenerationLanes: {
          [`${mapKey}:main`]: {
            assistantMessageId: 'assistant-deferred',
            reason: 'unsupported_tool',
            toolName: 'lobe-image-designer',
          },
        },
        messagesMap: {
          [mapKey]: [
            {
              content: 'searching',
              id: 'assistant-deferred',
              role: 'assistant',
              tools: [{ id: 'call-1', identifier: 'tavily', type: 'mcp' }],
            },
            {
              content: '{"ok":true}',
              id: 'tool-deferred',
              parentId: 'assistant-deferred',
              role: 'tool',
            },
          ],
        },
      });

      expect(topicSelectors.isTopicLoading('topic1')(state)).toBe(true);
      expect(topicSelectors.topicBusyFlags('topic1')(state).deferredLane).toBe(true);
    });

    it('returns true while a plugin call is running in the topic', () => {
      const mapKey = messageMapKey('test', 'topic1');
      const state = merge(initialStore, {
        activeId: 'test',
        messagesMap: {
          [mapKey]: [
            { id: 'assistant-1', role: 'assistant' },
            { id: 'tool-1', parentId: 'assistant-1', role: 'tool' },
          ],
        },
        pluginApiLoadingIds: ['tool-1'],
      });

      expect(topicSelectors.isTopicLoading('topic1')(state)).toBe(true);
      expect(topicSelectors.isTopicLoading('topic2')(state)).toBe(false);
    });

    it('returns false after a deferred reply has finished without leftover tools', () => {
      const mapKey = messageMapKey('test', 'topic1');
      const state = merge(initialStore, {
        activeId: 'test',
        deferredBrowserGenerationLanes: {
          [`${mapKey}:main`]: {
            assistantMessageId: 'assistant-deferred',
            reason: 'unsupported_tool',
            toolName: 'kagi',
          },
        },
        messagesMap: {
          [mapKey]: [
            {
              content: 'done',
              id: 'assistant-deferred',
              role: 'assistant',
            },
          ],
        },
      });

      expect(topicSelectors.isTopicLoading('topic1')(state)).toBe(false);
      expect(topicSelectors.topicBusyFlags('topic1')(state)).toEqual({
        deferredLane: false,
        durableJob: false,
        producing: false,
        sendRpc: false,
        tools: false,
        topicCrud: false,
      });
    });
  });

  describe('currentActiveTopic', () => {
    it('should return undefined if there is no active topic', () => {
      const topic = topicSelectors.currentActiveTopic(initialStore);
      expect(topic).toBeUndefined();
    });

    it('should return the current active topic', () => {
      const state = merge(initialStore, { topicMaps, activeId: 'test', activeTopicId: 'topic1' });
      const topic = topicSelectors.currentActiveTopic(state);
      expect(topic).toEqual(topicMaps.test[0]);
    });
  });

  describe('currentUnFavTopics', () => {
    it('should return all unfavorited topics', () => {
      const state = merge(initialStore, { topicMaps, activeId: 'test' });
      const topics = topicSelectors.currentUnFavTopics(state);
      expect(topics).toEqual([topicMaps.test[1]]);
    });
  });

  describe('displayTopics', () => {
    it('should return current topics if not searching', () => {
      const state = merge(initialStore, { topicMaps, activeId: 'test' });
      const topics = topicSelectors.displayTopics(state);
      expect(topics).toEqual(topicMaps.test);
    });
  });

  describe('searchTopics', () => {
    it('should return search topics if searching', () => {
      const searchTopics = [{ id: 'search1', name: 'Search 1' }];
      const state = merge(initialStore, { inSearchingMode: true, searchTopics });
      const topics = topicSelectors.searchTopics(state);
      expect(topics).toEqual(searchTopics);
    });
  });

  describe('getTopicById', () => {
    it('should return undefined if topic is not found', () => {
      const state = merge(initialStore, { topicMaps, activeId: 'test' });
      const topic = topicSelectors.getTopicById('notfound')(state);
      expect(topic).toBeUndefined();
    });

    it('should return the topic with the given id', () => {
      const state = merge(initialStore, { topicMaps, activeId: 'test' });
      const topic = topicSelectors.getTopicById('topic1')(state);
      expect(topic).toEqual(topicMaps.test[0]);
    });
  });

  describe('groupedTopicsSelector', () => {
    it('should return empty array if there are no topics', () => {
      const state = merge(initialStore, { activeId: 'test' });
      const grouped = topicSelectors.groupedTopicsSelector(state);
      expect(grouped).toEqual([]);
    });

    it('should return grouped topics by time when no favorites exist', () => {
      const topics = [
        { id: 'topic1', name: 'Topic 1', favorite: false, createAt: '2023-01-01' },
        { id: 'topic2', name: 'Topic 2', favorite: false, createAt: '2023-01-01' },
      ];

      const state = merge(initialStore, {
        topicMaps: { test: topics },
        activeId: 'test',
      });

      const grouped = topicSelectors.groupedTopicsSelector(state);
      expect(grouped).toHaveLength(1); // One time-based group
      expect(grouped[0].children).toEqual(topics);
    });

    it('should separate favorite and unfavorite topics into different groups', () => {
      const topics = [
        { id: 'topic1', name: 'Topic 1', favorite: true, createAt: '2023-01-01' },
        { id: 'topic2', name: 'Topic 2', favorite: false, createAt: '2023-01-01' },
        { id: 'topic3', name: 'Topic 3', favorite: true, createAt: '2023-01-01' },
      ];

      const state = merge(initialStore, {
        topicMaps: { test: topics },
        activeId: 'test',
      });

      const grouped = topicSelectors.groupedTopicsSelector(state);

      expect(grouped).toHaveLength(2); // Favorite group + one time-based group

      // Check favorite group
      expect(grouped[0]).toEqual({
        id: 'favorite',
        title: 'favorite', // This matches the mocked t function return
        children: topics.filter((t) => t.favorite),
      });

      // Check unfavorite group
      expect(grouped[1].children).toEqual(topics.filter((t) => !t.favorite));
    });

    it('should only create time-based groups when there are no favorites', () => {
      const topics = [
        { id: 'topic1', name: 'Topic 1', favorite: false, createAt: '2023-01-01' },
        { id: 'topic2', name: 'Topic 2', favorite: false, createAt: '2023-02-01' },
      ];

      const state = merge(initialStore, {
        topicMaps: { test: topics },
        activeId: 'test',
      });

      const grouped = topicSelectors.groupedTopicsSelector(state);

      // Should not have a favorites group
      expect(grouped.find((g) => g.id === 'favorite')).toBeUndefined();

      // Should have time-based groups
      expect(grouped.every((g) => g.id !== 'favorite')).toBeTruthy();
    });
  });
});
