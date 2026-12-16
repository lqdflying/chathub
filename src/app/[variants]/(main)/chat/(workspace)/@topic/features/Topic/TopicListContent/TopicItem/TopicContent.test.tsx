import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import TopicContent from './TopicContent';
import TopicMenu from './TopicMenu';

const openTopicInNewWindow = vi.fn();
const exportTopic = vi.fn();
const createTopicExportFile = vi.fn();
const showFile = vi.fn();
const download = vi.hoisted(() => vi.fn());
let topicLoading = false;

vi.stubGlobal('React', React);

vi.mock('@lobehub/ui', () => ({
  ActionIcon: ({ icon: _icon, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" {...props} />
  ),
  Dropdown: ({ menu }: { menu: { items: { key: string; label: string; onClick: () => void }[] } }) =>
    menu.items
      .filter((item) => item.key === 'export' || item.key === 'exportLink')
      .map((item) => (
        <button key={item.key} onClick={item.onClick} type="button">
          {item.label}
        </button>
      )),
  EditableText: () => null,
  Icon: () => null,
  MaterialFileTypeIcon: () => null,
  Text: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock('antd', () => ({
  App: {
    useApp: () => ({
      message: { error: vi.fn(), success: vi.fn() },
      modal: { confirm: vi.fn(), info: showFile },
    }),
  },
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/services/file', () => ({
  fileService: { getFile: async (id: string) => ({ url: `/webapi/files/${id}` }) },
}));
vi.mock('@/utils/client/downloadFile', () => ({ downloadFile: download }));

vi.mock('antd-style', () => ({
  createStyles: () => () => ({
    cx: () => '',
    styles: { content: 'content', title: 'title' },
    theme: { colorTextDescription: '#999', colorWarning: '#fa0' },
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('react-layout-kit', () => ({
  Flexbox: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('@/components/BubblesLoading', () => ({ default: () => null }));
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => false }));

vi.mock('@/store/chat', () => ({
  useChatStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) =>
      selector({
        activeId: 'assistant-id',
        activeTopicId: 'another-topic',
        autoRenameTopicTitle: vi.fn(),
        createTopicExportFile,
        duplicateTopic: vi.fn(),
        exportTopic,
        favoriteTopic: vi.fn(),
        removeTopic: vi.fn(),
        topicRenamingId: '',
        updateTopicTitle: vi.fn(),
        useFetchSandboxFileItem: () => ({}),
      }),
    { setState: vi.fn() },
  ),
}));

vi.mock('@/store/chat/selectors', () => ({
  topicSelectors: {
    getTopicById: () => () => undefined,
    isTopicLoading: () => () => topicLoading,
  },
}));

vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ openTopicInNewWindow }),
}));

vi.mock('@/store/global/selectors', () => ({
  globalGeneralSelectors: { currentLanguage: () => 'en-US' },
}));

describe('TopicContent', () => {
  it('copies the stored JSON link and downloads through the sandbox file card', async () => {
    const file = { fileId: 'file-1', filename: 'OCI.json', url: 'https://cdn.example/data.json' };
    createTopicExportFile.mockResolvedValueOnce(file);
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    try {
      render(<TopicContent id="selected" showMore title="OCI" />);
      fireEvent.click(screen.getByText('actions.exportLink'));
      await waitFor(() => expect(showFile).toHaveBeenCalledOnce());
      expect(createTopicExportFile).toHaveBeenCalledWith('selected', 'OCI');
      render(showFile.mock.calls[0][0].content);
      expect(screen.getByDisplayValue(file.url)).toBeTruthy();
      fireEvent.click(screen.getByLabelText('codeInterpreter.copy'));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(file.url));
      fireEvent.click(screen.getByLabelText('codeInterpreter.download'));
      await waitFor(() => expect(download).toHaveBeenCalledWith('/webapi/files/file-1', 'OCI.json'));
    } finally {
      writeText.mockRestore();
    }
  });

  it('exports the selected row without opening that topic', () => {
    render(<TopicContent id="selected-topic" showMore title="OCI Cloud" />);
    fireEvent.click(screen.getByText('actions.export'));
    expect(exportTopic).toHaveBeenCalledWith('selected-topic', 'OCI Cloud');
  });

  it('offers export even when the temporary topic has no other actions', () => {
    render(<TopicMenu showMore title="Default Topic" />);
    expect(screen.getByText('actions.exportLink')).toBeTruthy();
    fireEvent.click(screen.getByText('actions.export'));
    expect(exportTopic).toHaveBeenCalledWith(undefined, 'Default Topic');
  });

  it('shows the exact localized last-activity timestamp', () => {
    topicLoading = false;
    const lastActivityAt = new Date(2026, 6, 29, 14, 35).getTime();
    const { container } = render(
      <TopicContent id="topic-id" lastActivityAt={lastActivityAt} title="Azure costs" />,
    );

    const time = container.querySelector('time');

    expect(time?.textContent).toBe('Jul 29, 2026, 2:35 PM');
    expect(time?.getAttribute('dateTime')).toBe(new Date(lastActivityAt).toISOString());
    expect(time?.textContent).not.toContain('ago');
  });

  it('marks the topic icon as generating while the conversation is loading', () => {
    topicLoading = true;
    const { container } = render(<TopicContent id="topic-id" title="Azure costs" />);

    const icon = container.querySelector('button');

    expect(icon?.getAttribute('aria-busy')).toBe('true');
    expect(icon?.getAttribute('aria-label')).toBe('generating');
    expect(icon?.getAttribute('title')).toBe('generating');
  });
});
