import { LOADING_FLAT } from '@lobechat/const';
import { TRPCClientError } from '@trpc/client';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as generationDebugClient from '@/libs/logger/generationDebugClient';
import { conversationGenerationService } from '@/services/conversationGeneration';
import { topicService } from '@/services/topic';
import { agentSelectors } from '@/store/agent/selectors';
import { chatSelectors } from '@/store/chat/selectors';
import { deferredBrowserGenerationLaneKey } from '@/store/chat/utils/deferredBrowserGeneration';
import { discardInFlightGenerationEvents } from '@/store/chat/utils/inFlightGenerationEventBuffer';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { useChatStore } from '../../../../store';
import {
  shouldPersistConversationGenerationCursor,
} from '../conversationGeneration';
import { TEST_IDS, createMockMessage, createMockStoreState } from './fixtures';
import { resetTestEnvironment } from './helpers';

vi.mock('zustand/traditional', async (importOriginal) => await importOriginal());

describe('conversationGeneration store actions', () => {
  beforeEach(() => {
    resetTestEnvironment();
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([]);
    vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as any);
    act(() => {
      useChatStore.setState({
        ...createMockStoreState(),
        internal_dispatchMessage: vi.fn(),
        internal_toggleSupervisorLoading: vi.fn(),
        refreshMessages: vi.fn(() => Promise.resolve()),
        refreshTopic: vi.fn(() => Promise.resolve()),
      });
    });
  });

  afterEach(() => {
    discardInFlightGenerationEvents();
    vi.restoreAllMocks();
  });

  it('attaches an operation and marks the assistant as generating', () => {
    const { result } = renderHook(() => useChatStore());

    act(() => {
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_one',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
    });

    const key = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);
    expect(useChatStore.getState().serverGenerationOperations[key]['cgo_one'].operationId).toBe(
      'cgo_one',
    );
    expect(useChatStore.getState().chatLoadingIds).toContain(TEST_IDS.ASSISTANT_MESSAGE_ID);
  });

  it('moves the generating spinner when a snapshot introduces a new assistant id', () => {
    const { result } = renderHook(() => useChatStore());

    act(() => {
      result.current.attachConversationGeneration({
        assistantMessageId: 'assistant-1',
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_one',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 1,
        operationId: 'cgo_one',
        payload: { assistantMessageId: 'assistant-2', content: 'next turn' },
        revision: 2,
        type: 'snapshot',
        userId: 'user-1',
      });
    });

    const key = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);
    expect(
      useChatStore.getState().serverGenerationOperations[key]['cgo_one'].assistantMessageId,
    ).toBe('assistant-2');
    expect(useChatStore.getState().chatLoadingIds).toEqual(['assistant-2']);
    expect(useChatStore.getState().refreshMessages).toHaveBeenCalled();
  });

  it('clears the previous tool step when visibility sync discovers a new assistant', async () => {
    const key = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);
    useChatStore.setState({
      messagesMap: {
        [key]: [
          createMockMessage({ id: 'step-1', role: 'assistant' }),
          createMockMessage({ id: 'step-2', role: 'assistant' }),
        ],
      },
    });
    const operation = {
      id: 'cgo_tool_steps',
      kind: 'chat',
      lane: 'lane-main',
      sessionId: TEST_IDS.SESSION_ID,
      status: 'processing',
      topicId: TEST_IDS.TOPIC_ID,
    };
    vi.mocked(conversationGenerationService.listActive)
      .mockResolvedValueOnce([{ ...operation, assistantMessageId: 'step-1', revision: 1 }] as any)
      .mockResolvedValueOnce([{ ...operation, assistantMessageId: 'step-2', revision: 4 }] as any);
    vi.spyOn(conversationGenerationService, 'getOperation').mockResolvedValue({
      ...operation,
      status: 'succeeded',
    } as any);
    const sync = useChatStore.getState().syncActiveConversationGenerations;
    await sync({ reason: 'visibility' });
    expect(useChatStore.getState().chatLoadingIds).toEqual(['step-1']);
    await sync({ reason: 'visibility' });
    expect(chatSelectors.isAIGenerating(useChatStore.getState())).toBe(true);
    expect(useChatStore.getState().chatLoadingIds).toContain('step-2');
    await sync({ reason: 'visibility' });
    expect(chatSelectors.isAIGenerating(useChatStore.getState())).toBe(false);
    expect(useChatStore.getState().chatLoadingIds).toEqual([]);
  });

  it('keeps a newer streamed tool step when visibility sync returns an older revision', async () => {
    const key = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);
    const operation = {
      assistantMessageId: 'step-1',
      id: 'cgo_reconnect',
      kind: 'chat',
      lane: 'lane-main',
      phase: 'tools',
      revision: 1,
      sessionId: TEST_IDS.SESSION_ID,
      status: 'processing',
      topicId: TEST_IDS.TOPIC_ID,
    };
    let releaseSync!: () => void;
    const pending = new Promise<void>((resolve) => {
      releaseSync = resolve;
    });
    vi.mocked(conversationGenerationService.listActive)
      .mockResolvedValueOnce([operation] as any)
      .mockImplementationOnce(async () => {
        await pending;
        return [operation] as any;
      });
    const store = useChatStore.getState();
    await store.syncActiveConversationGenerations({ reason: 'initial' });
    expect(useChatStore.getState().chatLoadingIds).toEqual(['step-1']);

    const sync = store.syncActiveConversationGenerations({ reason: 'visibility' });
    const phaseEnteredAt = new Date().toISOString();
    const streamed = { assistantMessageId: 'step-2', phase: 'planning', phaseEnteredAt };
    const result = store.applyConversationGenerationEvent({
      createdAt: phaseEnteredAt,
      id: 2,
      operationId: operation.id,
      payload: streamed,
      revision: 2,
      type: 'snapshot',
      userId: 'user-1',
    });
    expect(result.applied).toBe(true);
    useChatStore.setState({ conversationNavigationGeneration: 1 });
    releaseSync();
    await sync;

    expect(useChatStore.getState().serverGenerationOperations[key][operation.id]).toMatchObject({
      ...streamed,
      generation: 1,
      revision: 2,
    });
    expect(useChatStore.getState().chatLoadingIds).toEqual(['step-2']);
  });

  it('persists planning phase from snapshot and status events', () => {
    const { result } = renderHook(() => useChatStore());
    const key = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);

    act(() => {
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_one',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 1,
        operationId: 'cgo_one',
        payload: {
          assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
          phase: 'planning',
          phaseEnteredAt: '2026-09-18T08:00:00.000Z',
        },
        revision: 2,
        type: 'snapshot',
        userId: 'user-1',
      });
    });

    expect(useChatStore.getState().serverGenerationOperations[key]['cgo_one']).toMatchObject({
      phase: 'planning',
      phaseEnteredAt: '2026-09-18T08:00:00.000Z',
    });

    act(() => {
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 2,
        operationId: 'cgo_one',
        payload: { phase: 'model', status: 'processing' },
        revision: 3,
        type: 'status',
        userId: 'user-1',
      });
    });

    expect(useChatStore.getState().serverGenerationOperations[key]['cgo_one']).toMatchObject({
      phase: 'model',
      phaseEnteredAt: undefined,
    });
  });

  it('applies snapshots to an attached operation after switching topics', () => {
    const { result } = renderHook(() => useChatStore());
    const dispatch = vi.fn();

    act(() => {
      useChatStore.setState({
        activeTopicId: TEST_IDS.TOPIC_ID,
        conversationClearGeneration: 0,
        internal_dispatchMessage: dispatch,
      });
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_one',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      useChatStore.setState({ activeTopicId: 'other-topic' });
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 1,
        operationId: 'cgo_one',
        payload: { content: 'background text' },
        revision: 2,
        type: 'snapshot',
        userId: 'user-1',
      });
    });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        id: TEST_IDS.ASSISTANT_MESSAGE_ID,
        type: 'updateMessage',
        value: { content: 'background text' },
      }),
      { sessionId: TEST_IDS.SESSION_ID, topicId: TEST_IDS.TOPIC_ID },
    );
  });

  it('refreshes an image retry after the user leaves without marking its parent as generating', async () => {
    const refreshMessages = vi.fn(async () => {});
    const { result } = renderHook(() => useChatStore());
    const key = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);

    await act(async () => {
      useChatStore.setState({ refreshMessages });
      result.current.attachConversationGeneration({
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_image',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      useChatStore.setState({ activeTopicId: 'other-topic' });
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 1,
        operationId: 'cgo_image',
        payload: {
          messageId: 'image-tool-1',
          phase: 'tools',
        },
        revision: 2,
        type: 'snapshot',
        userId: 'user-1',
      });
    });

    expect(refreshMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
      }),
    );
    expect(useChatStore.getState().serverGenerationOperations[key].cgo_image).toBeDefined();
    expect(
      useChatStore.getState().serverGenerationOperations[key].cgo_image.assistantMessageId,
    ).toBeUndefined();
    expect(useChatStore.getState().chatLoadingIds).not.toContain(TEST_IDS.ASSISTANT_MESSAGE_ID);
  });

  it('replays a snapshot that arrived before attach while a send enqueue is in flight', () => {
    const { result } = renderHook(() => useChatStore());
    const dispatch = vi.fn();
    const laneKey = `${messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)}:main`;

    act(() => {
      useChatStore.setState({
        durableInFlightEnqueues: {
          [laneKey]: [{ idempotencyKey: 'chat-send:tmp_first', kind: 'chat' }],
        },
        internal_dispatchMessage: dispatch,
      });
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 1,
        operationId: 'cgo_one',
        payload: { content: 'early tokens' },
        revision: 2,
        type: 'snapshot',
        userId: 'user-1',
      });
    });

    expect(dispatch).not.toHaveBeenCalled();

    act(() => {
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_one',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
    });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        id: TEST_IDS.ASSISTANT_MESSAGE_ID,
        type: 'updateMessage',
        value: { content: 'early tokens' },
      }),
      { sessionId: TEST_IDS.SESSION_ID, topicId: TEST_IDS.TOPIC_ID },
    );
  });

  it('clears supervisor loading and detaches on done', () => {
    const { result } = renderHook(() => useChatStore());
    const toggleSupervisor = vi.fn();

    act(() => {
      useChatStore.setState({ internal_toggleSupervisorLoading: toggleSupervisor });
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        groupId: 'group-1',
        kind: 'group_supervisor',
        lane: 'lane-group',
        operationId: 'cgo_one',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 2,
        operationId: 'cgo_one',
        payload: { status: 'succeeded' },
        revision: 3,
        type: 'done',
        userId: 'user-1',
      });
    });

    expect(toggleSupervisor).toHaveBeenCalledWith(false, 'group-1');
    expect(
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ],
    ).toBeUndefined();
    expect(useChatStore.getState().refreshMessages).toHaveBeenCalled();
  });

  it('ignores snapshots after the conversation generation was invalidated', () => {
    const { result } = renderHook(() => useChatStore());
    const dispatch = vi.fn();
    act(() => {
      useChatStore.setState({ internal_dispatchMessage: dispatch });
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_one',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      useChatStore.setState({ conversationClearGeneration: 1 });
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 3,
        operationId: 'cgo_one',
        payload: { content: 'stale' },
        revision: 4,
        type: 'snapshot',
        userId: 'user-1',
      });
    });

    expect(dispatch).not.toHaveBeenCalled();
  });

  it('rebases generation when re-attaching after navigation invalidate', () => {
    const dispatch = vi.fn();
    const { result } = renderHook(() => useChatStore());

    act(() => {
      useChatStore.setState({ internal_dispatchMessage: dispatch });
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_late',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      result.current.internal_invalidateConversation();
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_late',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
    });

    const attached =
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ]['cgo_late'];
    expect(attached.generation).toBe(useChatStore.getState().conversationNavigationGeneration);

    act(() => {
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 4,
        operationId: 'cgo_late',
        payload: { content: 'synced answer' },
        revision: 5,
        type: 'snapshot',
        userId: 'user-1',
      });
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 5,
        operationId: 'cgo_late',
        payload: { status: 'succeeded' },
        revision: 6,
        type: 'done',
        userId: 'user-1',
      });
    });

    expect(dispatch).toHaveBeenCalled();
    expect(useChatStore.getState().chatLoadingIds).toEqual([]);
    expect(
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ],
    ).toBeUndefined();
  });

  it('rejects attach and events after destructive clear generation bump', () => {
    const dispatch = vi.fn();
    const { result } = renderHook(() => useChatStore());

    act(() => {
      useChatStore.setState({ internal_dispatchMessage: dispatch });
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_cleared',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      useChatStore.setState({ conversationClearGeneration: 1 });
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_cleared',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 6,
        operationId: 'cgo_cleared',
        payload: { content: 'should not apply' },
        revision: 7,
        type: 'snapshot',
        userId: 'user-1',
      });
    });

    expect(dispatch).not.toHaveBeenCalled();
    expect(
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ]?.cgo_cleared,
    ).toBeDefined();
  });

  it('ignores replayed events at or below the attached revision', () => {
    const dispatch = vi.fn();
    const { result } = renderHook(() => useChatStore());
    act(() => {
      useChatStore.setState({ internal_dispatchMessage: dispatch });
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_replayed',
        revision: 4,
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 3,
        operationId: 'cgo_replayed',
        payload: { content: 'old content' },
        revision: 4,
        type: 'snapshot',
        userId: 'user-1',
      });
    });

    expect(dispatch).not.toHaveBeenCalled();
  });

  it('detaches operations after stop', async () => {
    const cancel = vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as any);
    const { result } = renderHook(() => useChatStore());

    await act(async () => {
      result.current.attachConversationGeneration({
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_active',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      await result.current.stopDurableConversationGeneration();
    });

    expect(cancel).toHaveBeenCalledWith('cgo_active');
    expect(
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ],
    ).toBeUndefined();
  });

  it('refreshes a pending server tool on Stop even when the terminal event is detached', async () => {
    const key = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);
    const tool = createMockMessage({ content: '', metadata: { serverExecuted: true }, role: 'tool' });
    act(() => useChatStore.setState({ messagesMap: { [key]: [tool] } }));

    await act(async () => {
      await useChatStore.getState().stopDurableConversationGeneration();
    });

    expect(useChatStore.getState().refreshMessages).toHaveBeenCalledTimes(1);
  });

  it('sends cancel only for operations in the active conversation', async () => {
    const cancel = vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as any);
    const { result } = renderHook(() => useChatStore());

    await act(async () => {
      result.current.attachConversationGeneration({
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_active',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      result.current.attachConversationGeneration({
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-other',
        operationId: 'cgo_other',
        sessionId: 'other-session',
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      await result.current.stopDurableConversationGeneration();
    });

    expect(cancel).toHaveBeenCalledWith('cgo_active');
    expect(cancel).not.toHaveBeenCalledWith('cgo_other');
  });

  it('applies snapshots to an attached thread operation even when that thread is hidden', () => {
    const dispatch = vi.fn();
    const { result } = renderHook(() => useChatStore());
    act(() => {
      useChatStore.setState({ activeThreadId: undefined, internal_dispatchMessage: dispatch });
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-thread',
        operationId: 'cgo_thread',
        sessionId: TEST_IDS.SESSION_ID,
        threadId: 'thread-1',
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 4,
        operationId: 'cgo_thread',
        payload: { content: 'hidden update' },
        revision: 1,
        type: 'snapshot',
        userId: 'user-1',
      });
    });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        id: TEST_IDS.ASSISTANT_MESSAGE_ID,
        value: expect.objectContaining({ content: 'hidden update' }),
      }),
      { sessionId: TEST_IDS.SESSION_ID, topicId: TEST_IDS.TOPIC_ID },
    );
  });

  it('stops only the exact active thread lane', async () => {
    const cancel = vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as any);
    const { result } = renderHook(() => useChatStore());
    await act(async () => {
      useChatStore.setState({ activeThreadId: 'thread-1' });
      result.current.attachConversationGeneration({
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_main',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      result.current.attachConversationGeneration({
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-thread',
        operationId: 'cgo_thread',
        sessionId: TEST_IDS.SESSION_ID,
        threadId: 'thread-1',
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      await result.current.stopDurableConversationGeneration({ threadId: 'thread-1' });
    });

    expect(cancel).toHaveBeenCalledWith('cgo_thread');
    expect(cancel).not.toHaveBeenCalledWith('cgo_main');
  });

  it('uses operation kind to stop a supervisor without cancelling group agents', async () => {
    const cancel = vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as any);
    const { result } = renderHook(() => useChatStore());
    await act(async () => {
      result.current.attachConversationGeneration({
        clearGeneration: 0,
        generation: 0,
        groupId: 'group-1',
        kind: 'group_supervisor',
        lane: 'lane-supervisor',
        operationId: 'cgo_supervisor',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      result.current.attachConversationGeneration({
        clearGeneration: 0,
        generation: 0,
        groupId: 'group-1',
        kind: 'group_agent',
        lane: 'lane-agent',
        operationId: 'cgo_agent',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      await result.current.stopDurableConversationGeneration({ kind: 'group_supervisor' });
    });

    expect(cancel).toHaveBeenCalledWith('cgo_supervisor');
    expect(cancel).not.toHaveBeenCalledWith('cgo_agent');
  });

  it('tombstones an attached supervisor operation so a failed cancel cannot reattach via sync', async () => {
    const cancel = vi
      .spyOn(conversationGenerationService, 'cancel')
      .mockRejectedValue(new Error('cancel lost'));
    const listActive = vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([]);
    const { result } = renderHook(() => useChatStore());
    const topicKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);
    const laneKey = `${topicKey}:main`;

    await act(async () => {
      result.current.attachConversationGeneration({
        clearGeneration: 0,
        generation: 0,
        groupId: 'group-1',
        kind: 'group_supervisor',
        lane: 'lane-supervisor',
        laneGeneration: 3,
        operationId: 'cgo_supervisor',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      await result.current.stopDurableConversationGeneration({ kind: 'group_supervisor' });
    });

    // The attached operation is tombstoned even though its cancel failed.
    expect(
      useChatStore.getState().conversationLaneStopMarkers[laneKey]?.stoppedOperationIds,
    ).toContain('cgo_supervisor');
    expect(
      useChatStore.getState().serverGenerationOperations[topicKey]?.cgo_supervisor,
    ).toBeUndefined();

    // A later sync rediscovers the still-processing supervisor operation: the
    // marker fences it, sync re-cancels, and it is never reattached.
    listActive.mockResolvedValue([
      {
        id: 'cgo_supervisor',
        idempotencyKey: 'group-supervisor:group-1:3',
        kind: 'group_supervisor',
        lane: 'lane-supervisor',
        laneGeneration: 3,
        sessionId: TEST_IDS.SESSION_ID,
        status: 'processing',
        topicId: TEST_IDS.TOPIC_ID,
      },
    ] as any);

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(cancel).toHaveBeenCalledWith('cgo_supervisor');
    expect(
      useChatStore.getState().serverGenerationOperations[topicKey]?.cgo_supervisor,
    ).toBeUndefined();
  });

  it('cancels only durable operations whose assistant message is being deleted', async () => {
    const cancel = vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as any);
    const { result } = renderHook(() => useChatStore());
    await act(async () => {
      result.current.attachConversationGeneration({
        assistantMessageId: 'assistant-keep',
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-keep',
        operationId: 'cgo_keep',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      result.current.attachConversationGeneration({
        assistantMessageId: 'assistant-delete',
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-delete',
        operationId: 'cgo_delete',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      await result.current.cancelAndDetachDurableOps({
        assistantMessageIds: ['assistant-delete'],
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
      });
    });

    expect(cancel).toHaveBeenCalledWith('cgo_delete');
    expect(cancel).not.toHaveBeenCalledWith('cgo_keep');
  });

  it('syncs only the active thread and preserves server lane metadata', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([
      {
        assistantMessageId: 'assistant-thread',
        id: 'cgo_thread',
        kind: 'chat',
        lane: 'lane-thread',
        laneGeneration: 4,
        sessionId: TEST_IDS.SESSION_ID,
        status: 'processing',
        threadId: 'thread-1',
        topicId: TEST_IDS.TOPIC_ID,
      },
      {
        id: 'cgo_hidden',
        kind: 'chat',
        lane: 'lane-hidden',
        laneGeneration: 2,
        sessionId: TEST_IDS.SESSION_ID,
        status: 'processing',
        threadId: 'thread-2',
        topicId: TEST_IDS.TOPIC_ID,
      },
    ] as any);
    act(() => {
      useChatStore.setState({ activeThreadId: 'thread-1' });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    const operations =
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ];
    expect(operations.cgo_thread).toMatchObject({
      kind: 'chat',
      lane: 'lane-thread',
      laneGeneration: 4,
      threadId: 'thread-1',
    });
    expect(operations.cgo_hidden).toBeUndefined();
  });

  it('keeps planning phase when syncing listActive rows', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([
      {
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        id: 'cgo_planning_sync',
        kind: 'chat',
        lane: 'lane-main',
        laneGeneration: 1,
        phase: 'planning',
        phaseEnteredAt: '2026-09-18T08:00:00.000Z',
        revision: 4,
        sessionId: TEST_IDS.SESSION_ID,
        status: 'processing',
        topicId: TEST_IDS.TOPIC_ID,
        updatedAt: '2026-09-18T08:01:00.000Z',
      },
    ] as any);

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ].cgo_planning_sync,
    ).toMatchObject({
      phase: 'planning',
      phaseEnteredAt: '2026-09-18T08:00:00.000Z',
    });
  });

  it('does not restart planning elapsed time from a heartbeat updatedAt', async () => {
    const topicKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);
    const phaseEnteredAt = new Date(Date.now() - 25_000).toISOString();

    act(() => {
      useChatStore.getState().attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        laneGeneration: 1,
        operationId: 'cgo_planning_clock',
        phase: 'planning',
        phaseEnteredAt,
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
    });

    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([
      {
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        id: 'cgo_planning_clock',
        kind: 'chat',
        lane: 'lane-main',
        laneGeneration: 1,
        phase: 'planning',
        revision: 8,
        sessionId: TEST_IDS.SESSION_ID,
        status: 'processing',
        topicId: TEST_IDS.TOPIC_ID,
        updatedAt: new Date().toISOString(),
      },
    ] as any);

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations({ reason: 'visibility' });
    });

    expect(useChatStore.getState().serverGenerationOperations[topicKey].cgo_planning_clock).toMatchObject(
      {
        phase: 'planning',
        phaseEnteredAt,
      },
    );
  });

  it('re-cancels and skips attach when the lane is marked stopped', async () => {
    const cancel = vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as any);
    const laneKey = `${messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)}:main`;
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([
      {
        id: 'cgo_stopped_lane',
        kind: 'chat',
        lane: 'lane-stopped',
        laneGeneration: 2,
        sessionId: TEST_IDS.SESSION_ID,
        status: 'processing',
        topicId: TEST_IDS.TOPIC_ID,
      },
    ] as any);

    act(() => {
      useChatStore.setState({
        conversationLaneStopMarkers: {
          [laneKey]: {
            laneGenerations: { 'lane-stopped': 2 },
            stoppedIdempotencyKeys: [],
            stoppedOperationIds: ['cgo_stopped_lane'],
          },
        },
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(cancel).toHaveBeenCalledWith('cgo_stopped_lane');
    expect(
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ]?.cgo_stopped_lane,
    ).toBeUndefined();
  });

  it('allows attach when sync discovers a newer lane generation after Stop', async () => {
    const cancel = vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as any);
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([
      {
        id: 'cgo_replacement',
        kind: 'chat',
        lane: 'lane-replacement',
        laneGeneration: 4,
        sessionId: TEST_IDS.SESSION_ID,
        status: 'processing',
        topicId: TEST_IDS.TOPIC_ID,
      },
    ] as any);
    const laneKey = `${messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)}:main`;

    act(() => {
      useChatStore.setState({
        conversationLaneStopMarkers: {
          [laneKey]: {
            laneGenerations: { 'lane-replacement': 3 },
            stoppedIdempotencyKeys: [],
            stoppedOperationIds: ['cgo_old'],
          },
        },
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(cancel).not.toHaveBeenCalled();
    expect(
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ]?.cgo_replacement,
    ).toMatchObject({ operationId: 'cgo_replacement' });
  });

  it('allows a replacement group supervisor after Stop when lane generation advances', async () => {
    const cancel = vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as any);
    const toggleSupervisor = vi.fn();
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([
      {
        groupId: 'group-1',
        id: 'cgo_group_replacement',
        kind: 'group_supervisor',
        lane: 'lane-group',
        laneGeneration: 5,
        sessionId: TEST_IDS.SESSION_ID,
        status: 'processing',
        topicId: TEST_IDS.TOPIC_ID,
      },
    ] as any);
    const laneKey = `${messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)}:main`;

    act(() => {
      useChatStore.setState({
        conversationLaneStopMarkers: {
          [laneKey]: {
            laneGenerations: { 'lane-group': 4 },
            stoppedIdempotencyKeys: [],
            stoppedOperationIds: ['cgo_group_old'],
          },
        },
        internal_toggleSupervisorLoading: toggleSupervisor,
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(cancel).not.toHaveBeenCalled();
    expect(
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ]?.cgo_group_replacement,
    ).toMatchObject({ operationId: 'cgo_group_replacement', kind: 'group_supervisor' });
    expect(toggleSupervisor).toHaveBeenCalledWith(true, 'group-1');
  });

  it('does not cancel a portal operation on a different server lane after a main-lane Stop', async () => {
    const cancel = vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as any);
    const mainLaneKey = `${messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)}:main`;
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([
      {
        id: 'cgo_portal',
        kind: 'chat',
        lane: 'lane-portal',
        laneGeneration: 1,
        sessionId: TEST_IDS.SESSION_ID,
        status: 'processing',
        threadId: 'thread-1',
        topicId: TEST_IDS.TOPIC_ID,
      },
    ] as any);

    act(() => {
      useChatStore.setState({
        activeThreadId: 'thread-1',
        conversationLaneStopMarkers: {
          [mainLaneKey]: {
            laneGenerations: { 'lane-main': 5 },
            stoppedIdempotencyKeys: [],
            stoppedOperationIds: ['cgo_main_stopped'],
          },
        },
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(cancel).not.toHaveBeenCalled();
    expect(
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ]?.cgo_portal,
    ).toMatchObject({ operationId: 'cgo_portal', threadId: 'thread-1' });
  });

  it('does not cancel a different server lane through a topic-wide tombstone cutoff', async () => {
    const cancel = vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as any);
    const topicKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([
      {
        id: 'cgo_other_lane',
        kind: 'chat',
        lane: 'lane-other',
        laneGeneration: 1,
        sessionId: TEST_IDS.SESSION_ID,
        status: 'processing',
        topicId: TEST_IDS.TOPIC_ID,
      },
    ] as any);

    act(() => {
      useChatStore.setState({
        conversationLaneStopMarkers: {
          [topicKey]: {
            laneGenerations: { 'lane-main': 5 },
            stoppedIdempotencyKeys: [],
            stoppedOperationIds: ['cgo_main_stopped'],
          },
        },
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(cancel).not.toHaveBeenCalled();
    expect(
      useChatStore.getState().serverGenerationOperations[topicKey]?.cgo_other_lane,
    ).toMatchObject({ operationId: 'cgo_other_lane' });
  });

  it('cancels a pre-Stop operation that was invisible to the Stop snapshot via its in-flight idempotency key', async () => {
    const cancel = vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as any);
    const listActive = vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([]);
    const laneKey = `${messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)}:main`;

    act(() => {
      useChatStore.setState({
        durableInFlightEnqueues: {
          [laneKey]: [{ idempotencyKey: 'chat-send:temp-late', kind: 'chat' }],
        },
      });
    });

    await act(async () => {
      await useChatStore.getState().stopGenerateMessage();
    });

    expect(
      useChatStore.getState().conversationLaneStopMarkers[laneKey]?.stoppedIdempotencyKeys,
    ).toContain('chat-send:temp-late');

    // The pre-Stop operation only becomes visible to the server after the Stop
    // snapshot; sync must cancel it instead of reviving it.
    listActive.mockResolvedValue([
      {
        id: 'cgo_late',
        idempotencyKey: 'chat-send:temp-late',
        kind: 'chat',
        lane: 'lane-late',
        laneGeneration: 1,
        sessionId: TEST_IDS.SESSION_ID,
        status: 'processing',
        topicId: TEST_IDS.TOPIC_ID,
      },
    ] as any);

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(cancel).toHaveBeenCalledWith('cgo_late');
    expect(
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ]?.cgo_late,
    ).toBeUndefined();
  });

  it('attaches a deliberate post-Stop send whose idempotency key was never fenced', async () => {
    const cancel = vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as any);
    const listActive = vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([]);
    const laneKey = `${messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)}:main`;

    act(() => {
      useChatStore.setState({
        durableInFlightEnqueues: {
          [laneKey]: [{ idempotencyKey: 'chat-send:temp-late', kind: 'chat' }],
        },
      });
    });

    await act(async () => {
      await useChatStore.getState().stopGenerateMessage();
    });

    listActive.mockResolvedValue([
      {
        id: 'cgo_new_send',
        idempotencyKey: 'chat-send:temp-new',
        kind: 'chat',
        lane: 'lane-late',
        laneGeneration: 2,
        sessionId: TEST_IDS.SESSION_ID,
        status: 'processing',
        topicId: TEST_IDS.TOPIC_ID,
      },
    ] as any);

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(cancel).not.toHaveBeenCalled();
    expect(
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ]?.cgo_new_send,
    ).toMatchObject({ operationId: 'cgo_new_send' });
  });

  it('cancels a relocated auto-topic operation whose source-lane idempotency key was fenced', async () => {
    const cancel = vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as any);
    const listActive = vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([]);
    const defaultLaneKey = `${messageMapKey(TEST_IDS.SESSION_ID, null)}:main`;

    act(() => {
      useChatStore.setState({
        activeTopicId: null,
        durableInFlightEnqueues: {
          [defaultLaneKey]: [{ idempotencyKey: 'chat-send:temp-relocate', kind: 'chat' }],
        },
        // The auto-created topic is already in the map when sync runs, so the
        // operation would attach without the idempotency fence.
        topicMaps: { [TEST_IDS.SESSION_ID]: [{ id: 'topic-auto-created' } as any] },
      });
    });

    await act(async () => {
      await useChatStore.getState().stopGenerateMessage();
    });

    // The server auto-created a topic and persisted the operation under the new
    // id; the Stop marker lives on the source (default topic) lane.
    listActive.mockResolvedValue([
      {
        id: 'cgo_relocated',
        idempotencyKey: 'chat-send:temp-relocate',
        kind: 'chat',
        lane: 'lane-relocated',
        laneGeneration: 1,
        sessionId: TEST_IDS.SESSION_ID,
        status: 'processing',
        topicId: 'topic-auto-created',
      },
    ] as any);

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(cancel).toHaveBeenCalledWith('cgo_relocated');
    expect(
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, 'topic-auto-created')
      ]?.cgo_relocated,
    ).toBeUndefined();
  });

  it('chat Stop fences chat-family work but keeps a translation operation applying events', async () => {
    const cancel = vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as any);
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([]);
    const { result } = renderHook(() => useChatStore());
    const topicKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);

    act(() => {
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-chat',
        operationId: 'cgo_chat',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      result.current.attachConversationGeneration({
        clearGeneration: 0,
        generation: 0,
        kind: 'translation',
        lane: 'lane-translation',
        operationId: 'cgo_translation',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
    });

    await act(async () => {
      await result.current.stopGenerateMessage();
    });

    // Chat work is cancelled and detached; the translation survives the Stop.
    expect(cancel).toHaveBeenCalledWith('cgo_chat');
    expect(cancel).not.toHaveBeenCalledWith('cgo_translation');
    expect(useChatStore.getState().serverGenerationOperations[topicKey]?.cgo_chat).toBeUndefined();
    expect(
      useChatStore.getState().serverGenerationOperations[topicKey]?.cgo_translation,
    ).toMatchObject({ operationId: 'cgo_translation' });

    // The lane epoch bump must not suppress the translation's events.
    act(() => {
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 1,
        operationId: 'cgo_translation',
        payload: {},
        revision: 3,
        type: 'snapshot',
        userId: 'user-1',
      });
    });

    expect(
      useChatStore.getState().serverGenerationOperations[topicKey]?.cgo_translation?.revision,
    ).toBe(3);
  });

  it('skips sync attach when the loaded topic list is explicitly empty', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([
      {
        id: 'cgo_deleted_topic',
        kind: 'chat',
        lane: 'lane-deleted',
        laneGeneration: 2,
        sessionId: TEST_IDS.SESSION_ID,
        status: 'processing',
        topicId: TEST_IDS.TOPIC_ID,
      },
    ] as any);

    act(() => {
      useChatStore.setState({
        topicMaps: { [TEST_IDS.SESSION_ID]: [] },
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ]?.cgo_deleted_topic,
    ).toBeUndefined();
  });

  it('uses quiet listActive for scoped cancellation without surfacing fetch errors', async () => {
    const listActive = vi
      .spyOn(conversationGenerationService, 'listActive')
      .mockRejectedValue(new Error('network down'));
    const { result } = renderHook(() => useChatStore());

    await act(async () => {
      await result.current.cancelActiveDurableOpsInScope({
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
      });
    });

    expect(listActive).toHaveBeenCalledWith({ quiet: true });
  });

  it('applies snapshots for the open portal thread even when activeThreadId is empty', () => {
    const dispatch = vi.fn();
    const { result } = renderHook(() => useChatStore());
    act(() => {
      useChatStore.setState({
        activeThreadId: undefined,
        internal_dispatchMessage: dispatch,
        portalThreadId: 'thread-1',
      });
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-thread',
        operationId: 'cgo_portal',
        sessionId: TEST_IDS.SESSION_ID,
        threadId: 'thread-1',
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 5,
        operationId: 'cgo_portal',
        payload: { content: 'portal update' },
        revision: 1,
        type: 'snapshot',
        userId: 'user-1',
      });
    });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        id: TEST_IDS.ASSISTANT_MESSAGE_ID,
        value: expect.objectContaining({ content: 'portal update' }),
      }),
      expect.anything(),
    );
  });

  it('syncs the portal thread when that is the visible conversation', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([
      {
        assistantMessageId: 'assistant-portal',
        groupId: 'group-1',
        id: 'cgo_portal',
        kind: 'group_supervisor',
        lane: 'lane-portal',
        laneGeneration: 2,
        sessionId: TEST_IDS.SESSION_ID,
        status: 'processing',
        threadId: 'thread-1',
        topicId: TEST_IDS.TOPIC_ID,
      },
    ] as any);
    const toggleSupervisor = vi.fn();
    act(() => {
      useChatStore.setState({
        activeThreadId: undefined,
        internal_toggleSupervisorLoading: toggleSupervisor,
        portalThreadId: 'thread-1',
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ].cgo_portal,
    ).toMatchObject({ threadId: 'thread-1' });
    expect(toggleSupervisor).toHaveBeenCalledWith(true, 'group-1');
  });

  it('does not detach a send that started after stop collected its targets', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(conversationGenerationService, 'cancel').mockImplementation(async (id) => {
      if (id === 'cgo_old') await gate;
      return {} as any;
    });
    const { result } = renderHook(() => useChatStore());

    await act(async () => {
      result.current.attachConversationGeneration({
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-old',
        operationId: 'cgo_old',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
    });

    let stopPromise: Promise<void> = Promise.resolve();
    await act(async () => {
      stopPromise = result.current.cancelAndDetachDurableOps();
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-new',
        operationId: 'cgo_new',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      release();
      await stopPromise;
    });

    const ops =
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ];
    expect(ops['cgo_new']?.operationId).toBe('cgo_new');
    expect(ops['cgo_old']).toBeUndefined();
  });

  it('does not detach an attach that landed while listActive was in flight', async () => {
    let release!: (value: unknown[]) => void;
    const gate = new Promise<unknown[]>((resolve) => {
      release = resolve;
    });
    vi.spyOn(conversationGenerationService, 'listActive').mockImplementation(
      async () => (await gate) as any,
    );
    const logSpy = vi
      .spyOn(generationDebugClient, 'logGenerationDebugClientSafe')
      .mockImplementation(() => undefined);
    const { result } = renderHook(() => useChatStore());
    const topicKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);

    let syncPromise: Promise<void> = Promise.resolve();
    await act(async () => {
      syncPromise = result.current.syncActiveConversationGenerations({ reason: 'topic_change' });
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-new',
        operationId: 'cgo_new',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      release([]);
      await syncPromise;
    });

    expect(useChatStore.getState().serverGenerationOperations[topicKey]?.cgo_new?.operationId).toBe(
      'cgo_new',
    );
    expect(useChatStore.getState().chatLoadingIds).toContain(TEST_IDS.ASSISTANT_MESSAGE_ID);
    expect(logSpy).toHaveBeenCalledWith(
      'sync_summary',
      expect.objectContaining({
        detachedCount: 0,
        keptPostStartAttachCount: 1,
        reason: 'topic_change',
      }),
    );

    act(() => {
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 2,
        operationId: 'cgo_new',
        payload: { status: 'succeeded' },
        revision: 1,
        type: 'done',
        userId: 'user-1',
      });
    });

    await vi.waitFor(() => {
      expect(logSpy).toHaveBeenCalledWith(
        'event_applied_terminal',
        expect.objectContaining({ type: 'done' }),
      );
    });
  });

  it('reconciles a leftover attach that finished while listActive was empty', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([]);
    vi.spyOn(conversationGenerationService, 'getOperation').mockResolvedValue({
      id: 'cgo_old',
      sessionId: TEST_IDS.SESSION_ID,
      status: 'succeeded',
      topicId: TEST_IDS.TOPIC_ID,
    } as any);
    const logSpy = vi
      .spyOn(generationDebugClient, 'logGenerationDebugClientSafe')
      .mockImplementation(() => undefined);
    const { result } = renderHook(() => useChatStore());
    const topicKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);

    act(() => {
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-old',
        operationId: 'cgo_old',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
    });
    expect(useChatStore.getState().chatLoadingIds).toContain(TEST_IDS.ASSISTANT_MESSAGE_ID);

    await act(async () => {
      await result.current.syncActiveConversationGenerations({ reason: 'topic_change' });
    });

    expect(useChatStore.getState().serverGenerationOperations[topicKey]?.cgo_old).toBeUndefined();
    expect(useChatStore.getState().chatLoadingIds).not.toContain(TEST_IDS.ASSISTANT_MESSAGE_ID);
    expect(useChatStore.getState().refreshMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
      }),
    );
    expect(logSpy).toHaveBeenCalledWith(
      'sync_summary',
      expect.objectContaining({
        detachedCount: 1,
        keptPostStartAttachCount: 0,
        reason: 'topic_change',
      }),
    );
    await vi.waitFor(() => {
      expect(logSpy).toHaveBeenCalledWith(
        'event_applied_terminal',
        expect.objectContaining({ type: 'done' }),
      );
    });
  });

  it('discards a stale listActive snapshot after a newer sync has started', async () => {
    const processing = {
      assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
      id: 'cgo_stale',
      kind: 'chat',
      lane: 'lane-stale',
      sessionId: TEST_IDS.SESSION_ID,
      status: 'processing',
      topicId: TEST_IDS.TOPIC_ID,
    };
    let releaseInitial!: () => void;
    const initialGate = new Promise<void>((resolve) => {
      releaseInitial = resolve;
    });
    vi.spyOn(conversationGenerationService, 'listActive')
      .mockImplementationOnce(async () => {
        await initialGate;
        return [processing] as any;
      })
      .mockResolvedValue([]);
    vi.spyOn(conversationGenerationService, 'getOperation').mockResolvedValue({
      ...processing,
      status: 'succeeded',
    } as any);
    const { result } = renderHook(() => useChatStore());
    const topicKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);
    act(() => {
      useChatStore.setState({
        messagesMap: {
          [topicKey]: [
            {
              content: LOADING_FLAT,
              createdAt: Date.now(),
              id: TEST_IDS.ASSISTANT_MESSAGE_ID,
              role: 'assistant',
            },
          ],
        },
      });
    });

    let initialSync: Promise<void> = Promise.resolve();
    await act(async () => {
      initialSync = result.current.syncActiveConversationGenerations({ reason: 'initial' });
    });
    await act(async () => {
      await result.current.syncActiveConversationGenerations({ reason: 'visibility' });
    });
    await act(async () => {
      releaseInitial();
      await initialSync;
    });

    expect(useChatStore.getState().serverGenerationOperations[topicKey]?.cgo_stale).toBeUndefined();
    expect(useChatStore.getState().chatLoadingIds).not.toContain(TEST_IDS.ASSISTANT_MESSAGE_ID);
    expect(useChatStore.getState().refreshMessages).toHaveBeenCalled();
  });

  it('discards a stale snapshot that arrives while a newer listActive is still pending', async () => {
    const processing = {
      assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
      id: 'cgo_overlap',
      kind: 'chat',
      lane: 'lane-overlap',
      sessionId: TEST_IDS.SESSION_ID,
      status: 'processing',
      topicId: TEST_IDS.TOPIC_ID,
    };
    let releaseInitial!: () => void;
    let releaseNewer!: () => void;
    const initialGate = new Promise<void>((resolve) => {
      releaseInitial = resolve;
    });
    const newerGate = new Promise<void>((resolve) => {
      releaseNewer = resolve;
    });
    vi.spyOn(conversationGenerationService, 'listActive')
      .mockImplementationOnce(async () => {
        await initialGate;
        return [processing] as any;
      })
      .mockImplementationOnce(async () => {
        await newerGate;
        return [];
      });
    vi.spyOn(conversationGenerationService, 'getOperation').mockResolvedValue({
      ...processing,
      status: 'succeeded',
    } as any);
    const { result } = renderHook(() => useChatStore());
    const topicKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);
    act(() => {
      useChatStore.setState({
        messagesMap: {
          [topicKey]: [
            {
              content: LOADING_FLAT,
              createdAt: Date.now(),
              id: TEST_IDS.ASSISTANT_MESSAGE_ID,
              role: 'assistant',
            },
          ],
        },
      });
    });

    let initialSync: Promise<void> = Promise.resolve();
    let newerSync: Promise<void> = Promise.resolve();
    await act(async () => {
      initialSync = result.current.syncActiveConversationGenerations({ reason: 'initial' });
      newerSync = result.current.syncActiveConversationGenerations({ reason: 'visibility' });
    });
    await act(async () => {
      releaseInitial();
      await initialSync;
    });
    expect(useChatStore.getState().serverGenerationOperations[topicKey]?.cgo_overlap).toBeUndefined();

    await act(async () => {
      releaseNewer();
      await newerSync;
    });

    expect(useChatStore.getState().serverGenerationOperations[topicKey]?.cgo_overlap).toBeUndefined();
    expect(useChatStore.getState().chatLoadingIds).not.toContain(TEST_IDS.ASSISTANT_MESSAGE_ID);
    expect(useChatStore.getState().refreshMessages).toHaveBeenCalled();
  });

  it('keeps a leftover attach that is still processing when listActive is empty', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([]);
    vi.spyOn(conversationGenerationService, 'getOperation').mockResolvedValue({
      id: 'cgo_live',
      sessionId: TEST_IDS.SESSION_ID,
      status: 'processing',
      topicId: TEST_IDS.TOPIC_ID,
    } as any);
    const logSpy = vi
      .spyOn(generationDebugClient, 'logGenerationDebugClientSafe')
      .mockImplementation(() => undefined);
    const { result } = renderHook(() => useChatStore());
    const topicKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);

    act(() => {
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-live',
        operationId: 'cgo_live',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
    });

    await act(async () => {
      await result.current.syncActiveConversationGenerations({ reason: 'visibility' });
    });

    expect(useChatStore.getState().serverGenerationOperations[topicKey]?.cgo_live?.operationId).toBe(
      'cgo_live',
    );
    expect(useChatStore.getState().chatLoadingIds).toContain(TEST_IDS.ASSISTANT_MESSAGE_ID);
    expect(logSpy).toHaveBeenCalledWith(
      'sync_summary',
      expect.objectContaining({
        detachedCount: 0,
        keptPostStartAttachCount: 0,
        reason: 'visibility',
      }),
    );
  });

  it('keeps an attached job when status lookup fails transiently', async () => {
    vi.spyOn(conversationGenerationService, 'getOperation').mockRejectedValue(
      new TypeError('Failed to fetch'),
    );
    const { result } = renderHook(() => useChatStore());
    const topicKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);

    act(() => {
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-live',
        operationId: 'cgo_probe',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
    });

    await act(async () => {
      await result.current.reconcileConversationGeneration('cgo_probe');
    });

    expect(useChatStore.getState().serverGenerationOperations[topicKey]?.cgo_probe?.operationId).toBe(
      'cgo_probe',
    );
    expect(useChatStore.getState().chatLoadingIds).toContain(TEST_IDS.ASSISTANT_MESSAGE_ID);
    expect(useChatStore.getState().refreshMessages).not.toHaveBeenCalled();
  });

  it('detaches a confirmed missing operation after NOT_FOUND', async () => {
    const notFound = Object.assign(new TRPCClientError('Generation operation was not found.'), {
      data: { code: 'NOT_FOUND' },
    });
    vi.spyOn(conversationGenerationService, 'getOperation').mockRejectedValue(notFound);
    const { result } = renderHook(() => useChatStore());
    const topicKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);

    act(() => {
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-gone',
        operationId: 'cgo_gone',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
    });

    await act(async () => {
      await result.current.reconcileConversationGeneration('cgo_gone');
    });

    expect(useChatStore.getState().serverGenerationOperations[topicKey]?.cgo_gone).toBeUndefined();
    expect(useChatStore.getState().chatLoadingIds).not.toContain(TEST_IDS.ASSISTANT_MESSAGE_ID);
    expect(useChatStore.getState().refreshMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
      }),
    );
  });

  it('still attaches a processing job returned by listActive', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValue([
      {
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        id: 'cgo_live',
        kind: 'chat',
        lane: 'lane-live',
        laneGeneration: 1,
        sessionId: TEST_IDS.SESSION_ID,
        status: 'processing',
        topicId: TEST_IDS.TOPIC_ID,
      },
    ] as any);

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    const operations =
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ];
    expect(operations.cgo_live).toMatchObject({
      kind: 'chat',
      lane: 'lane-live',
      operationId: 'cgo_live',
    });
    expect(useChatStore.getState().chatLoadingIds).toContain(TEST_IDS.ASSISTANT_MESSAGE_ID);
  });

  it('does not cancel a topic title when Stop uses the default chat family', async () => {
    const cancel = vi.spyOn(conversationGenerationService, 'cancel').mockResolvedValue({} as any);
    const { result } = renderHook(() => useChatStore());
    await act(async () => {
      result.current.attachConversationGeneration({
        clearGeneration: 0,
        generation: 0,
        kind: 'topic_title',
        lane: 'lane-title',
        operationId: 'cgo_title',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      result.current.attachConversationGeneration({
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-chat',
        operationId: 'cgo_chat',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      await result.current.stopDurableConversationGeneration();
    });

    expect(cancel).toHaveBeenCalledWith('cgo_chat');
    expect(cancel).not.toHaveBeenCalledWith('cgo_title');
  });

  it('refreshes messages when returning to a loading placeholder with no active job', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValueOnce([] as any);
    const refreshMessages = vi.fn(async () => {});
    const refreshTopic = vi.fn(async () => {});

    act(() => {
      useChatStore.setState({
        activeId: TEST_IDS.SESSION_ID,
        activeTopicId: TEST_IDS.TOPIC_ID,
        messagesMap: {
          [messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)]: [
            {
              content: LOADING_FLAT,
              id: TEST_IDS.ASSISTANT_MESSAGE_ID,
              role: 'assistant',
            },
          ],
        },
        refreshMessages,
        refreshTopic,
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(refreshMessages).toHaveBeenCalled();
    expect(refreshTopic).toHaveBeenCalled();
  });

  it('deletes an orphaned stale loading placeholder left by an interrupted browser turn', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValueOnce([] as any);
    const internal_deleteMessage = vi.fn(async () => {});
    const refreshMessages = vi.fn(async () => {});
    const refreshTopic = vi.fn(async () => {});

    act(() => {
      useChatStore.setState({
        activeId: TEST_IDS.SESSION_ID,
        activeTopicId: TEST_IDS.TOPIC_ID,
        internal_deleteMessage,
        messagesMap: {
          [messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)]: [
            {
              content: LOADING_FLAT,
              createdAt: Date.now() - 10 * 60 * 1000,
              id: 'assistant-orphan',
              role: 'assistant',
            },
          ],
        },
        refreshMessages,
        refreshTopic,
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(internal_deleteMessage).toHaveBeenCalledWith('assistant-orphan');
    expect(refreshMessages).toHaveBeenCalled();
  });

  it('keeps a fresh loading placeholder that a live producer may still finalize', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValueOnce([] as any);
    const internal_deleteMessage = vi.fn(async () => {});

    act(() => {
      useChatStore.setState({
        activeId: TEST_IDS.SESSION_ID,
        activeTopicId: TEST_IDS.TOPIC_ID,
        internal_deleteMessage,
        messagesMap: {
          [messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)]: [
            {
              content: LOADING_FLAT,
              createdAt: Date.now(),
              id: 'assistant-fresh',
              role: 'assistant',
            },
          ],
        },
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(internal_deleteMessage).not.toHaveBeenCalled();
  });

  it('keeps a stale placeholder while its browser turn is still loading in this tab', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValueOnce([] as any);
    const internal_deleteMessage = vi.fn(async () => {});

    act(() => {
      useChatStore.setState({
        activeId: TEST_IDS.SESSION_ID,
        activeTopicId: TEST_IDS.TOPIC_ID,
        chatLoadingIds: ['assistant-busy'],
        internal_deleteMessage,
        messagesMap: {
          [messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)]: [
            {
              content: LOADING_FLAT,
              createdAt: Date.now() - 10 * 60 * 1000,
              id: 'assistant-busy',
              role: 'assistant',
            },
          ],
        },
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(internal_deleteMessage).not.toHaveBeenCalled();
  });

  it('keeps a leftover LOADING_FLAT deferred placeholder instead of blanking it into a white circle', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValueOnce([] as any);
    const internal_deleteMessage = vi.fn(async () => {});
    const refreshMessages = vi.fn(async () => {});
    const refreshTopic = vi.fn(async () => {});
    const conversationKey = deferredBrowserGenerationLaneKey(
      TEST_IDS.SESSION_ID,
      TEST_IDS.TOPIC_ID,
      null,
    );
    const mapKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);

    act(() => {
      useChatStore.setState({
        activeId: TEST_IDS.SESSION_ID,
        activeTopicId: TEST_IDS.TOPIC_ID,
        deferredBrowserGenerationLanes: {
          [conversationKey]: {
            assistantMessageId: 'assistant-deferred',
            reason: 'unsupported_tool',
            toolName: 'lobe-image-designer',
          },
        },
        internal_deleteMessage,
        messagesMap: {
          [mapKey]: [
            {
              content: LOADING_FLAT,
              createdAt: Date.now(),
              id: 'assistant-deferred',
              role: 'assistant',
            },
          ],
        },
        refreshMessages,
        refreshTopic,
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(internal_deleteMessage).not.toHaveBeenCalled();
    expect(useChatStore.getState().deferredBrowserGenerationLanes[conversationKey]).toEqual(
      expect.objectContaining({ assistantMessageId: 'assistant-deferred' }),
    );
    expect(useChatStore.getState().chatLoadingIds).not.toContain('assistant-deferred');
  });

  it('clears the deferred marker after persist already wrote non-LOADING_FLAT content', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValueOnce([] as any);
    const conversationKey = deferredBrowserGenerationLaneKey(
      TEST_IDS.SESSION_ID,
      TEST_IDS.TOPIC_ID,
      null,
    );
    const mapKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);

    act(() => {
      useChatStore.setState({
        activeId: TEST_IDS.SESSION_ID,
        activeTopicId: TEST_IDS.TOPIC_ID,
        deferredBrowserGenerationLanes: {
          [conversationKey]: {
            assistantMessageId: 'assistant-deferred',
            reason: 'unsupported_tool',
            toolName: 'lobe-code-interpreter',
          },
        },
        messagesMap: {
          [mapKey]: [
            {
              content: 'persisted reply',
              createdAt: Date.now(),
              id: 'assistant-deferred',
              role: 'assistant',
            },
          ],
        },
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(useChatStore.getState().deferredBrowserGenerationLanes[conversationKey]).toBeUndefined();
  });

  it('resumes triggerToolCalls on switch-back when the deferred row has tools and no results', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValueOnce([] as any);
    const triggerToolCalls = vi.fn(async () => {});
    const conversationKey = deferredBrowserGenerationLaneKey(
      TEST_IDS.SESSION_ID,
      TEST_IDS.TOPIC_ID,
      null,
    );
    const mapKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);

    act(() => {
      useChatStore.setState({
        activeId: TEST_IDS.SESSION_ID,
        activeTopicId: TEST_IDS.TOPIC_ID,
        deferredBrowserGenerationLanes: {
          [conversationKey]: {
            assistantMessageId: 'assistant-deferred',
            reason: 'unsupported_tool',
            toolName: 'lobe-code-interpreter',
          },
        },
        messagesMap: {
          [mapKey]: [
            {
              content: '',
              createdAt: Date.now(),
              id: 'assistant-deferred',
              role: 'assistant',
              tools: [{ id: 'call-1', identifier: 'lobe-code-interpreter', type: 'builtin' }],
            },
          ],
        },
        triggerToolCalls,
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(triggerToolCalls).toHaveBeenCalledWith(
      'assistant-deferred',
      expect.objectContaining({ threadId: undefined }),
    );
  });

  it('emits deferred_lane_resumed with resume_tools on switch-back', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValueOnce([] as any);
    const logSpy = vi.spyOn(generationDebugClient, 'logDeferredGenerationLane').mockResolvedValue();
    const triggerToolCalls = vi.fn(async () => {});
    const conversationKey = deferredBrowserGenerationLaneKey(
      TEST_IDS.SESSION_ID,
      TEST_IDS.TOPIC_ID,
      null,
    );
    const mapKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);

    act(() => {
      useChatStore.setState({
        activeId: TEST_IDS.SESSION_ID,
        activeTopicId: TEST_IDS.TOPIC_ID,
        deferredBrowserGenerationLanes: {
          [conversationKey]: {
            assistantMessageId: 'assistant-deferred',
            reason: 'unsupported_tool',
            spanId: 'gd_0123456789abcdef',
            toolName: 'lobe-code-interpreter',
          },
        },
        messagesMap: {
          [mapKey]: [
            {
              content: '',
              createdAt: Date.now(),
              id: 'assistant-deferred',
              role: 'assistant',
              tools: [{ id: 'call-1', identifier: 'lobe-code-interpreter', type: 'builtin' }],
            },
          ],
        },
        triggerToolCalls,
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations({ reason: 'topic_change' });
    });

    expect(logSpy).toHaveBeenCalledWith(
      'deferred_lane_resumed',
      expect.objectContaining({
        outcome: 'resume_tools',
        spanId: 'gd_0123456789abcdef',
        toolName: 'lobe-code-interpreter',
      }),
    );
  });

  it('restores a redacted Topic History result when deferred work resumes the model', async () => {
    const key = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);
    const lane = deferredBrowserGenerationLaneKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID, null);
    const payload = {
      apiName: 'readTopic',
      arguments: '{"topicId":"source"}',
      id: 'history-call',
      identifier: 'lobe-topic-history',
      type: 'builtin' as const,
    };
    const assistant = createMockMessage({ id: 'parent', role: 'assistant', tools: [payload] });
    const tool = createMockMessage({
      content: '',
      id: 'history',
      parentId: assistant.id,
      plugin: payload,
      role: 'tool',
      tool_call_id: payload.id,
    });
    const result = { messages: [{ content: 'deferred history' }] };
    const process = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(agentSelectors, 'getAgentConfigById').mockReturnValue(
      () => ({ plugins: [payload.identifier] }) as any,
    );
    const read = vi.spyOn(topicService, 'runHistoryTool').mockResolvedValue(result);
    useChatStore.setState({
      internal_coreProcessMessage: process,
      internal_updateMessageContent: vi.fn(),
      messagesMap: { [key]: [assistant, tool] },
    });
    await useChatStore.getState().invokeBuiltinTool(tool.id, payload);
    useChatStore.setState({
      deferredBrowserGenerationLanes: {
        [lane]: { assistantMessageId: assistant.id, reason: 'unsupported_tool', threadId: null },
      },
      messagesMap: { [key]: [assistant, { ...tool, pluginState: { success: true } }] },
    });
    await useChatStore.getState().syncActiveConversationGenerations({ reason: 'topic_change' });
    expect(process).toHaveBeenCalledOnce();
    expect(process.mock.calls[0][0]).toContainEqual(
      expect.objectContaining({ content: JSON.stringify(result), id: 'history' }),
    );
    expect(useChatStore.getState().messagesMap[key][1].content).toBe('');
    expect(read).toHaveBeenCalledOnce();
  });

  it('emits deferred_lane_resumed with resume_model when tools already have results', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValueOnce([] as any);
    const logSpy = vi.spyOn(generationDebugClient, 'logDeferredGenerationLane').mockResolvedValue();
    const triggerAIMessage = vi.fn(async () => {});
    const conversationKey = deferredBrowserGenerationLaneKey(
      TEST_IDS.SESSION_ID,
      TEST_IDS.TOPIC_ID,
      null,
    );
    const mapKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);

    act(() => {
      useChatStore.setState({
        activeId: TEST_IDS.SESSION_ID,
        activeTopicId: TEST_IDS.TOPIC_ID,
        deferredBrowserGenerationLanes: {
          [conversationKey]: {
            assistantMessageId: 'assistant-deferred',
            reason: 'unsupported_tool',
            spanId: 'gd_0123456789abcdef',
            toolName: 'lobe-image-designer',
          },
        },
        messagesMap: {
          [mapKey]: [
            {
              content: 'searching',
              createdAt: Date.now(),
              id: 'assistant-deferred',
              role: 'assistant',
              tools: [{ id: 'call-1', identifier: 'tavily', type: 'mcp' }],
            },
            {
              content: '{"ok":true}',
              createdAt: Date.now(),
              id: 'tool-deferred',
              parentId: 'assistant-deferred',
              role: 'tool',
            },
          ],
        },
        triggerAIMessage,
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations({ reason: 'topic_change' });
    });

    expect(triggerAIMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationContext: expect.objectContaining({
          sessionId: TEST_IDS.SESSION_ID,
          topicId: TEST_IDS.TOPIC_ID,
        }),
        parentId: 'tool-deferred',
      }),
    );
    expect(logSpy).toHaveBeenCalledWith(
      'deferred_lane_resumed',
      expect.objectContaining({
        outcome: 'resume_model',
        spanId: 'gd_0123456789abcdef',
      }),
    );
  });

  it('emits still_producing producer flags when the deferred lane is still in tools calling', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValueOnce([] as any);
    const logSpy = vi.spyOn(generationDebugClient, 'logDeferredGenerationLane').mockResolvedValue();
    const triggerAIMessage = vi.fn(async () => {});
    const conversationKey = deferredBrowserGenerationLaneKey(
      TEST_IDS.SESSION_ID,
      TEST_IDS.TOPIC_ID,
      null,
    );
    const mapKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);

    act(() => {
      useChatStore.setState({
        activeId: TEST_IDS.SESSION_ID,
        activeTopicId: TEST_IDS.TOPIC_ID,
        messageInToolsCallingIds: ['assistant-deferred'],
        deferredBrowserGenerationLanes: {
          [conversationKey]: {
            assistantMessageId: 'assistant-deferred',
            reason: 'unsupported_tool',
            spanId: 'gd_0123456789abcdef',
            toolName: 'lobe-image-designer',
          },
        },
        messagesMap: {
          [mapKey]: [
            {
              content: 'searching',
              createdAt: Date.now(),
              id: 'assistant-deferred',
              role: 'assistant',
              tools: [{ id: 'call-1', identifier: 'tavily', type: 'mcp' }],
            },
            {
              content: '{"ok":true}',
              createdAt: Date.now(),
              id: 'tool-deferred',
              parentId: 'assistant-deferred',
              role: 'tool',
            },
          ],
        },
        triggerAIMessage,
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations({ reason: 'topic_change' });
    });

    expect(triggerAIMessage).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(
      'deferred_lane_resumed',
      expect.objectContaining({
        chatLoading: false,
        outcome: 'still_producing',
        pendingModelContinue: true,
        pendingTools: false,
        streamActive: false,
        toolsCalling: true,
      }),
    );
  });

  it('emits deferred_lane_left for a live producer without clearing the marker', () => {
    const logSpy = vi.spyOn(generationDebugClient, 'logDeferredGenerationLane').mockResolvedValue();
    const conversationKey = deferredBrowserGenerationLaneKey(
      TEST_IDS.SESSION_ID,
      TEST_IDS.TOPIC_ID,
      null,
    );

    act(() => {
      useChatStore.setState({
        activeId: TEST_IDS.SESSION_ID,
        activeTopicId: TEST_IDS.TOPIC_ID,
        chatLoadingIds: ['assistant-deferred'],
        deferredBrowserGenerationLanes: {
          [conversationKey]: {
            assistantMessageId: 'assistant-deferred',
            reason: 'unsupported_tool',
            spanId: 'gd_0123456789abcdef',
            toolName: 'lobe-code-interpreter',
          },
        },
      });
    });

    act(() => {
      useChatStore.getState().internal_notifyDeferredLanesLeft({
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        type: 'navigation',
      });
    });

    expect(logSpy).toHaveBeenCalledWith(
      'deferred_lane_left',
      expect.objectContaining({
        producerAlive: true,
        spanId: 'gd_0123456789abcdef',
        type: 'navigation',
      }),
    );
    expect(useChatStore.getState().deferredBrowserGenerationLanes[conversationKey]).toBeDefined();
  });

  it('emits deferred_lane_aborted when a topic delete clears deferred lanes', () => {
    const logSpy = vi.spyOn(generationDebugClient, 'logDeferredGenerationLane').mockResolvedValue();
    const conversationKey = deferredBrowserGenerationLaneKey(
      TEST_IDS.SESSION_ID,
      TEST_IDS.TOPIC_ID,
      null,
    );

    act(() => {
      useChatStore.setState({
        activeId: TEST_IDS.SESSION_ID,
        activeTopicId: TEST_IDS.TOPIC_ID,
        deferredBrowserGenerationLanes: {
          [conversationKey]: {
            assistantMessageId: 'assistant-deferred',
            reason: 'unsupported_tool',
            spanId: 'gd_0123456789abcdef',
            toolName: 'lobe-code-interpreter',
          },
        },
      });
    });

    act(() => {
      useChatStore
        .getState()
        .internal_abortDeferredBrowserLanesForTopic(
          TEST_IDS.SESSION_ID,
          TEST_IDS.TOPIC_ID,
          'topic_delete',
        );
    });

    expect(logSpy).toHaveBeenCalledWith(
      'deferred_lane_aborted',
      expect.objectContaining({
        spanId: 'gd_0123456789abcdef',
        type: 'topic_delete',
      }),
    );
    expect(useChatStore.getState().deferredBrowserGenerationLanes[conversationKey]).toBeUndefined();
  });

  it('does not finalize a deferred placeholder while its browser producer is still loading', async () => {
    vi.spyOn(conversationGenerationService, 'listActive').mockResolvedValueOnce([] as any);
    const refreshMessages = vi.fn(async () => {});
    const conversationKey = deferredBrowserGenerationLaneKey(
      TEST_IDS.SESSION_ID,
      TEST_IDS.TOPIC_ID,
      null,
    );
    const mapKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);

    act(() => {
      useChatStore.setState({
        activeId: TEST_IDS.SESSION_ID,
        activeTopicId: TEST_IDS.TOPIC_ID,
        chatLoadingIds: ['assistant-deferred'],
        deferredBrowserGenerationLanes: {
          [conversationKey]: {
            assistantMessageId: 'assistant-deferred',
            reason: 'unsupported_tool',
            toolName: 'lobe-code-interpreter',
          },
        },
        messagesMap: {
          [mapKey]: [
            {
              content: LOADING_FLAT,
              createdAt: Date.now(),
              id: 'assistant-deferred',
              role: 'assistant',
            },
          ],
        },
        refreshMessages,
      });
    });

    await act(async () => {
      await useChatStore.getState().syncActiveConversationGenerations();
    });

    expect(useChatStore.getState().deferredBrowserGenerationLanes[conversationKey]).toEqual(
      expect.objectContaining({ assistantMessageId: 'assistant-deferred' }),
    );
  });

  it('reconciles a finished operation into its own conversation after switching topics', async () => {
    vi.spyOn(conversationGenerationService, 'getOperation').mockResolvedValueOnce({
      id: 'cgo_one',
      sessionId: TEST_IDS.SESSION_ID,
      status: 'succeeded',
      topicId: TEST_IDS.TOPIC_ID,
    } as any);
    const refreshMessages = vi.fn(async () => {});
    const { result } = renderHook(() => useChatStore());

    await act(async () => {
      useChatStore.setState({
        activeTopicId: 'other-topic',
        refreshMessages,
      });
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_one',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      await result.current.reconcileConversationGeneration('cgo_one');
    });

    expect(refreshMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
      }),
    );
  });

  it('persists the SSE cursor for applied, buffered, or foreign frames', () => {
    expect(
      shouldPersistConversationGenerationCursor({
        applied: true,
        buffered: false,
        owned: true,
      }),
    ).toBe(true);
    expect(
      shouldPersistConversationGenerationCursor({
        applied: false,
        buffered: true,
        owned: true,
      }),
    ).toBe(true);
    expect(
      shouldPersistConversationGenerationCursor({
        applied: false,
        buffered: false,
        owned: false,
      }),
    ).toBe(true);
    expect(
      shouldPersistConversationGenerationCursor({
        applied: false,
        buffered: false,
        owned: true,
      }),
    ).toBe(false);
    expect(
      shouldPersistConversationGenerationCursor({
        applied: false,
        buffered: false,
        owned: true,
        recoverable: false,
      }),
    ).toBe(true);
    expect(shouldPersistConversationGenerationCursor(undefined)).toBe(true);
  });

  it('applies done on the latest same-lane attach and drops the superseded op', async () => {
    const logSpy = vi
      .spyOn(generationDebugClient, 'logGenerationDebugClientSafe')
      .mockImplementation(() => undefined);
    const { result } = renderHook(() => useChatStore());
    const topicKey = messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID);
    let latest;
    let superseded;

    act(() => {
      result.current.attachConversationGeneration({
        assistantMessageId: 'assistant-old',
        clearGeneration: 0,
        generation: 0,
        kind: 'regenerate',
        lane: 'lane-main',
        operationId: 'cgo_old',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      result.current.attachConversationGeneration({
        assistantMessageId: 'assistant-new',
        clearGeneration: 0,
        generation: 0,
        kind: 'regenerate',
        lane: 'lane-main',
        operationId: 'cgo_new',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      latest = result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 2,
        operationId: 'cgo_new',
        payload: { status: 'succeeded' },
        revision: 1,
        type: 'done',
        userId: 'user-1',
      });
      superseded = result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 3,
        operationId: 'cgo_old',
        payload: { status: 'cancelled' },
        revision: 2,
        type: 'done',
        userId: 'user-1',
      });
    });

    expect(latest).toEqual({ applied: true, buffered: false, owned: true });
    expect(superseded).toEqual({ applied: false, buffered: false, owned: false });
    expect(useChatStore.getState().serverGenerationOperations[topicKey]).toBeUndefined();
    await vi.waitFor(() => {
      expect(logSpy).toHaveBeenCalledWith(
        'event_applied_terminal',
        expect.objectContaining({ type: 'done' }),
      );
      expect(logSpy).toHaveBeenCalledWith(
        'event_dropped',
        expect.objectContaining({
          hadAttached: true,
          reason: 'not_attached',
          type: 'done',
        }),
      );
    });
  });

  it('rebases a stale navigation generation and applies owned done', async () => {
    const logSpy = vi
      .spyOn(generationDebugClient, 'logGenerationDebugClientSafe')
      .mockImplementation(() => undefined);
    const { result } = renderHook(() => useChatStore());

    act(() => {
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_rebased',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
    });

    const generation = useChatStore.getState().conversationNavigationGeneration;
    let applied;
    act(() => {
      useChatStore.setState({ conversationNavigationGeneration: generation + 1 });
      applied = result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 8,
        operationId: 'cgo_rebased',
        payload: { status: 'succeeded' },
        revision: 3,
        type: 'done',
        userId: 'user-1',
      });
    });

    expect(applied).toEqual({ applied: true, buffered: false, owned: true });
    expect(useChatStore.getState().chatLoadingIds).toEqual([]);
    await vi.waitFor(() => {
      expect(logSpy).toHaveBeenCalledWith(
        'event_applied_terminal',
        expect.objectContaining({ type: 'done' }),
      );
    });
  });

  it('refuses owned done after a clear-fence bump', async () => {
    const logSpy = vi
      .spyOn(generationDebugClient, 'logGenerationDebugClientSafe')
      .mockImplementation(() => undefined);
    const { result } = renderHook(() => useChatStore());
    let refused;

    act(() => {
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_fenced',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
      useChatStore.setState({ conversationClearGeneration: 1 });
      refused = result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 9,
        operationId: 'cgo_fenced',
        payload: { status: 'succeeded' },
        revision: 4,
        type: 'done',
        userId: 'user-1',
      });
    });

    expect(refused).toEqual({
      applied: false,
      buffered: false,
      owned: true,
      recoverable: false,
    });
    expect(
      useChatStore.getState().serverGenerationOperations[
        messageMapKey(TEST_IDS.SESSION_ID, TEST_IDS.TOPIC_ID)
      ]?.cgo_fenced,
    ).toBeDefined();
    await vi.waitFor(() => {
      expect(logSpy).toHaveBeenCalledWith(
        'event_dropped',
        expect.objectContaining({
          reason: 'stale_fence',
          type: 'done',
        }),
      );
    });
    expect(logSpy).not.toHaveBeenCalledWith('event_applied_terminal', expect.anything());
  });

  describe('event_dropped debug throttle', () => {
    let logSpy: ReturnType<typeof vi.spyOn>;

    const droppedCalls = () =>
      logSpy.mock.calls.filter(([event]) => event === 'event_dropped') as Array<
        [string, Record<string, unknown>]
      >;
    const summaryCalls = () =>
      logSpy.mock.calls.filter(([event]) => event === 'event_drop_summary') as Array<
        [string, Record<string, unknown>]
      >;

    const applyDropEvent = (
      result: { current: ReturnType<typeof useChatStore.getState> },
      overrides: {
        operationId?: string;
        revision?: number;
        type: 'done' | 'error' | 'snapshot' | 'status';
      },
    ) => {
      result.current.applyConversationGenerationEvent({
        createdAt: new Date().toISOString(),
        id: 1,
        operationId: overrides.operationId ?? 'cgo_foreign',
        payload: {},
        revision: overrides.revision ?? 1,
        type: overrides.type,
        userId: 'user-1',
      });
    };

    const attachMain = (result: { current: ReturnType<typeof useChatStore.getState> }) => {
      result.current.attachConversationGeneration({
        assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
        clearGeneration: 0,
        generation: 0,
        kind: 'chat',
        lane: 'lane-main',
        operationId: 'cgo_one',
        sessionId: TEST_IDS.SESSION_ID,
        topicId: TEST_IDS.TOPIC_ID,
        userScope: 'current',
      });
    };

    beforeEach(() => {
      logSpy = vi
        .spyOn(generationDebugClient, 'logGenerationDebugClientSafe')
        .mockImplementation(() => undefined);
    });

    it('does not emit event_dropped for a never-attached status', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        applyDropEvent(result, { type: 'status' });
      });

      expect(droppedCalls()).toHaveLength(0);
    });

    it('emits hadAttached done after attach then detach', async () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        attachMain(result);
        result.current.detachConversationGeneration('cgo_one');
        applyDropEvent(result, { operationId: 'cgo_one', type: 'done' });
      });

      await vi.waitFor(() => {
        expect(droppedCalls()).toEqual([
          [
            'event_dropped',
            expect.objectContaining({
              hadAttached: true,
              reason: 'not_attached',
              type: 'done',
            }),
          ],
        ]);
      });
    });

    it('does not emit a second status after 101 never-attached drops', async () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        attachMain(result);
        result.current.detachConversationGeneration('cgo_one');
        applyDropEvent(result, { operationId: 'cgo_one', type: 'status' });
      });

      await vi.waitFor(() => {
        expect(droppedCalls()).toHaveLength(1);
      });

      act(() => {
        for (let index = 0; index < 101; index += 1) {
          applyDropEvent(result, { operationId: `cgo_replay_${index}`, type: 'status' });
        }
        applyDropEvent(result, { operationId: 'cgo_one', type: 'status' });
      });

      expect(droppedCalls()).toHaveLength(1);
    });

    it('emits a delayed never-attached done when attach wins the race', async () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        applyDropEvent(result, { operationId: 'cgo_one', type: 'done' });
      });

      expect(droppedCalls()).toHaveLength(0);

      act(() => {
        attachMain(result);
      });

      await vi.waitFor(() => {
        expect(droppedCalls()).toEqual([
          [
            'event_dropped',
            expect.objectContaining({
              hadAttached: true,
              reason: 'not_attached',
              type: 'done',
            }),
          ],
        ]);
      });
    });
  });
});
