import { render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DalleManifest } from '@/tools/dalle';
import { TopicHistoryIdentifier } from '@/tools/topicHistory';

import Tool from './index';

const storeMocks = vi.hoisted(() => ({ message: undefined as any }));

vi.stubGlobal('React', React);

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (state: unknown) => unknown) => selector({ chatLoadingIds: [] }),
}));

vi.mock('@/store/chat/selectors', () => ({
  chatSelectors: {
    getMessageByToolCallId: () => () => storeMocks.message,
    isInToolsCalling: () => () => false,
  },
}));

vi.mock('@/features/PluginsUI/Render/BuiltinType', () => ({
  default: ({ id, content }: { content: string; id: string }) => (
    <div data-testid={id}>{content}</div>
  ),
}));

vi.mock('./Inspector', () => ({
  default: ({ showPluginRender }: { showPluginRender: boolean }) => (
    <div data-testid="inspector-plugin-render">{String(showPluginRender)}</div>
  ),
}));

vi.mock('./Inspector/ToolTitle', () => ({
  default: () => <div data-testid="server-tool-title">tool-name</div>,
}));

vi.mock('./Render', () => ({
  default: ({ showPluginRender }: { showPluginRender: boolean }) => (
    <div data-testid="render-plugin-render">{String(showPluginRender)}</div>
  ),
}));

vi.mock('@/components/AnimatedCollapsed', () => ({
  default: ({ children, open }: { children: React.ReactNode; open: boolean }) =>
    open ? <div>{children}</div> : null,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => {
      if (key === 'serverTool.success') return 'Completed successfully.';
      if (key === 'serverTool.running') return 'Processing...';
      if (key === 'serverTool.cancelled') return 'Cancelled';
      return 'Failed.';
    },
  }),
}));

const base = {
  apiName: 'python',
  id: 'call-1',
  identifier: 'lobe-code-interpreter',
  index: 0,
  messageId: 'm1',
  payload: {},
};

describe('AssistantTool', () => {
  beforeEach(() => {
    storeMocks.message = undefined;
  });

  it('starts builtin tools on the plugin UI', () => {
    render(<Tool {...base} type="builtin" />);

    expect(screen.getByTestId('inspector-plugin-render').textContent).toBe('true');
    expect(screen.getByTestId('render-plugin-render').textContent).toBe('true');
  });

  it('starts non-builtin tools on the JSON inspector', () => {
    render(<Tool {...base} type="default" />);

    expect(screen.getByTestId('inspector-plugin-render').textContent).toBe('false');
    expect(screen.getByTestId('render-plugin-render').textContent).toBe('false');
  });

  it('bypasses the inspector and renderer for completed server tools', () => {
    storeMocks.message = {
      content: '',
      metadata: { serverExecuted: true },
      plugin: { identifier: 'mcp__github' },
      pluginState: { success: true },
      role: 'tool',
    };

    render(<Tool {...base} identifier="mcp__github" type="default" />);

    expect(screen.getByText('Completed successfully.')).toBeTruthy();
    expect(screen.getByTestId('server-tool-title')).toBeTruthy();
    expect(screen.queryByTestId('inspector-plugin-render')).toBeNull();
    expect(screen.queryByTestId('render-plugin-render')).toBeNull();
  });

  it('passes the stored skill proposal to its approval card instead of a generic status', () => {
    storeMocks.message = {
      content: '{"status":"pending"}',
      id: 'proposal',
      metadata: { serverExecuted: true },
      plugin: { apiName: 'create_skill', identifier: 'lobe-skill-loader' },
      role: 'tool',
    };
    render(<Tool {...base} apiName="create_skill" identifier="lobe-skill-loader" />);
    expect(screen.getByTestId('proposal').textContent).toBe('{"status":"pending"}');
    expect(screen.queryByText('Completed successfully.')).toBeNull();
  });

  it('shows a cancelled MCP call without a spinner after reload', () => {
    storeMocks.message = {
      content: '',
      metadata: { serverExecuted: true },
      plugin: { identifier: 'mcp__notion' },
      pluginState: { cancelled: true, success: false },
      role: 'tool',
    };
    render(<Tool {...base} identifier="mcp__notion" type="mcp" />);
    expect(screen.getByText('Cancelled')).toBeTruthy();
    expect(screen.queryByText('Processing...')).toBeNull();
  });

  it('shows pending, successful and failed Topic History rows without worker metadata', () => {
    const row = { content: '', plugin: { identifier: TopicHistoryIdentifier }, role: 'tool' };
    storeMocks.message = row;
    const card = () => (
      <Tool {...base} apiName="readTopic" identifier={TopicHistoryIdentifier} payload={{}} type="builtin" />
    );
    const { rerender } = render(card());
    expect(screen.getByText('Processing...')).toBeTruthy();
    expect(screen.queryByText('Completed successfully.')).toBeNull();
    storeMocks.message = { ...row, content: '{"messages":[]}' };
    rerender(card());
    expect(screen.getByText('Completed successfully.')).toBeTruthy();
    storeMocks.message = { ...row, pluginState: { success: false } };
    rerender(card());
    expect(screen.getByText('Failed.')).toBeTruthy();
    expect(screen.queryByTestId('inspector-plugin-render')).toBeNull();
  });

  it('shows only a processing line for pending server tools', () => {
    storeMocks.message = {
      content: '',
      metadata: { serverExecuted: true },
      plugin: { identifier: 'mcp__github' },
      pluginState: { chathubMcpResultRecovery: { status: 'pending' } },
      role: 'tool',
    };

    render(<Tool {...base} identifier="mcp__github" type="default" />);

    expect(screen.getByText('Processing...')).toBeTruthy();
    expect(screen.getByTestId('server-tool-title')).toBeTruthy();
    expect(screen.queryByTestId('inspector-plugin-render')).toBeNull();
    expect(screen.queryByTestId('render-plugin-render')).toBeNull();
  });

  it('renders server DALL·E tiles without the inspector controls', () => {
    storeMocks.message = {
      content: '',
      metadata: { serverExecuted: true },
      plugin: { identifier: DalleManifest.identifier },
      role: 'tool',
    };

    render(<Tool {...base} identifier={DalleManifest.identifier} type="builtin" />);

    expect(screen.getByTestId('server-tool-title')).toBeTruthy();
    expect(screen.getByTestId('render-plugin-render')).toBeTruthy();
    expect(screen.queryByTestId('inspector-plugin-render')).toBeNull();
  });

  it('keeps the inspector for browser-run tools', () => {
    storeMocks.message = {
      content: 'browser tool output',
      plugin: { identifier: 'browser-tool' },
      role: 'tool',
    };

    render(<Tool {...base} identifier="browser-tool" type="default" />);

    expect(screen.getByTestId('inspector-plugin-render')).toBeTruthy();
    expect(screen.getByTestId('render-plugin-render')).toBeTruthy();
  });
});
