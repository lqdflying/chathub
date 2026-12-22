import { render, renderHook, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import { useConfirmFileDeletion } from './useConfirmFileDeletion';

vi.stubGlobal('React', React);
const ui = vi.hoisted(() => ({
  confirm: vi.fn(),
  removeFileItem: vi.fn(),
  removeFiles: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
}));
vi.mock('antd', () => ({ App: { useApp: () => ({ message: ui, modal: ui }) } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/store/file', () => ({
  useFileStore: (select: (s: typeof ui) => unknown) => select(ui),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

it.each([true, false])(
  'shows linked pages without reporting a deletion (batch %s)',
  async (batch) => {
    const file = { fileId: 'file', fileName: 'manual.pdf' };
    const remove = batch ? ui.removeFiles : ui.removeFileItem;
    remove.mockResolvedValueOnce([
      { ...file, deleted: false, pageId: 'first', title: 'Guide' },
      { ...file, deleted: true, pageId: 'second', title: 'Archive' },
    ]);
    const onDeleted = vi.fn();
    const { result } = renderHook(useConfirmFileDeletion);
    const target = batch ? ['file', 'free'] : 'file';
    result.current(target, onDeleted);
    expect(remove).not.toHaveBeenCalled();
    await ui.confirm.mock.calls[0][0].onOk();
    expect(remove).toHaveBeenCalledWith(target);
    expect(ui.success).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
    render(ui.warning.mock.calls[0][0].content);
    expect(screen.getAllByText('manual.pdf')).toHaveLength(1);
    const guide = screen.getByRole('link', { name: 'Guide' });
    expect(guide.getAttribute('href')).toBe('/knowledge/pages/first');
    expect(guide.parentElement?.textContent).not.toContain('inTrash');
    const archive = screen.getByRole('link', { name: 'Archive' });
    expect(archive.getAttribute('href')).toBe('/knowledge/pages/second');
    expect(archive.parentElement?.textContent).toContain('inTrash');
  },
);

it('clears the selection only after a successful delete in the same account', async () => {
  ui.removeFiles.mockResolvedValueOnce(undefined).mockResolvedValueOnce([]);
  const onDeleted = vi.fn();
  const { result } = renderHook(useConfirmFileDeletion);
  result.current(['file'], onDeleted);
  expect(ui.confirm.mock.calls[0][0].title).toBe('FileManager.actions.confirmDelete');
  await ui.confirm.mock.calls[0][0].onOk();
  expect(onDeleted).not.toHaveBeenCalled();
  expect(ui.success).not.toHaveBeenCalled();
  result.current(['file'], onDeleted);
  await ui.confirm.mock.calls[1][0].onOk();
  expect(onDeleted).toHaveBeenCalledOnce();
  expect(ui.success).toHaveBeenCalledOnce();
  expect(ui.warning).not.toHaveBeenCalled();
});
