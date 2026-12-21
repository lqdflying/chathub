import { act, fireEvent, render } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LIGHT_SCROLL_RELEASE_MS } from '@/features/Conversation/components/VirtualizedList/scrollViewport';

import { MessageActions } from './MessageActions';

vi.stubGlobal('React', React);

const lightScroll = vi.hoisted(() => ({ enabled: true }));

vi.mock(
  '@/features/Conversation/components/VirtualizedList/scrollViewport',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    get ENABLE_LIGHT_SCROLL_MARKDOWN() {
      return lightScroll.enabled;
    },
  }),
);

const RAW_MESSAGE = {
  content: 'unchanged wrapping text',
  createdAt: 1,
  id: 'message',
  role: 'assistant' as const,
  updatedAt: 1,
};

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (state: Record<string, never>) => unknown) => selector({}),
}));

vi.mock('@/store/session', () => ({ useSessionStore: () => false }));
vi.mock('@/store/session/selectors', () => ({ sessionSelectors: {} }));

vi.mock('@/store/chat/selectors', () => ({
  chatSelectors: {
    getMessageMeta: () => ({}),
    getRawMessageById: () => () => RAW_MESSAGE,
    isMessageLoading: () => () => false,
  },
}));

vi.mock('antd-style', () => ({
  createStyles: () => () => ({ cx: (...classNames: string[]) => classNames.filter(Boolean).join(' '), styles: { loading: '', message: '' } }),
}));

vi.mock('./Assistant', () => ({
  default: ({ isScrolling }: { isScrolling?: boolean }) => (
    <div data-scrolling={isScrolling ? 'true' : 'false'} data-testid="assistant-child">
      plain message text
      <MessageActions className="actions" eager={false} label="More">
        <button type="button">Copy</button>
      </MessageActions>
    </div>
  ),
}));

vi.mock('./User', () => ({ default: () => null }));
vi.mock('./Supervisor', () => ({ default: () => null }));
vi.mock('../components/History', () => ({ default: () => null }));

import Item from './index';

const resizeCallbacks: ResizeObserverCallback[] = [];

class MockResizeObserver {
  callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    resizeCallbacks.push(callback);
  }

  disconnect() {
    const index = resizeCallbacks.indexOf(this.callback);
    if (index >= 0) resizeCallbacks.splice(index, 1);
  }

  observe() {}
  unobserve() {}
}

const notifyResize = () => {
  act(() => {
    resizeCallbacks.forEach((callback) => callback([], {} as ResizeObserver));
  });
};

describe('ChatItem idle row height cache', () => {
  let measuredHeight = 1200;

  beforeEach(() => {
    lightScroll.enabled = true;
    measuredHeight = 1200;
    resizeCallbacks.length = 0;
    vi.stubGlobal('ResizeObserver', MockResizeObserver);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      return {
        bottom: measuredHeight,
        height: measuredHeight,
        left: 0,
        right: 160,
        toJSON() {
          return {};
        },
        top: 0,
        width: 160,
        x: 0,
        y: 0,
      } as DOMRect;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['pointer', 'keyboard'])('reserves toolbar space until %s interaction', (input) => {
    const { getByRole, queryByRole } = render(<Item id="message" index={0} />);
    const bar = getByRole('menubar');
    expect(bar.style.width).toBe('100px');
    expect(bar.style.height).toBe('28px');
    expect(queryByRole('button')).toBeNull();

    if (input === 'keyboard') {
      expect(bar.tabIndex).toBe(0);
      act(() => bar.focus());
    } else {
      fireEvent.pointerOver(bar.parentElement!);
      fireEvent.pointerOut(bar.parentElement!);
    }

    expect(getByRole('button').textContent).toBe('Copy');
    expect(bar.style.width).toBe('');
  });

  it('keeps actions immediately available inside a portal thread', () => {
    const { getByRole } = render(<Item id="message" inPortalThread index={0} />);
    expect(getByRole('button').textContent).toBe('Copy');
  });

  it('skips row measurements and resize observers when light markdown is disabled', () => {
    lightScroll.enabled = false;
    const { container } = render(<Item id="message" index={0} />);

    expect(container.querySelector('[data-index="0"]')).toBeTruthy();
    expect(HTMLElement.prototype.getBoundingClientRect).not.toHaveBeenCalled();
    expect(resizeCallbacks).toHaveLength(0);
  });

  it('uses the resized idle height when scrolling starts, not the first sample', () => {
    const { container, rerender } = render(<Item id="message" index={0} />);

    measuredHeight = 240;
    notifyResize();

    rerender(<Item id="message" index={0} isScrolling />);

    const row = container.querySelector('[data-index="0"]') as HTMLElement;
    expect(row.style.minHeight).toBe('240px');
  });

  it('records a child-only idle height change without replacing the message', () => {
    const { container, rerender } = render(<Item id="message" index={0} />);

    measuredHeight = 180;
    notifyResize();

    rerender(<Item id="message" index={0} isScrolling />);

    const row = container.querySelector('[data-index="0"]') as HTMLElement;
    expect(row.style.minHeight).toBe('180px');
  });

  it('does not record light-scroll geometry into the idle cache', () => {
    const { container, rerender } = render(<Item id="message" index={0} />);

    measuredHeight = 240;
    notifyResize();

    rerender(<Item id="message" index={0} isScrolling />);
    measuredHeight = 80;
    notifyResize();

    const row = container.querySelector('[data-index="0"]') as HTMLElement;
    expect(row.style.minHeight).toBe('240px');
  });

  it('does not switch to light markdown until an idle height exists', () => {
    const { getByTestId } = render(<Item id="message" index={0} isScrolling />);

    expect(getByTestId('assistant-child').dataset.scrolling).toBe('false');
  });

  it('keeps minHeight after the wheel stops so restore cannot collapse the row', () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<Item id="message" index={0} />);

    measuredHeight = 240;
    notifyResize();

    rerender(<Item id="message" index={0} isScrolling />);

    measuredHeight = 80;
    rerender(<Item id="message" index={0} />);

    const row = container.querySelector('[data-index="0"]') as HTMLElement;
    expect(row.style.minHeight).toBe('240px');

    act(() => {
      vi.advanceTimersByTime(LIGHT_SCROLL_RELEASE_MS);
    });
    expect(row.style.minHeight).toBe('');

    vi.useRealTimers();
  });
});
