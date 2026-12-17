import type { UIChatMessage } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureAccountMutationSnapshot } from '@/store/accountMutation';
import { useChatStore } from '@/store/chat/store';
import { bumpLaneScopedClearGeneration } from '@/store/chat/utils/conversationClearGeneration';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';
import { TopicHistoryIdentifier } from '@/tools/topicHistory';

import {
  MAX_PENDING_TOPIC_HISTORY_RESULTS,
  beginTopicHistoryRead,
  prepareTopicHistoryContinuation,
} from './topicHistoryResults';

const sessionId = 'session';
const topicId = 'topic';
const key = messageMapKey(sessionId, topicId);
const initial = useChatStore.getInitialState();
const history = (id: string) =>
  ({
    content: '',
    id,
    parentId: 'batch',
    plugin: { identifier: TopicHistoryIdentifier },
    role: 'tool',
    threadId: 'thread',
  }) as UIChatMessage;

const tool = history('tool');
const setRows = (rows: UIChatMessage[]) => useChatStore.setState({ messagesMap: { [key]: rows } });
const begin = (message = tool) =>
  beginTopicHistoryRead(useChatStore, captureAccountMutationSnapshot(useUserStore.getState())!, {
    message,
    sessionId,
    topicId,
  })!;
const prepare = (rows = [tool]) =>
  prepareTopicHistoryContinuation(useChatStore, rows, key, 'batch');

describe('browser Topic History result lifetime', () => {
  beforeEach(() => {
    vi.spyOn(authSelectors, 'currentUserScope').mockReturnValue('local');
    setRows([tool]);
    begin()('original');
    expect(prepare()?.messages[0].content).toBe('original');
  });

  afterEach(() => {
    useChatStore.setState(initial, true);
    useUserStore.setState(useUserStore.getInitialState(), true);
    vi.restoreAllMocks();
  });

  it('isolates the conversation, thread and assistant even with the same row ID', () => {
    expect(prepareTopicHistoryContinuation(useChatStore, [tool], key, 'other')).toBeUndefined();
    expect(
      prepareTopicHistoryContinuation(
        useChatStore,
        [tool],
        messageMapKey('other', topicId),
        'batch',
      ),
    ).toBeUndefined();
    expect(prepare([{ ...tool, threadId: 'sibling' }])).toBeUndefined();
    useChatStore.setState(
      bumpLaneScopedClearGeneration(useChatStore.getState(), sessionId, topicId, 'sibling'),
    );
    expect(prepare()?.messages[0].content).toBe('original');
    expect(tool.content).toBe('');
  });

  it('discards results when the account changes without a conversation update', () => {
    vi.mocked(authSelectors.currentUserScope).mockReturnValue('other');
    useUserStore.setState({ userStateScope: 'other' });
    expect(prepare()).toBeUndefined();
  });

  it('drops results and rejects late writes after ownership invalidation', () => {
    const late = begin(history('other'));
    useUserStore.setState({ ownershipInvalidationGeneration: 1 });
    setRows([tool, history('other')]);
    late('late');
    expect(prepare([tool, history('other')])).toBeUndefined();
  });

  it('discards the result on Stop, clear or row deletion even if the ID is reused', () => {
    useChatStore.setState(
      bumpLaneScopedClearGeneration(useChatStore.getState(), sessionId, topicId, 'thread'),
    );
    expect(prepare()).toBeUndefined();
    begin()('after stop');
    expect(prepare()?.messages[0].content).toBe('after stop');
    useChatStore.setState({ conversationClearGeneration: 2 });
    expect(prepare()).toBeUndefined();
    begin()('to delete');
    expect(prepare()?.messages[0].content).toBe('to delete');
    setRows([]);
    setRows([tool]);
    expect(prepare()).toBeUndefined();
  });

  it('invalidates re-invoked rows and never consumes a newer invocation', () => {
    const earlier = prepare()!;
    const replace = begin();
    expect(prepare()).toBeUndefined();
    replace('replacement');
    earlier.consume();
    const latest = prepare()!;
    expect(latest.messages[0].content).toBe('replacement');
    latest.consume();
    expect(prepare()).toBeUndefined();
  });

  it('evicts the oldest result at the limit', () => {
    const rows = Array.from({ length: MAX_PENDING_TOPIC_HISTORY_RESULTS }, (_, i) =>
      history(String(i)),
    );
    setRows([tool, ...rows]);
    for (const row of rows) begin(row)(row.id);
    expect(prepare()).toBeUndefined();
    expect(prepare(rows)?.messages.map((row) => row.content)).toEqual(rows.map((row) => row.id));
  });
});
