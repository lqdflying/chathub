/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConfigProvider, Popconfirm } from 'antd';
import { NuqsAdapter } from 'nuqs/adapters/react';
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import ActionDropdown from '@/features/ChatInput/ActionBar/components/ActionDropdown';
import ActionPopover from '@/features/ChatInput/ActionBar/components/ActionPopover';
import { MessageActions } from '@/features/Conversation/Messages/MessageActions';

import InputArea from '../(workspace)/@conversation/features/ChatInput/V1Mobile/InputArea';
import Mobile from './Mobile';

vi.stubGlobal('React', React);
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => true }));
vi.mock('@/components/Loading/UpdateLoading', () => ({ default: () => null }));
vi.mock('@/store/chat', () => ({ useChatStore: () => false }));
vi.mock('@/store/session', () => ({ useSessionStore: () => false }));
vi.mock('@/store/session/selectors', () => ({ sessionSelectors: {} }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

beforeEach(() => {
  window.history.replaceState(null, '', '/chat');
  window.history.pushState(null, '', '/chat?showMobileWorkspace=true');
});
afterEach(cleanup);

it.each(['knowledge', 'search', 'confirmation', 'message'])(
  'closes the %s popup on mobile Back and keeps it closed on Forward',
  async (action) => {
    const button = <button type="button">Open</button>;
    const menu = (
      <ActionDropdown menu={{ items: [{ key: 'one', label: 'Popup item' }] }} trigger={['click']}>
        {button}
      </ActionDropdown>
    );
    const addons =
      action === 'knowledge' ? (
        menu
      ) : action === 'search' ? (
        <ActionPopover content="Popup item" trigger="click">
          {button}
        </ActionPopover>
      ) : action === 'confirmation' ? (
        <Popconfirm title="Popup item">{button}</Popconfirm>
      ) : null;
    const { container } = render(
      <NuqsAdapter>
        <ConfigProvider theme={{ token: { motion: false } }}>
          <Mobile session={<span>Assistant list</span>}>
            <InputArea topAddons={addons} value="unsent draft" />
            {action === 'message' && (
              <MessageActions className="actions" eager label="More">
                {menu}
              </MessageActions>
            )}
          </Mobile>
        </ConfigProvider>
      </NuqsAdapter>,
    );
    const draft = screen.getByDisplayValue('unsent draft');
    fireEvent.click(screen.getByText('Open'));
    const popup = await screen.findByText('Popup item');
    expect(container.contains(popup)).toBe(false);
    await act(async () => window.history.back());
    await waitFor(() => expect(window.location.search).toBe(''));
    await waitFor(() => expect(screen.queryByText('Popup item')).toBeNull());
    expect(document.body.contains(draft)).toBe(true);
    await act(async () => window.history.forward());
    await waitFor(() => expect(window.location.search).toContain('showMobileWorkspace'));
    await screen.findByText('Open');
    expect(screen.queryByText('Popup item')).toBeNull();
    expect(screen.getByDisplayValue('unsent draft')).toBe(draft);
  },
);
