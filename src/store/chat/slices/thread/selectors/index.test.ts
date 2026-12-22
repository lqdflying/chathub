import { THREAD_DRAFT_ID } from '@lobechat/const';
import { ThreadStatus, ThreadType, type UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { initialState } from '@/store/chat/initialState';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { threadSelectors } from './index';

const row = (id: string, role: UIChatMessage['role'], threadId?: string): UIChatMessage => ({
  content: id,
  createdAt: 1,
  id,
  meta: {},
  role,
  threadId,
  updatedAt: 1,
});

const thread = {
  createdAt: new Date(1),
  id: 'a',
  lastActiveAt: new Date(1),
  sourceMessageId: 'source',
  status: ThreadStatus.Active,
  title: 'Thread',
  topicId: 'topic',
  type: ThreadType.Continuation,
  updatedAt: new Date(1),
  userId: 'owner',
};
const key = messageMapKey('session', 'topic');
const messages = [
  row('question', 'user'),
  row('call', 'tool'),
  row('source', 'assistant'),
  row('later', 'user'),
  row('a1', 'user', 'a'),
  row('a2', 'tool', 'a'),
  row('b1', 'user', 'b'),
];
const state = {
  ...initialState,
  activeId: 'session',
  activeTopicId: 'topic',
  messagesMap: { [key]: messages },
  portalThreadId: 'a',
  threadMaps: { topic: [thread, { ...thread, id: 'b' }] },
};

describe('thread portal', () => {
  it('reuses the same rows and display IDs across drafts and invalidates them for new messages', () => {
    const rows = threadSelectors.portalAIChatsRaw(state);
    const ids = threadSelectors.portalDisplayChatIDs(state);
    expect(rows.map((m) => m.id)).toEqual(['question', 'call', 'source', 'a1', 'a2']);
    expect(ids).toEqual(['question', 'source', 'a1']);
    expect(threadSelectors.threadSourceMessageIndex(state)).toBe(1);
    expect(threadSelectors.portalDisplayChatsLength(state)).toBe(3);

    const typing = { ...state, threadInputMessage: 'typing' };
    expect(threadSelectors.portalAIChatsRaw(typing)).toBe(rows);
    expect(threadSelectors.portalDisplayChatIDs(typing)).toBe(ids);

    const reply = row('reply', 'assistant', 'a');
    const next = { ...typing, messagesMap: { [key]: [...messages, reply] } };
    expect(threadSelectors.portalAIChatsRaw(next).at(-1)).toBe(reply);
    expect(threadSelectors.portalDisplayChatIDs(next)).toEqual([...ids, 'reply']);
  });

  it('tracks thread switches, late thread data and changes to the same thread', () => {
    const ids = threadSelectors.portalDisplayChatIDs;
    expect(ids(state)).toEqual(['question', 'source', 'a1']);
    expect(ids({ ...state, portalThreadId: 'b' })).toEqual(['question', 'source', 'b1']);
    expect(ids({ ...state, threadMaps: {} })).toEqual(['a1']);
    const standalone = { ...thread, type: ThreadType.Standalone };
    expect(ids({ ...state, threadMaps: { topic: [standalone] } })).toEqual(['source', 'a1']);
    const moved = { ...standalone, sourceMessageId: 'later' };
    expect(ids({ ...state, threadMaps: { topic: [moved] } })).toEqual(['later', 'a1']);
  });

  it('updates the fork preview without including sibling rows or sending the optimistic draft', () => {
    const fork = {
      ...state,
      messagesMap: { [key]: [...messages, row('draft', 'user', THREAD_DRAFT_ID)] },
      newThreadMode: ThreadType.Standalone,
      portalThreadId: undefined,
      startToForkThread: true,
      threadStartMessageId: 'later',
    };
    expect(threadSelectors.portalDisplayChatIDs(fork)).toEqual(['later', 'draft']);
    expect(threadSelectors.portalAIChatsRaw(fork).map((m) => m.id)).toEqual(['later']);
    const include = { ...fork, newThreadMode: ThreadType.Continuation };
    expect(threadSelectors.portalDisplayChatIDs(include)).toEqual([
      'question',
      'source',
      'later',
      'draft',
    ]);
    expect(
      threadSelectors.portalDisplayChatIDs({ ...include, threadStartMessageId: 'question' }),
    ).toEqual(['question', 'draft']);
  });
});
