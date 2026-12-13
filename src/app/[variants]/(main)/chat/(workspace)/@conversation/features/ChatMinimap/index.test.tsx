import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { VirtuosoHandle } from 'react-virtuoso';
import { describe, expect, it, vi } from 'vitest';

import { VirtuosoContext } from '@/features/Conversation/components/VirtualizedList/VirtuosoContext';
import { ChatStoreState } from '@/store/chat';
import { chatSelectors } from '@/store/chat/selectors';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import ChatMinimap from './index';

vi.stubGlobal('React', React);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { index: number }) => key + (options?.index ?? ''),
  }),
}));

vi.mock('@lobehub/ui', () => ({
  Icon: () => null,
}));

const state = {
  activeId: 'session-1',
  messagesMap: {
    [messageMapKey('session-1')]: [
      { content: 'First\n  question', id: '1', role: 'user' },
      { content: 'Tool call', id: '2', role: 'tool' },
      { content: 'Side question', id: '3', role: 'user', threadId: 'side' },
      { content: 'Answer', id: '4', role: 'assistant' },
      { content: 'Plan', id: '5', role: 'supervisor' },
      { content: 'Long '.repeat(60), id: '6', role: 'user' },
      { content: '', fileList: [{ name: 'notes.md' }], id: '7', role: 'user' },
    ],
  },
} as unknown as ChatStoreState;

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: ChatStoreState) => unknown) => selector(state),
}));

const displayIds = chatSelectors.mainDisplayChatIDs(state);

const renderNavigation = (activeIndex: number, atBottom = false) => {
  const scrollToIndex = vi.fn();
  const ref = { current: { scrollToIndex } as unknown as VirtuosoHandle };
  render(
    <VirtuosoContext value={ref}>
      <ChatMinimap activeIndex={activeIndex} atBottom={atBottom} displayIds={displayIds} />
    </VirtuosoContext>,
  );
  return scrollToIndex;
};

describe('ChatMinimap', () => {
  it('lists only displayed questions and jumps directly to their full list indices', () => {
    const scrollToIndex = renderNavigation(0);
    const questions = screen.getAllByRole('button', { name: /jumpToMessage/ });
    expect(questions.map((button) => button.title)).toEqual([
      'First question',
      'Long '.repeat(20).trimEnd() + '…',
      'notes.md',
    ]);

    fireEvent.click(questions[1]);
    expect(scrollToIndex).toHaveBeenCalledWith({ align: 'start', behavior: 'auto', index: 3 });
  });

  it('keeps the preceding question active through its answer and skips to the next question', () => {
    const scrollToIndex = renderNavigation(2);
    expect(screen.getByText('First question').closest('button')?.getAttribute('aria-current')).toBe(
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'minimap.nextMessage' }));
    expect(scrollToIndex).toHaveBeenCalledWith({ align: 'start', behavior: 'auto', index: 3 });
  });

  it('steps through short questions that share the bottom scroll position', () => {
    const scrollToIndex = renderNavigation(1, true);
    expect(screen.getByText('notes.md').closest('button')?.getAttribute('aria-current')).toBe(
      'true',
    );
    const previous = screen.getByRole('button', { name: 'minimap.previousMessage' });
    fireEvent.click(previous);
    fireEvent.click(previous);
    expect(scrollToIndex.mock.calls.map(([target]) => target.index)).toEqual([3, 0]);
  });
});
