import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import {
  draftNotebookScope,
  getNotebookSelection,
  moveNotebookSelection,
  useNotebookSelections,
} from '@/store/knowledgeBase/selection';
import type { LobeAgentConfig } from '@/types/agent';
import type { ChatTopic } from '@/types/topic';

import type { CheckboxItemProps } from '../components/CheckbokWithLoading';
import { useControls } from './useControls';

const state = vi.hoisted(() => ({
  agent: {
    agentMap: {} as Record<string, Partial<LobeAgentConfig>>,
    internal_dispatchAgentMap: vi.fn(),
    internal_updateAgentConfig: vi.fn(),
  },
  chat: {
    activeId: 'session',
    activeSessionType: 'agent',
    activeTopicId: 'new-topic' as string | undefined,
    pendingTopicClientIds: { draft: { id: 'new-topic', topicMessageIds: [] } } as Record<
      string,
      unknown
    >,
    topicMaps: {} as Record<string, ChatTopic[]>,
  },
  error: vi.fn(),
  query: vi.fn().mockResolvedValue({ notebooks: [] }),
  save: vi.fn(),
}));
vi.stubGlobal('React', React);
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/store/chat', () => ({
  useChatStore: Object.assign(
    (select: (chat: typeof state.chat) => unknown) => select(state.chat),
    {
      getState: () => ({ ...state.chat, internal_dispatchTopic: vi.fn() }),
    },
  ),
}));
vi.mock('@/store/agent', () => ({
  useAgentStore: Object.assign(
    (select: (agent: typeof state.agent) => unknown) => select(state.agent),
    { getState: () => state.agent },
  ),
}));
vi.mock('@/store/user', () => ({
  useUserStore: Object.assign(() => 'owner', { getState: () => ({}) }),
}));
vi.mock('@/store/user/selectors', () => ({ authSelectors: { currentUserScope: () => 'owner' } }));
vi.mock('@/components/AntdStaticMethods', () => ({ message: { error: state.error } }));
vi.mock('../components/CheckbokWithLoading', () => ({ default: () => null }));
vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: {
    notebook: { selection: { query: state.query }, setSelection: { mutate: state.save } },
  },
}));

const openMenu = () => renderHook(() => useControls({ enabled: true, setUpdating: vi.fn() }));
const automaticControl = (items: ReturnType<typeof useControls>) => {
  const item = items.find((row) => row?.key === 'automatic');
  const label = item && 'label' in item && item.label;
  if (!React.isValidElement<CheckboxItemProps>(label)) throw new Error('Missing Automatic RAG');
  return label.props;
};

afterEach(() => {
  cleanup();
  useNotebookSelections.setState({}, true);
  state.agent.agentMap = {};
  state.chat.activeId = 'session';
  state.chat.activeSessionType = 'agent';
  state.chat.activeTopicId = 'new-topic';
  state.chat.topicMaps = {};
  state.query.mockResolvedValue({ notebooks: [] });
  vi.clearAllMocks();
});

it.each(['session', 'inbox'])(
  'restores the %s Default Topic switch after a cold start',
  async (session) => {
    state.chat.activeId = session;
    state.chat.activeTopicId = undefined;
    state.agent.agentMap[session] = { id: 'one' };
    state.query.mockResolvedValue({
      notebooks: [{ count: 1, id: 'one', inbox: session === 'inbox', title: 'One' }],
    });
    const menu = openMenu();
    await waitFor(() => expect(getNotebookSelection('owner', session)?.hasPages).toBe(true));
    await act(() => automaticControl(menu.result.current).onUpdate('automatic', false));
    expect(state.agent.internal_updateAgentConfig).toHaveBeenCalledExactlyOnceWith(session, {
      chatConfig: { defaultAutomaticRag: false },
    });
    expect(state.save).not.toHaveBeenCalled();

    menu.unmount();
    useNotebookSelections.setState({}, true);
    state.agent.agentMap = {};
    const reopened = openMenu();
    expect(reopened.result.current).toEqual([]);
    state.agent.agentMap[session] = {
      chatConfig: { autoCreateTopicThreshold: 2, defaultAutomaticRag: false },
      id: 'one',
    };
    reopened.rerender();
    await waitFor(() => expect(automaticControl(reopened.result.current).checked).toBe(false));
    expect(getNotebookSelection('owner', session)?.scope).toEqual({
      automatic: false,
      notebooks: ['one'],
    });
  },
);

