import type { MessageQueueScope } from '@lobechat/types';

import type { ChatStoreState } from '@/store/chat/initialState';

import { laneScopedClearKey } from './conversationClearGeneration';
import { messageMapKey } from './messageMapKey';

export const MESSAGE_QUEUE_CACHE_KEY = 'SWR_USE_FETCH_QUEUED_MESSAGES';

export const messageQueueKey = (
  account: string,
  { sessionId, topicId, threadId }: MessageQueueScope,
) => [MESSAGE_QUEUE_CACHE_KEY, account, sessionId, topicId ?? null, threadId ?? null];

export const isSubmittingQueuedMessage = (s: ChatStoreState) =>
  Boolean(s.queueSubmissions?.[laneScopedClearKey(s.activeId, s.activeTopicId, s.activeThreadId)]);

export const currentQueueTarget = (state: ChatStoreState) => {
  if (!state.activeId || state.activeSessionType === 'group') return;
  const key = messageMapKey(state.activeId, state.activeTopicId);
  return Object.values(state.serverGenerationOperations?.[key] ?? {}).find(
    (op) =>
      !op.groupId &&
      !op.lane.startsWith('browser:') &&
      (op.threadId ?? null) === (state.activeThreadId ?? null) &&
      (op.kind === 'chat' || op.kind === 'continue' || op.kind === 'regenerate'),
  );
};
