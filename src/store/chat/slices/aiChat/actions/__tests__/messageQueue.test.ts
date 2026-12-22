import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { conversationGenerationService } from '@/services/conversationGeneration';
import { useChatStore } from '@/store/chat';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { currentQueueTarget } from '@/store/chat/utils/messageQueue';
import { useUserStore } from '@/store/user';

import { TEST_IDS } from './fixtures';
import { TEST_ACCOUNT_SCOPE, resetTestEnvironment, setupMockSelectors } from './helpers';

vi.mock('zustand/traditional', async (importOriginal) => await importOriginal());

const sessionId = TEST_IDS.SESSION_ID;
const topicId = TEST_IDS.TOPIC_ID;
const key = messageMapKey(sessionId, topicId);
const active = {
  assistantMessageId: 'answer',
  clearGeneration: 0,
  generation: 0,
  kind: 'chat' as const,
  lane: 'lane',
  laneGeneration: 1,
  operationId: 'first',
  sessionId,
  topicId,
  userScope: TEST_ACCOUNT_SCOPE,
};
const event = {
  createdAt: new Date(),
  id: 1,
  operationId: 'second',
  payload: {
    assistantMessageId: 'answer2',
    lane: 'lane',
    laneGeneration: 2,
    sessionId,
    started: true,
    topicId,
  },
  revision: 0,
  type: 'queue' as const,
  userId: 'user-a',
};

describe('topic queue in the chat store', () => {
  beforeEach(() => {
    resetTestEnvironment();
    setupMockSelectors({ agentConfig: { model: 'model', provider: 'openai' } });
    useChatStore.setState({
      internal_shouldUseRAG: () => true,
      queueSubmissions: {},
      refreshMessages: vi.fn(async () => {}),
      refreshTopic: vi.fn(async () => {}),
    });
    useChatStore.getState().attachConversationGeneration(active);
  });
  afterEach(() => vi.restoreAllMocks());

  it('does not use a sibling, browser, group or compaction job as the queue target', () => {
    const state = useChatStore.getState();
    expect(currentQueueTarget(state)?.operationId).toBe('first');
    expect(currentQueueTarget({ ...state, activeThreadId: 'thread' })).toBeUndefined();
    expect(currentQueueTarget({ ...state, activeSessionType: 'group' })).toBeUndefined();
    expect(
      currentQueueTarget({
        ...state,
        serverGenerationOperations: {
          [key]: {
            browser: { ...active, lane: 'browser:job' },
            compact: { ...active, kind: 'memory_compaction' },
          },
        },
      }),
    ).toBeUndefined();
  });

  it('queues once against the captured topic even if the user leaves before acknowledgement', async () => {
    let resolve!: () => void;
    const request = vi.spyOn(conversationGenerationService, 'queueMessage').mockImplementation(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    const input = {
      activatedSkillIds: ['writer'],
      message: 'more',
      operationId: active.operationId,
    };
    const pending = useChatStore.getState().queueMessage(input);
    expect(await useChatStore.getState().queueMessage(input)).toBe(false);
    useChatStore.setState({ activeTopicId: 'other', conversationNavigationGeneration: 1 });
    resolve();
    expect(await pending).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          activatedSkillIds: ['writer'],
          model: 'model',
          ragQuery: 'more',
        }),
        content: 'more',
        operationId: 'first',
        sessionId,
        topicId,
      }),
    );
    expect(useChatStore.getState().queueSubmissions).toEqual({});
    expect(useChatStore.getState().activeTopicId).toBe('other');
  });

  it('recovers a consumed draft by its own idempotency key when an acknowledgement is lost', async () => {
    const request = vi
      .spyOn(conversationGenerationService, 'queueMessage')
      .mockRejectedValue(new Error('offline'));
    vi.spyOn(conversationGenerationService, 'listQueuedMessages').mockResolvedValue([]);
    const lookup = vi
      .spyOn(conversationGenerationService, 'getOperationByIdempotencyKey')
      .mockResolvedValue({ id: 'second' } as never);
    const accepted = await useChatStore
      .getState()
      .queueMessage({ message: 'more', operationId: 'first' });
    expect(accepted).toBe(true);
    expect(lookup).toHaveBeenCalledWith(`chat-queue:${request.mock.calls[0][0].id}`);
  });

  it('attaches the new reply offscreen and keeps a late snapshot from replacing it', () => {
    useChatStore.setState({ activeTopicId: 'other', conversationNavigationGeneration: 1 });
    const { applyConversationGenerationEvent, attachConversationGeneration, refreshMessages } =
      useChatStore.getState();
    applyConversationGenerationEvent(event);
    attachConversationGeneration(active);
    const state = useChatStore.getState();
    expect(Object.keys(state.serverGenerationOperations[key])).toEqual(['second']);
    expect(state.chatLoadingIds).toEqual(['answer2']);
    expect(state.activeTopicId).toBe('other');
    expect(refreshMessages).toHaveBeenCalledWith(expect.objectContaining({ sessionId, topicId }));
    expect(
      applyConversationGenerationEvent({
        ...event,
        payload: { status: 'succeeded' },
        revision: 1,
        type: 'done',
      }).applied,
    ).toBe(true);
    expect(useChatStore.getState().chatLoadingIds).toEqual([]);
  });

  it('does not attach or stop a queued Inbox reply from another assistant on reconnect', async () => {
    useChatStore.setState({ activeTopicId: undefined, serverGenerationOperations: {} });
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([
      {
        id: 'inbox-reply',
        kind: 'chat',
        lane: 'inbox',
        sessionId: null,
        status: 'pending',
        topicId: null,
      },
    ] as never);
    const cancel = vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as never);
    await useChatStore.getState().syncActiveConversationGenerations({ reason: 'visibility' });
    expect(currentQueueTarget(useChatStore.getState())).toBeUndefined();
    await useChatStore.getState().stopDurableConversationGeneration();
    expect(cancel).not.toHaveBeenCalled();
  });

  it('does not clear a new account draft when a previous account request settles', async () => {
    vi.spyOn(conversationGenerationService, 'queueMessage').mockImplementation(async () => {
      useUserStore.setState({ ownershipInvalidationGeneration: 2 });
    });
    expect(
      await useChatStore.getState().queueMessage({ message: 'old', operationId: 'first' }),
    ).toBe(false);
  });
});
