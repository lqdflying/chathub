import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import Page from './Page';
import type { Catalog, Detail } from './catalog';

vi.stubGlobal('React', React);
vi.mock('./catalog', () => ({ api: {} }));
vi.mock('./files', () => ({}));
vi.mock('./AttachmentChunks', () => ({
  default: ({ fileId }: { fileId: string }) => <div>Inspect {fileId}</div>,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/components/AntdStaticMethods', () => ({ message: {} }));
vi.mock('@/components/HtmlPreview', () => ({ HtmlPreviewAction: () => null }));
vi.mock('@/store/user', () => ({
  useUserStore: Object.assign((select: () => unknown) => select(), { getState: () => ({}) }),
}));
vi.mock('@/store/user/selectors', () => ({
  authSelectors: { currentUserScope: () => 'owner' },
  userGeneralSettingsSelectors: { config: () => ({}) },
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

afterEach(cleanup);

function openPage(markdown: string) {
  const page = { agentId: 'one', deleted: false, id: 'a', markdown, revision: 1, title: 'Notes' };
  const files = [{ fileType: 'application/pdf', id: 'file_1', name: 'Report.pdf', size: 2048 }];
  const detail = { backlinks: [], files, history: [], page } as unknown as Detail;
  const catalog = { notebooks: [{ id: 'one', title: 'One' }], pages: [page] } as unknown as Catalog;
  return render(<Page catalog={catalog} detail={detail} refresh={vi.fn()} />);
}

const expectOneDownload = () => {
  const download = screen.getByLabelText('download');
  expect(download.getAttribute('download')).toBe('Report.pdf');
  expect(download.getAttribute('href')).toBe('/webapi/knowledge/file_1');
};

it.each([
  ['fenced code', '```md\n[Report.pdf](/webapi/knowledge/file_1)\n```'],
  ['inline code', '`[Report.pdf](/webapi/knowledge/file_1)`'],
  ['an HTML comment', '<!-- [Report.pdf](/webapi/knowledge/file_1) -->'],
])('keeps the PDF card when the only link is in %s', async (_, markdown) => {
  const { container } = openPage(markdown);
  await waitFor(() => expect(container.querySelector('.cm-content')).toBeTruthy());
  expectOneDownload();
  fireEvent.click(screen.getByText('read'));
  await waitFor(() => expect(container.querySelector('.cm-content')).toBeNull());
  expectOneDownload();
});

it.each([
  ['paragraph', ''],
  ['blockquote', '> '],
])('shows just the inline card for a link in a Live %s', async (_, prefix) => {
  openPage(prefix + '[View report](/webapi/knowledge/file_1)');
  const label = await screen.findByText('View report');
  expect(label.closest('a')?.getAttribute('href')).toBe('/webapi/knowledge/file_1');
  expectOneDownload();
  fireEvent.click(screen.getByRole('button', { name: 'viewChunks' }));
  expect(await screen.findByText('Inspect file_1')).toBeTruthy();
  fireEvent.click(screen.getByText('source'));
  expect(await screen.findByText('Report.pdf')).toBeTruthy();
  expectOneDownload();
});

it('keeps one download as a reference link resolves in Read and returns to Source', async () => {
  openPage('[View report][ref]\n\n[REF]: /webapi/knowledge/file_1');
  expectOneDownload();
  fireEvent.click(screen.getByText('read'));
  expect(await screen.findByText('View report')).toBeTruthy();
  expectOneDownload();
  fireEvent.click(screen.getByText('source'));
  expect(await screen.findByText('Report.pdf')).toBeTruthy();
  expectOneDownload();
});
