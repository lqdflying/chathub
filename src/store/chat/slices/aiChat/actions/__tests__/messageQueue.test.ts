import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSendMessage } from '@/app/[variants]/(main)/chat/(workspace)/@conversation/features/ChatInput/V1Mobile/useSend';
import { useSend } from '@/app/[variants]/(main)/chat/(workspace)/@conversation/features/ChatInput/useSend';
import { MAIN_PASTED_TEXT_SCOPE, usePastedTextStore } from '@/features/ChatInput/pastedText';
import { conversationGenerationService } from '@/services/conversationGeneration';
import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { currentQueueTarget } from '@/store/chat/utils/messageQueue';
import { selectionKey, useNotebookSelections } from '@/store/knowledgeBase/selection';
import { useUserStore } from '@/store/user';

import { TEST_IDS } from './fixtures';
import { TEST_ACCOUNT_SCOPE, resetTestEnvironment, setupMockSelectors } from './helpers';

vi.mock('zustand/traditional', async (importOriginal) => await importOriginal());
vi.mock('@lobehub/analytics/react', () => ({ useAnalytics: () => ({}) }));
vi.mock('@/hooks/useGeminiChineseWarning', () => ({
  useGeminiChineseWarning: () => async () => true,
}));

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
    expect(await pending).toBe(true);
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

  it('queues the assistant default before the knowledge picker mounts', async () => {
    const previous = useAgentStore.getState();
    const request = vi
      .spyOn(conversationGenerationService, 'queueMessage')
      .mockResolvedValue(undefined);
    try {
      useAgentStore.setState({
        agentMap: { [sessionId]: { chatConfig: { defaultAutomaticRag: false }, id: 'one' } },
      });
      useChatStore.setState({ activeTopicId: undefined, internal_shouldUseRAG: () => false });
      useChatStore
        .getState()
        .attachConversationGeneration({ ...active, operationId: 'default', topicId: undefined });
      await useChatStore.getState().queueMessage({ message: 'question', operationId: 'default' });
      expect(request.mock.calls[0][0].config.knowledge).toEqual({
        automatic: false,
        notebooks: ['one'],
      });
    } finally {
      useAgentStore.setState(previous, true);
    }
  });

  it('captures the notebook selection while queueing on an untitled topic', async () => {
    const knowledge = { automatic: false, notebooks: ['library'] };
    useNotebookSelections.setState({
      [selectionKey(TEST_ACCOUNT_SCOPE, sessionId)]: {
        hasPages: true,
        names: [],
        scope: knowledge,
      },
    });
    const request = vi
      .spyOn(conversationGenerationService, 'queueMessage')
      .mockResolvedValue(undefined);
    useChatStore.setState({ activeTopicId: undefined, internal_shouldUseRAG: () => false });
    useChatStore
      .getState()
      .attachConversationGeneration({ ...active, operationId: 'default', topicId: undefined });
    try {
      await useChatStore.getState().queueMessage({ message: 'question', operationId: 'default' });
      expect(request.mock.calls[0][0].config).toMatchObject({ knowledge, ragQuery: undefined });
    } finally {
      useNotebookSelections.setState({}, true);
    }
  });

  it.each([false, true])(
    'clears an acknowledged desktop draft after leaving its topic (pasted text %s)',
    async (pasted) => {
      let resolve!: () => void;
      const request = vi.spyOn(conversationGenerationService, 'queueMessage').mockImplementation(
        () =>
          new Promise<void>((done) => {
            resolve = done;
          }),
      );
      const clearContent = vi.fn();
      const editor = { clearContent, focus: vi.fn(), setExpand: vi.fn() };
      useChatStore.setState({ inputMessage: 'typed', mainInputEditor: editor as never });
      if (pasted) usePastedTextStore.getState().addPastedText(MAIN_PASTED_TEXT_SCOPE, 'paste');
      const { result, unmount } = renderHook(() => useSend());
      try {
        await act(async () => {
          const pending = result.current.send();
          await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
          useChatStore.setState({ activeTopicId: 'other' });
          usePastedTextStore.getState().clearAllPastedTexts();
          resolve();
          await pending;
        });
        expect(request.mock.calls[0][0].content).toBe(pasted ? 'typed\n\npaste' : 'typed');
        expect(clearContent).toHaveBeenCalledOnce();
        expect(useChatStore.getState().inputMessage).toBe('');
        expect(editor.focus).not.toHaveBeenCalled();
      } finally {
        unmount();
        useChatStore.setState({ mainInputEditor: null, inputMessage: '' });
        usePastedTextStore.getState().clearAllPastedTexts();
      }
    },
  );

  it.each(['typed', 'new draft'])(
    'clears only the submitted mobile text after a session change (%s)',
    async (text) => {
      useChatStore.setState({ inputMessage: 'typed' });
      const request = vi
        .spyOn(conversationGenerationService, 'queueMessage')
        .mockImplementationOnce(async () => {
          useChatStore.setState({ activeId: 'other-session', inputMessage: text });
        });
      const { result, unmount } = renderHook(() => useSendMessage());
      try {
        await act(() => result.current.send());
        expect(request.mock.calls[0][0]).toMatchObject({ content: 'typed', sessionId, topicId });
        expect(useChatStore.getState().inputMessage).toBe(text === 'typed' ? '' : text);
      } finally {
        unmount();
        useChatStore.setState({ inputMessage: '' });
      }
    },
  );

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

  it('moves only the saved operation and preserves its streaming progress on Save Topic', () => {
    const state = useChatStore.getState();
    state.detachConversationGeneration('first');
    useChatStore.setState({ activeTopicId: undefined });
    state.attachConversationGeneration({
      ...active,
      phase: 'model',
      revision: 5,
      topicId: undefined,
    });
    state.applyConversationGenerationEvent({
      ...event,
      operationId: 'first',
      payload: {
        ...event.payload,
        assistantMessageId: 'answer',
        lane: 'saved',
        previousLane: 'lane',
      },
    });
    expect(currentQueueTarget(useChatStore.getState())).toBeUndefined();
    expect(useChatStore.getState().serverGenerationOperations[key]?.first).toMatchObject({
      lane: 'saved',
      phase: 'model',
      revision: 5,
      topicId,
    });
    expect(useChatStore.getState().chatLoadingIds).toEqual(['answer']);
  });

  it('recovers a missed Save Topic event on reconnect and ignores an older default attachment', async () => {
    const state = useChatStore.getState();
    state.detachConversationGeneration('first');
    useChatStore.setState({ activeTopicId: undefined });
    const original = { ...active, topicId: undefined };
    state.attachConversationGeneration(original);
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([
      {
        ...active,
        id: 'first',
        lane: 'saved',
        status: 'processing',
      },
    ] as never);
    await state.syncActiveConversationGenerations({ reason: 'visibility' });
    state.attachConversationGeneration(original);
    expect(currentQueueTarget(useChatStore.getState())).toBeUndefined();
    expect(useChatStore.getState().serverGenerationOperations[key]?.first?.lane).toBe('saved');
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
