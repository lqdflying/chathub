import { AsyncTaskErrorType } from '@lobechat/types';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { DalleManifest } from '@/tools/dalle';

import Tool from './index';

const storeMocks = vi.hoisted(() => ({
  message: undefined as any,
  reconcileDallETasks: vi.fn(),
  reInvokeToolMessage: vi.fn(),
  updatePluginArguments: vi.fn(),
}));

vi.stubGlobal('React', React);

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (state: unknown) => unknown) =>
    selector({
      reconcileDallETasks: storeMocks.reconcileDallETasks,
      reInvokeToolMessage: storeMocks.reInvokeToolMessage,
      updatePluginArguments: storeMocks.updatePluginArguments,
    }),
}));
vi.mock('@/store/chat/selectors', () => ({
  chatSelectors: {
    getMessageById: () => () => storeMocks.message,
    getMessageByToolCallId: () => () => storeMocks.message,
    isInToolsCalling: () => () => false,
    isPluginApiInvoking: () => () => false,
    isToolCallStreaming: () => () => false,
  },
  chatToolSelectors: {
    isDallEImageGenerating: () => () => false,
  },
}));
vi.mock('@/store/image', () => ({
  useImageStore: (selector: (state: unknown) => unknown) => selector({ isInit: true }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: (ns: string) => ({ t: (key: string) => `${ns}:${key}` }),
}));
vi.mock('@lobehub/ui', () => ({
  ActionIcon: () => null,
  Alert: ({ message }: { message: React.ReactNode }) => (
    <div data-testid="image-error">{message}</div>
  ),
  Button: ({ children }: { children: React.ReactNode }) => <button>{children}</button>,
  Highlighter: ({ children }: { children: React.ReactNode }) => <pre>{children}</pre>,
  Icon: () => null,
  PreviewGroup: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('antd', () => ({
  App: { useApp: () => ({ message: { error: vi.fn() } }) },
  Spin: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('antd-style', () => ({
  createStyles: () => () => ({ styles: { container: '' } }),
  useResponsive: () => ({ mobile: false }),
}));
vi.mock('react-layout-kit', () => ({
  Flexbox: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/AnimatedCollapsed', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/GalleyGrid/Grid', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/features/Conversation/Messages/Assistant/Tool/Inspector', () => ({
  default: () => <div data-testid="inspector" />,
}));
vi.mock('@/features/Conversation/Messages/Assistant/Tool/Inspector/ToolTitle', () => ({
  default: () => null,
}));
vi.mock('@/features/Conversation/Messages/Assistant/Tool/Inspector/PluginResult', () => ({
  default: () => null,
}));
vi.mock('@/features/Conversation/Messages/Assistant/Tool/Render/Arguments', () => ({
  default: () => <div data-testid="arguments-editor" />,
}));
vi.mock('@/features/Conversation/Messages/Assistant/Tool/Render/ErrorResponse', () => ({
  default: () => null,
}));
vi.mock('@/features/Conversation/Messages/Assistant/Tool/Render/KeyValueEditor', () => ({
  default: () => null,
}));
vi.mock('@/features/Conversation/Messages/Assistant/Tool/Render/LoadingPlaceholder', () => ({
  default: () => null,
}));
vi.mock('@/services/file', () => ({ fileService: { getFile: vi.fn() } }));
vi.mock('@/tools/renders', async () => {
  const { default: DalleRender } = await import('@/tools/dalle/Render');
  return { getBuiltinToolRender: () => DalleRender };
});

describe('server image tool rendering', () => {
  it('renders compact preparation errors as localized image cards instead of the arguments editor', () => {
    storeMocks.message = {
      content: JSON.stringify([
        {
          error: { errorType: AsyncTaskErrorType.ServerError },
          prompt: 'a cat',
          status: 'error',
          taskAttempt: 0,
          taskId: '',
        },
      ]),
      id: 'image-tool-1',
      metadata: {
        chatImage: {
          items: [
            {
              attempt: 0,
              error: { errorType: AsyncTaskErrorType.ServerError },
              prompt: 'a cat',
              status: 'error',
              taskId: '',
            },
          ],
          operationId: 'operation-1',
          version: 1,
        },
        serverExecuted: true,
        serverToolSuccess: false,
      },
      plugin: {
        apiName: 'text2image',
        arguments: JSON.stringify({ prompts: ['a cat'] }),
        identifier: DalleManifest.identifier,
        type: 'default',
      },
      role: 'tool',
      tool_call_id: 'image-call-1',
    };

    render(
      <Tool
        apiName="text2image"
        arguments={storeMocks.message.plugin.arguments}
        id="image-call-1"
        identifier={DalleManifest.identifier}
        index={0}
        messageId="image-tool-1"
        payload={storeMocks.message.plugin}
        type="default"
      />,
    );

    expect(screen.getByTestId('image-error').textContent).toBe('error:response.ServerError');
    expect(screen.queryByTestId('arguments-editor')).toBeNull();
    expect(screen.queryByTestId('inspector')).toBeNull();
    expect(storeMocks.reconcileDallETasks).not.toHaveBeenCalled();
  });
});
