import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Navigation from './Navigation';
import Page from './Page';
import { type Catalog, type Detail } from './catalog';
import { pageDraft } from './drafts';

const data = vi.hoisted(() => ({
  catalog: {
    notebooks: [
      { id: 'one', title: 'One' },
      { id: 'two', title: 'Two' },
    ],
    pages: [
      { id: 'a', agentId: 'one', title: 'Old', parentId: null, deleted: false, revision: 1 },
      { id: 'b', agentId: 'two', title: 'Trash', parentId: null, deleted: true, revision: 2 },
    ],
  },
  emptyTrash: vi.fn(),
  mutate: vi.fn(),
  query: vi.fn(),
  replace: vi.fn(),
  save: vi.fn(),
}));
vi.stubGlobal('React', React);
vi.mock('./catalog', () => ({
  api: {
    emptyTrash: { mutate: data.emptyTrash },
    page: { query: data.query },
    save: { mutate: data.save },
  },
  useCatalog: () => ({ account: 'owner', data: data.catalog, mutate: data.mutate }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: data.replace }),
  usePathname: () => '/knowledge/pages/a',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/store/user', () => ({
  useUserStore: Object.assign(() => 'owner', { getState: () => ({}) }),
}));
vi.mock('@/store/user/selectors', () => ({ authSelectors: { currentUserScope: () => 'owner' } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/AntdStaticMethods', () => ({ message: { error: vi.fn() } }));
vi.mock('./MarkdownPreview', () => ({
  Attachment: () => null,
  PageFiles: { Provider: ({ children }: React.PropsWithChildren) => children },
  default: () => null,
}));
vi.mock('./style', () => ({ useStyles: () => ({ styles: {} }) }));
vi.mock('./CopyReference', () => ({ default: () => null, useCopyActions: () => () => [] }));
vi.mock('./FormatBar', () => ({ default: () => null }));
vi.mock('./files', () => ({}));
vi.mock('./Editor', () => ({
  default: ({ value, onChange }: any) => (
    <textarea aria-label="body" onChange={(e) => onChange(e.target.value)} value={value} />
  ),
}));
vi.mock('antd', () => ({
  Alert: ({ message }: any) => <span>{message}</span>,
  Breadcrumb: () => null,
  Button: ({ children, disabled, onClick }: any) => (
    <button disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
  Dropdown: () => null,
  Input: {
    Search: () => null,
    TextArea: ({ onChange, value }: any) => (
      <textarea aria-label="title" onChange={onChange} value={value} />
    ),
  },
  Modal: ({ open, onCancel, onOk }: any) =>
    open && (
      <>
        <button onClick={onCancel}>cancel</button>
        <button onClick={onOk}>confirm</button>
      </>
    ),
  Segmented: () => null,
  Tag: () => null,
  Typography: { Text: () => null, Link: () => null },
  Tree: ({ onDrop, treeData }: any) => (
    <>
      {treeData.find((node: { key: string }) => node.key === 'trash').title}
      <button onClick={() => onDrop({ dragNode: { key: 'a' }, node: { key: 'two' } })}>drop</button>
    </>
  ),
}));

const original = {
  agentId: 'one',
  deleted: false,
  id: 'a',
  markdown: 'Original',
  parentId: null,
  revision: 1,
  title: 'Old',
};
const detail = { page: original, files: [], history: [], backlinks: [] } as unknown as Detail;
const open = () =>
  render(<Page catalog={data.catalog as unknown as Catalog} detail={detail} refresh={vi.fn()} />);
const type = (text: string) =>
  fireEvent.change(screen.getByLabelText('body'), { target: { value: text } });

describe('notebook draft lifetime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    let revision = 1;
    data.query.mockResolvedValue(detail);
    data.save.mockImplementation(async (input) => {
      if (input.revision !== revision) throw new Error('Stale revision');
      return { ...original, ...input, agentId: input.notebook, revision: ++revision };
    });
  });
  afterEach(cleanup);

  it('empties only the confirmed Trash snapshot without leaving an active page', async () => {
    data.emptyTrash.mockResolvedValueOnce([{ id: 'b' }]);
    const view = render(<Navigation />);
    fireEvent.click(screen.getByText('emptyTrash'));
    fireEvent.click(screen.getByText('cancel'));
    expect(data.emptyTrash).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('emptyTrash'));
    const later = { ...data.catalog.pages[1], id: 'c' };
    data.catalog.pages.push(later);
    try {
      view.rerender(<Navigation />);
      fireEvent.click(screen.getByText('confirm'));
      await waitFor(() => expect(data.mutate).toHaveBeenCalledOnce());
      expect(data.emptyTrash).toHaveBeenCalledExactlyOnceWith([{ id: 'b', revision: 2 }]);
      expect(data.replace).not.toHaveBeenCalled();
    } finally {
      data.catalog.pages.pop();
    }
  });

  it('serializes remounted edits behind the unmount save and adopts its revision', async () => {
    const commit = data.save.getMockImplementation()!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    data.save.mockImplementationOnce(async (input) => {
      await pending;
      return commit(input);
    });
    const editor = open();
    type('First draft');
    editor.unmount();
    await waitFor(() => expect(data.save).toHaveBeenCalledOnce());
    const next = open();
    type('Edited after remount');
    const session = pageDraft('owner', detail.page);
    await act(async () => {
      release();
    });
    await waitFor(() => expect(data.save).toHaveBeenCalledTimes(2), { timeout: 2500 });
    expect(data.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ markdown: 'Edited after remount', revision: 2 }),
    );
    expect(session.getSnapshot()).toMatchObject({
      draft: { revision: 3, markdown: 'Edited after remount' },
      status: 'saved',
    });
    expect((screen.getByLabelText('body') as HTMLTextAreaElement).value).toBe(
      'Edited after remount',
    );
    next.unmount();
  });

  it('retains typing while a version is being restored', async () => {
    const commit = data.save.getMockImplementation()!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    data.save.mockImplementationOnce(async (input) => {
      await pending;
      return commit(input);
    });
    open();
    const session = pageDraft('owner', detail.page);
    const restore = session.save({ title: 'Restored title', markdown: 'Restored body' });
    await waitFor(() => expect(data.save).toHaveBeenCalledOnce());
    type('Still editing');
    await act(async () => {
      release();
      await restore;
    });
    expect(session.getSnapshot().draft).toMatchObject({
      title: 'Restored title',
      markdown: 'Still editing',
      revision: 2,
    });
    expect((screen.getByLabelText('body') as HTMLTextAreaElement).value).toBe('Still editing');
    await act(async () => {
      await session.save();
    });
  });

  it('moves the current editor draft and keeps edits made during the move', async () => {
    const commit = data.save.getMockImplementation()!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    data.save.mockImplementationOnce(async (input) => {
      await pending;
      return commit(input);
    });
    open();
    render(<Navigation />);
    type('Before the timer');
    fireEvent.change(screen.getByLabelText('title'), { target: { value: 'New title' } });
    fireEvent.click(screen.getByText('drop'));
    await waitFor(() =>
      expect(data.save).toHaveBeenCalledWith(
        expect.objectContaining({
          markdown: 'Before the timer',
          notebook: 'two',
          revision: 1,
          title: 'New title',
        }),
      ),
    );
    type('During move');
    const session = pageDraft('owner', detail.page);
    await act(async () => {
      const next = session.save();
      release();
      await next;
    });
    expect(data.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        markdown: 'During move',
        notebook: 'two',
        revision: 2,
        title: 'New title',
      }),
    );
    expect(session.getSnapshot().status).toBe('saved');
  });
});
