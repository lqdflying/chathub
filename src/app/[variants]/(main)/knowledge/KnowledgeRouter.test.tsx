import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import KnowledgeRouter from './KnowledgeRouter';

const { layoutState, routerMocks } = vi.hoisted(() => ({
  layoutState: {
    isMobile: false,
    pathname: '/knowledge',
    search: '',
  },
  routerMocks: {
    push: { current: null as null | ReturnType<typeof vi.fn> },
    replace: { current: null as null | ReturnType<typeof vi.fn> },
  },
}));

vi.mock('antd', () => ({
  App: ({ children, style }: React.PropsWithChildren<{ style?: React.CSSProperties }>) => (
    <div data-testid="knowledge-root" style={style}>
      {children}
    </div>
  ),
  Drawer: ({ children, open }: React.PropsWithChildren<{ open?: boolean }>) =>
    open ? <div data-testid="knowledge-drawer">{children}</div> : null,
}));

vi.mock('antd-style', () => ({
  useTheme: () => ({ colorBorderSecondary: '#eee', colorBgContainerSecondary: '#fafafa' }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@lobehub/ui', () => ({
  ActionIcon: ({ 'aria-label': ariaLabel, onClick }: any) => (
    <button aria-label={ariaLabel} data-testid="navigation-toggle" onClick={onClick} type="button">
      menu
    </button>
  ),
}));

vi.mock('@lobehub/ui/mobile', () => {
  const ChatHeader = ({ left, right, center }: any) => (
    <div data-testid="chat-header">
      {left}
      {center}
      {right}
    </div>
  );
  ChatHeader.Title = ({ title }: { title?: string }) => <span>{title}</span>;
  return { ChatHeader };
});

vi.mock('react-responsive', () => ({
  useMediaQuery: () => layoutState.isMobile,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => layoutState.pathname,
  useRouter: () => {
    // Shared mocks so a test can assert calls across renders.
    if (!routerMocks.push.current) routerMocks.push.current = vi.fn();
    if (!routerMocks.replace.current) routerMocks.replace.current = vi.fn();
    return {
      back: vi.fn(),
      push: routerMocks.push.current,
      replace: routerMocks.replace.current,
    };
  },
  useSearchParams: () => new URLSearchParams(layoutState.search),
}));

vi.mock('react-layout-kit', () => ({
  Flexbox: ({
    children,
    style,
    'data-testid': testId,
  }: React.PropsWithChildren<{ 'style'?: React.CSSProperties; 'data-testid'?: string }>) => (
    <div data-padding-bottom={style?.paddingBottom ?? ''} data-testid={testId} style={style}>
      {children}
    </div>
  ),
}));

vi.mock('./components/RagProviderBanner', () => ({
  default: () => <div data-testid="rag-banner" />,
}));

vi.mock('@/features/KnowledgeWorkspace', () => ({
  default: ({ mobile, id, notebookId }: any) => (
    <div
      data-notebook={notebookId}
      data-testid="notebooks"
      data-page={id}
      data-mobile={String(mobile)}
    />
  ),
}));
vi.mock('@/features/KnowledgeWorkspace/Navigation', () => ({
  default: ({ onSelect }: { onSelect: () => void }) => (
    <button data-testid="notebook-tree" onClick={onSelect}>
      Choose page
    </button>
  ),
}));

vi.mock('@/components/server/MobileNavLayout', () => ({
  default: ({ children, header, withNav }: any) => (
    <div data-withnav={String(!!withNav)} data-testid="mobile-content-layout">
      {header}
      {children}
    </div>
  ),
}));

beforeEach(() => {
  layoutState.isMobile = false;
  layoutState.pathname = '/knowledge';
  layoutState.search = '';
  routerMocks.push.current = null;
  routerMocks.replace.current = null;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('KnowledgeRouter', () => {
  it('opens a notebook link on mobile without switching to source file management', () => {
    layoutState.isMobile = true;
    layoutState.pathname = '/knowledge/notebooks/agt_12';
    render(<KnowledgeRouter />);
    expect(screen.getByTestId('notebooks').getAttribute('data-notebook')).toBe('agt_12');
    expect(screen.queryByTestId('upload-button')).toBeNull();
  });

  it('opens a page by ID without dropping a chunk citation', () => {
    layoutState.pathname = '/knowledge/pages/abc';
    layoutState.search = 'chunk=abc';
    render(<KnowledgeRouter />);
    expect(screen.getByTestId('notebooks').getAttribute('data-page')).toBe('abc');
    expect(routerMocks.replace.current).not.toHaveBeenCalled();
  });

  it.each([
    ['/knowledge/sources', '', false],
    ['/knowledge/bases/kb-9', '', true],
    ['/knowledge/bases', '', false],
    ['/knowledge', 'file=old', true],
    ['/knowledge', 'category=documents', false],
    ['/knowledge', 'files=1', true],
  ] as const)('replaces retired %s?%s with the notebook home', (pathname, search, mobile) => {
    Object.assign(layoutState, { isMobile: mobile, pathname, search });
    render(<KnowledgeRouter />);
    expect(screen.getByTestId('notebooks')).toBeTruthy();
    expect(routerMocks.replace.current).toHaveBeenCalledWith('/knowledge');
  });

  it('renders a full-width root and the banner above a desktop workspace', () => {
    render(<KnowledgeRouter />);

    const root = screen.getByTestId('knowledge-root');
    expect(root.style.width).toBe('100%');
    expect(screen.getByTestId('rag-banner')).toBeTruthy();
    expect(screen.getByTestId('notebooks').getAttribute('data-mobile')).toBe('false');
  });

  it('renders the mobile shell with the banner and content for the home route', () => {
    layoutState.isMobile = true;

    render(<KnowledgeRouter />);

    expect(screen.getByTestId('mobile-content-layout').getAttribute('data-withnav')).toBe('true');
    expect(screen.getByTestId('notebooks').getAttribute('data-mobile')).toBe('true');
  });

  it('renders the drawer menus once the navigation button is opened', () => {
    layoutState.isMobile = true;

    render(<KnowledgeRouter />);

    expect(screen.queryByTestId('knowledge-drawer')).toBeNull();

    fireEvent.click(screen.getByTestId('navigation-toggle'));

    expect(screen.getByTestId('knowledge-drawer')).toBeTruthy();
    fireEvent.click(screen.getByTestId('notebook-tree'));
    expect(screen.queryByTestId('knowledge-drawer')).toBeNull();
  });
});
