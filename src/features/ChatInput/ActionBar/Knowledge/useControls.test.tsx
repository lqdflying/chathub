import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { getNotebookSelection, useNotebookSelections } from '@/store/knowledgeBase/selection';
import type { ChatTopic } from '@/types/topic';

import type { CheckboxItemProps } from '../components/CheckbokWithLoading';
import { useControls } from './useControls';

const state = vi.hoisted(() => ({
  chat: {
    activeId: 'session',
    activeTopicId: 'new-topic',
    pendingTopicClientIds: { draft: { id: 'new-topic', topicMessageIds: [] } } as Record<
      string,
      unknown
    >,
    topicMaps: {} as Record<string, ChatTopic[]>,
  },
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
vi.mock('@/store/agent', () => ({ useAgentStore: () => 'one' }));
vi.mock('@/store/agent/selectors', () => ({ agentSelectors: {} }));
vi.mock('@/store/user', () => ({
  useUserStore: Object.assign(() => 'owner', { getState: () => ({}) }),
}));
vi.mock('@/store/user/selectors', () => ({ authSelectors: { currentUserScope: () => 'owner' } }));
vi.mock('@/components/AntdStaticMethods', () => ({ message: {} }));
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
  state.chat.activeTopicId = 'new-topic';
  state.chat.topicMaps = {};
  state.query.mockResolvedValue({ notebooks: [] });
  vi.clearAllMocks();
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