it('provides the saved default to the first send before the notebook list arrives', async () => {
  state.chat.activeId = 'slow';
  state.chat.activeTopicId = undefined;
  state.agent.agentMap.slow = {
    chatConfig: { autoCreateTopicThreshold: 2, defaultAutomaticRag: false },
    id: 'one',
  };
  let finishRead!: () => void;
  state.query.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishRead = () => resolve({ notebooks: [{ count: 1, id: 'one', title: 'One' }] });
      }),
  );
  const { result } = openMenu();
  const draft = draftNotebookScope('owner', 'slow');
  await act(async () => finishRead());
  expect(draft).toEqual({ automatic: false, notebooks: ['one'] });
  expect(draftNotebookScope('owner', 'slow')).toBe(draft);
  expect(getNotebookSelection('owner', 'slow')?.hasPages).toBe(true);
  expect(automaticControl(result.current).checked).toBe(false);
});

it('keeps a saved topic independent of the assistant default', async () => {
  state.chat.activeTopicId = 'existing';
  state.agent.agentMap.session = {
    chatConfig: { autoCreateTopicThreshold: 2, defaultAutomaticRag: false },
    id: 'one',
  };
  state.query.mockResolvedValue({
    notebooks: [{ count: 1, id: 'one', title: 'One' }],
    scope: { automatic: true, notebooks: ['one'] },
  });
  const { result } = openMenu();
  await waitFor(() => expect(result.current.length).toBeGreaterThan(0));
  expect(automaticControl(result.current).checked).toBe(true);
  await act(() => automaticControl(result.current).onUpdate('automatic', false));
  expect(state.save).toHaveBeenCalledExactlyOnceWith({
    scope: { automatic: false, notebooks: ['one'] },
    topicId: 'existing',
  });
  expect(state.agent.internal_updateAgentConfig).not.toHaveBeenCalled();
});

it('uses the assistant default on a topic with no saved choice', async () => {
  state.chat.activeTopicId = 'legacy';
  state.agent.agentMap.session = {
    chatConfig: { autoCreateTopicThreshold: 2, defaultAutomaticRag: false },
    id: 'one',
  };
  state.query.mockResolvedValue({ notebooks: [{ count: 1, id: 'one', title: 'One' }] });
  const { result } = openMenu();
  await waitFor(() =>
    expect(getNotebookSelection('owner', 'session', 'legacy')?.hasPages).toBe(true),
  );
  expect(automaticControl(result.current).checked).toBe(false);
  expect(state.save).not.toHaveBeenCalled();
});

it('moves the new choice with the first send while the assistant write is pending', async () => {
  state.chat.activeId = 'moving';
  state.chat.activeTopicId = undefined;
  state.agent.agentMap.moving = { id: 'one' };
  state.query.mockResolvedValue({ notebooks: [{ count: 1, id: 'one', title: 'One' }] });
  const { result } = openMenu();
  await waitFor(() => expect(getNotebookSelection('owner', 'moving')?.hasPages).toBe(true));
  let finish!: () => void;
  state.agent.internal_updateAgentConfig.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  let saving!: Promise<void>;
  act(() => {
    saving = automaticControl(result.current).onUpdate('automatic', false);
  });
  const immediate = draftNotebookScope('owner', 'moving');
  await waitFor(() => expect(state.agent.internal_updateAgentConfig).toHaveBeenCalledOnce());
  const pending = draftNotebookScope('owner', 'moving');
  act(() => moveNotebookSelection('owner', 'moving', 'created', pending));
  await act(async () => {
    finish();
    await saving;
  });
  const expected = { automatic: false, notebooks: ['one'] };
  expect(immediate).toEqual(expected);
  expect(pending).toEqual(expected);
  expect(getNotebookSelection('owner', 'moving', 'created')?.scope).toEqual(expected);
  expect(draftNotebookScope('owner', 'moving')).toBeUndefined();
});

