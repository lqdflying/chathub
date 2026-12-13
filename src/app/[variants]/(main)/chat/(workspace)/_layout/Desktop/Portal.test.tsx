import { render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import PortalPanel from './Portal';

vi.mock('@lobehub/ui', () => ({
  DraggablePanel: ({
    className,
    children,
    classNames,
    maxWidth,
  }: React.PropsWithChildren<{
    className?: string;
    classNames?: { content?: string };
    maxWidth: string | number;
  }>) => (
    <div
      data-content-style={classNames?.content}
      data-drawer-style={className}
      data-max-width={maxWidth}
      data-testid={'portal-panel'}
    >
      {children}
    </div>
  ),
  DraggablePanelContainer: ({
    children,
    style,
  }: React.PropsWithChildren<{ style?: React.CSSProperties }>) => (
    <div data-testid={'portal-container'} style={style}>
      {children}
    </div>
  ),
}));

vi.mock('antd-style', () => ({
  createStyles:
    (create: (options: {
      css: (parts: TemplateStringsArray, ...values: string[]) => string;
      token: Record<string, string>;
    }) => Record<string, string>) =>
    () => ({
      styles: create({
        css: (parts, ...values) => parts.reduce((result, part, index) => result + part + (values[index] ?? ''), ''),
        token: { colorBgLayout: 'layout', colorBorderSecondary: 'border' },
      }),
    }),
  useResponsive: () => ({ md: true }),
}));

vi.mock('react-layout-kit', () => ({
  Flexbox: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (state: unknown) => unknown) =>
    selector({ portalArtifact: {}, portalToolMessage: undefined, showPortal: true }),
}));

vi.mock('@/store/chat/selectors', () => ({
  chatPortalSelectors: {
    showArtifactUI: (state: { portalArtifact?: object }) => !!state.portalArtifact,
    showPluginUI: (state: { portalToolMessage?: object }) => !!state.portalToolMessage,
    showPortal: (state: { showPortal: boolean }) => state.showPortal,
  },
  portalThreadSelectors: { showThread: () => false },
}));

vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (state: unknown) => unknown) =>
    selector({ status: { portalWidth: 1280 }, updateSystemStatus: vi.fn() }),
}));

vi.mock('@/store/global/selectors', () => ({
  systemStatusSelectors: { portalWidth: (state: { status: { portalWidth: number } }) => state.status.portalWidth },
}));

vi.stubGlobal('React', React);

describe('Desktop artifact portal panel', () => {
  it('constrains a saved wide portal to the available workspace', () => {
    render(<PortalPanel>Artifact content</PortalPanel>);

    expect(screen.getByTestId('portal-panel').dataset.maxWidth).toBe('1280');
    expect(screen.getByTestId('portal-panel').dataset.drawerStyle).toContain(
      'max-width: 100% !important;',
    );
    expect(screen.getByTestId('portal-panel').dataset.contentStyle).toContain(
      'max-width: 100% !important;',
    );
    expect(screen.getByTestId('portal-container').style.maxWidth).toBe('100%');
  });
});
