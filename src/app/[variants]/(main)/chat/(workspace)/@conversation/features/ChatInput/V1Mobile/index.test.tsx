import { act, render } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import MobileChatInput from './index';

vi.stubGlobal('React', React);

const mocks = vi.hoisted(() => ({
  uploadChatFiles: vi.fn(),
}));

// renders topAddons twice, as the real InputArea does while expanded
vi.mock('./InputArea', () => ({
  default: ({ topAddons }: { topAddons?: React.ReactNode }) => (
    <>
      <div>{topAddons}</div>
      <div>{topAddons}</div>
    </>
  ),
}));

vi.mock('./ActionBar', () => ({ default: () => null }));
vi.mock('./Files', () => ({ default: () => null }));
vi.mock('./Send', () => ({ default: () => null }));
vi.mock('./useSend', () => ({
  useSendMessage: () => ({ canSend: true, send: vi.fn() }),
}));

vi.mock('@/hooks/useInitAgentConfig', () => ({
  useInitAgentConfig: () => ({ isLoading: false }),
}));
vi.mock('@/hooks/useModelSupportVision', () => ({
  useModelSupportVision: () => true,
}));

vi.mock('@/features/ChatInput/pastedText', () => ({
  useClearPastedTextsOnChatChange: () => {},
}));
vi.mock('@/features/ChatInput/pastedText/PastedTextList', () => ({ default: () => null }));
vi.mock('@/features/ChatInput/MessageQueue', () => ({ default: () => null }));

vi.mock('@/store/chat', () => ({
  useChatStore: () => [false, '', vi.fn(), vi.fn()],
}));
vi.mock('@/store/chat/selectors', () => ({
  aiChatSelectors: {},
  chatSelectors: {},
}));
vi.mock('@/store/file', () => ({
  useFileStore: (selector: (s: { uploadChatFiles: typeof mocks.uploadChatFiles }) => unknown) =>
    selector({ uploadChatFiles: mocks.uploadChatFiles }),
}));
vi.mock('@/store/agent', () => ({
  useAgentStore: () => 'test-model',
}));
vi.mock('@/store/agent/selectors', () => ({
  agentSelectors: { currentAgentModel: vi.fn(), currentAgentModelProvider: vi.fn() },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('antd', async () => {
  const actual = await vi.importActual<typeof import('antd')>('antd');

  return {
    ...actual,
    App: { ...actual.App, useApp: () => ({ message: { warning: vi.fn() } }) },
  };
});

describe('V1Mobile chat input paste', () => {
  it('uploads a pasted image exactly once', async () => {
    render(<MobileChatInput />);

    const file = new File(['png'], 'shot.png', { type: 'image/png' });
    const pasteEvent = new Event('paste') as ClipboardEvent;
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        items: [{ getAsFile: () => file, kind: 'file', webkitGetAsEntry: () => null }],
      },
    });

    await act(async () => {
      window.dispatchEvent(pasteEvent);
    });

    expect(mocks.uploadChatFiles).toHaveBeenCalledTimes(1);
    expect(mocks.uploadChatFiles).toHaveBeenCalledWith([file]);
  });
});