it('restores the previous switch if the assistant write fails', async () => {
  state.chat.activeId = 'failed';
  state.chat.activeTopicId = undefined;
  state.agent.agentMap.failed = { id: 'one' };
  state.query.mockResolvedValue({ notebooks: [{ count: 1, id: 'one', title: 'One' }] });
  const { result, rerender } = openMenu();
  await waitFor(() => expect(result.current.length).toBeGreaterThan(0));
  const apply = (id: string, patch: Partial<LobeAgentConfig>) => {
    state.agent.agentMap[id] = { ...state.agent.agentMap[id], ...patch };
  };
  state.agent.internal_dispatchAgentMap.mockImplementationOnce(apply);
  let fail!: () => void;
  state.agent.internal_updateAgentConfig.mockImplementationOnce((id, patch) => {
    apply(id, patch);
    return new Promise((_, reject) => {
      fail = () => reject(new Error('offline'));
    });
  });
  let saving!: Promise<void>;
  await act(async () => {
    saving = automaticControl(result.current).onUpdate('automatic', false);
  });
  rerender();
  expect(state.agent.agentMap.failed.chatConfig?.defaultAutomaticRag).toBe(false);
  expect(draftNotebookScope('owner', 'failed')?.automatic).toBe(false);
  await act(async () => {
    fail();
    await saving;
  });
  expect(state.agent.agentMap.failed.chatConfig?.defaultAutomaticRag).toBe(true);
  expect(draftNotebookScope('owner', 'failed')?.automatic).toBe(true);
  rerender();
  expect(state.agent.internal_dispatchAgentMap).toHaveBeenCalledWith('failed', {
    chatConfig: { defaultAutomaticRag: true },
  });
  expect(state.error).toHaveBeenCalledWith('workspace.failed');
  expect(automaticControl(result.current).checked).toBe(true);
});

it('waits until the topic has been persisted before loading notebook selection', async () => {
  const { rerender } = openMenu();
  expect(state.query).not.toHaveBeenCalled();
  state.chat.pendingTopicClientIds = {};
  rerender();
  await waitFor(() =>
    expect(state.query).toHaveBeenCalledExactlyOnceWith({ topicId: 'new-topic' }),
  );
});

it('keeps Automatic RAG off after an older send response and reopening the topic', async () => {
  const topicId = 'saved';
  const scope = { automatic: false, notebooks: ['one'] };
  state.chat.activeTopicId = topicId;
  state.query.mockResolvedValue({ notebooks: [{ count: 1, id: 'one', title: 'One' }], scope });
  const menu = openMenu();
  await waitFor(() =>
    expect(getNotebookSelection('owner', 'session', topicId)?.scope).toEqual(scope),
  );

  state.chat.topicMaps.session = [
    {
      createdAt: 1,
      id: topicId,
      metadata: { knowledge: { ...scope, automatic: true } },
      title: 'Saved',
      updatedAt: 1,
    },
  ];
  menu.rerender();
  expect(automaticControl(menu.result.current).checked).toBe(false);
  menu.unmount();
  const reopened = openMenu();
  await waitFor(() => expect(state.query).toHaveBeenCalledTimes(2));
  expect(automaticControl(reopened.result.current).checked).toBe(false);
  expect(getNotebookSelection('owner', 'session', topicId)?.scope).toEqual(scope);
});

it('keeps a save made before the first notebook read finishes', async () => {
  const topicId = 'loading';
  const notebooks = [{ count: 1, id: 'one', title: 'One' }];
  const scope = { automatic: true, notebooks: ['one'] };
  const saved = { ...scope, automatic: false };
  state.chat.activeTopicId = topicId;
  state.chat.topicMaps.session = [
    { createdAt: 1, id: topicId, metadata: { knowledge: scope }, title: 'Loading', updatedAt: 1 },
  ];
  let finishRead!: () => void;
  state.query.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishRead = () => resolve({ notebooks, scope });
      }),
  );
  state.query.mockResolvedValue({ notebooks, scope: saved });
  const { result } = openMenu();
  await act(() => automaticControl(result.current).onUpdate('automatic', false));
  expect(state.save).toHaveBeenCalledExactlyOnceWith({ scope: saved, topicId });
  await act(async () => finishRead());
  await waitFor(() =>
    expect(getNotebookSelection('owner', 'session', topicId)?.hasPages).toBe(true),
  );
  expect(automaticControl(result.current).checked).toBe(false);
});
