import type { QueuedMessage } from '@lobechat/types';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import MessageQueue from './MessageQueue';

vi.stubGlobal('React', React);

const state = vi.hoisted(() => ({
  activeId: 'inbox',
  activeTopicId: 'topic',
  changeQueuedMessage: vi.fn(async () => true),
  drafts: [] as QueuedMessage[],
  serverGenerationOperations: {} as Record<string, unknown>,
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/store/accountMutation', () => ({ sensitiveAccountScope: () => 'local' }));
vi.mock('@/store/user', () => ({ useUserStore: () => 'local' }));
vi.mock('@/store/serverConfig', () => ({ useServerConfigStore: () => true }));
vi.mock('@/store/chat', () => ({ useChatStore: (select: Function) => select(state) }));
vi.mock('@/store/chat/selectors', () => ({ chatSelectors: { isCurrentChatTurnBusy: () => true } }));
vi.mock('@/services/conversationGeneration', () => ({ conversationGenerationService: {} }));
vi.mock('@/libs/swr', () => ({ useClientDataSWR: () => ({ data: state.drafts }) }));

beforeEach(() => {
  state.serverGenerationOperations = {
    [messageMapKey('inbox', 'topic')]: {
      first: { kind: 'chat', lane: 'lane', operationId: 'first' },
    },
  };
  state.drafts = [
    { content: 'follow up', editing: false, fileIds: [], id: 'a', revision: 0 },
    { content: 'urgent', editing: false, fileIds: ['file'], id: 'b', revision: 1 },
  ];
  state.changeQueuedMessage.mockClear();
});
afterEach(cleanup);

it('targets only the selected draft and includes the observed reply when interrupting', async () => {
  render(<MessageQueue />);
  expect(screen.getByText('input.queue.title')).toBeTruthy();
  expect(screen.getByText('input.queue.attachments')).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getAllByText('input.queue.sendNow')[1]);
  });
  expect(state.changeQueuedMessage).toHaveBeenCalledWith({
    change: { operationId: 'first', type: 'sendNow' },
    id: 'b',
    revision: 1,
    sessionId: 'inbox',
    threadId: undefined,
    topicId: 'topic',
  });
  await act(async () => {
    fireEvent.click(screen.getAllByLabelText('delete')[0]);
  });
  expect(state.changeQueuedMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      change: { type: 'delete' },
      id: 'a',
      revision: 0,
    }),
  );
});

it('holds the queue for editing and saves the complete new text at the displayed revision', async () => {
  const { unmount } = render(<MessageQueue />);
  await act(async () => {
    fireEvent.click(screen.getAllByLabelText('edit')[0]);
  });
  expect(state.changeQueuedMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      change: { type: 'edit' },
      id: 'a',
      revision: 0,
    }),
  );
  unmount();
  state.drafts[0] = { ...state.drafts[0], editing: true, revision: 1 };
  render(<MessageQueue />);
  expect(screen.getByText('input.queue.paused')).toBeTruthy();
  const input = screen.getByDisplayValue('follow up');
  fireEvent.change(input, { target: { value: '   ' } });
  expect(screen.getByText('save').closest('button')?.disabled).toBe(true);
  fireEvent.change(input, { target: { value: 'edited\nquestion' } });
  await act(async () => {
    fireEvent.click(screen.getByText('save'));
  });
  expect(state.changeQueuedMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      change: { content: 'edited\nquestion', type: 'save' },
      id: 'a',
      revision: 1,
    }),
  );
});
