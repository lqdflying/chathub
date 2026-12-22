import { fireEvent, render, screen } from '@testing-library/react';
import React, { type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';

import DesktopChatInput from './index';

vi.stubGlobal('React', React);
const state = vi.hoisted(() => ({ key: 'first:topic-a' }));
vi.mock('@lobehub/editor/react', () => ({
  ChatInput: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => (
    <>
      {children}
      {footer}
    </>
  ),
  ChatInputActionBar: ({ left, right }: { left: ReactNode; right: ReactNode }) => (
    <>
      {left}
      {right}
    </>
  ),
}));
vi.mock('../ActionBar', async () => {
  const { default: ActionDropdown } = await import('../ActionBar/components/ActionDropdown');
  return {
    default: () => (
      <ActionDropdown menu={{ items: [{ key: 'kb', label: 'Notebook' }] }} trigger={['click']}>
        <button type="button">Knowledge Base</button>
      </ActionDropdown>
    ),
  };
});
vi.mock('../InputEditor', () => ({ default: () => <textarea defaultValue="draft" /> }));
vi.mock('../SendArea', () => ({ default: () => null }));
vi.mock('../TypoBar', () => ({ default: () => null }));
vi.mock('./FilePreview', () => ({ default: () => null }));
vi.mock('@/features/ChatInput/pastedText/PastedTextList', () => ({ default: () => null }));
vi.mock('@/features/ChatInput/pastedText/useClearOnChatChange', () => ({
  useClearPastedTextsOnChatChange: () => {},
}));
vi.mock('@/features/ChatInput/store', () => ({
  useChatInputStore: () => [null, false, false, null, []],
}));
vi.mock('@/store/chat', () => ({ useChatStore: () => state.key }));
vi.mock('@/store/chat/selectors', () => ({ chatSelectors: {} }));
vi.mock('@/store/global', () => ({ useGlobalStore: () => [40, vi.fn()] }));
vi.mock('@/store/global/selectors', () => ({ systemStatusSelectors: {} }));
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it('dismisses an open desktop menu on topic and assistant changes without remounting the editor', async () => {
  const { rerender } = render(<DesktopChatInput />);
  const draft = screen.getByDisplayValue('draft');
  for (const next of ['first:topic-b', 'other:topic-b']) {
    fireEvent.click(screen.getByText('Knowledge Base'));
    await screen.findByText('Notebook');
    state.key = next;
    // Force the test wrapper to render the memoized input with its new store value.
    rerender(<DesktopChatInput showFootnote={next.startsWith('other')} />);
    expect(screen.queryByText('Notebook')).toBeNull();
    expect(screen.getByDisplayValue('draft')).toBe(draft);
  }
});
