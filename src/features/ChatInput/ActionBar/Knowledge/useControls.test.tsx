import { cleanup, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { useControls } from './useControls';

const state = vi.hoisted(() => ({
  chat: {
    activeId: 'session',
    activeTopicId: 'new-topic',
    pendingTopicClientIds: { draft: { id: 'new-topic', topicMessageIds: [] } } as Record<
      string,
      unknown
    >,
    topicMaps: {},
  },
  query: vi.fn().mockResolvedValue({ notebooks: [] }),
}));
vi.stubGlobal('React', React);
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/store/chat', () => ({ useChatStore: (select: Function) => select(state.chat) }));
vi.mock('@/store/agent', () => ({ useAgentStore: () => 'one' }));
vi.mock('@/store/agent/selectors', () => ({ agentSelectors: {} }));
vi.mock('@/store/user', () => ({ useUserStore: () => 'owner' }));
vi.mock('@/store/user/selectors', () => ({ authSelectors: {} }));
vi.mock('@/components/AntdStaticMethods', () => ({ message: {} }));
vi.mock('../components/CheckbokWithLoading', () => ({ default: () => null }));
vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: { notebook: { selection: { query: state.query } } },
}));

afterEach(cleanup);
it('waits until the topic has been persisted before loading notebook selection', async () => {
  const { rerender } = renderHook(() => useControls({ enabled: true, setUpdating: vi.fn() }));
  expect(state.query).not.toHaveBeenCalled();
  state.chat.pendingTopicClientIds = {};
  rerender();
  await waitFor(() =>
    expect(state.query).toHaveBeenCalledExactlyOnceWith({ topicId: 'new-topic' }),
  );
});
