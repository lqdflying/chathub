import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { SWRConfig } from 'swr';
import { afterEach, expect, it, vi } from 'vitest';

import AttachmentChunks from './AttachmentChunks';

vi.stubGlobal('React', React);
const mocks = vi.hoisted(() => ({ read: vi.fn(), chunks: vi.fn() }));
vi.mock('@/services/file', () => ({ fileService: { getFileItem: mocks.read } }));
vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: { chunk: { getAllByFileId: { query: mocks.chunks } } },
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/features/FileManager/ChunkDrawer/ChunkList/ChunkItem', () => ({
  default: ({ index }: { index: number }) => <span>Chunk {index + 1}</span>,
}));
vi.mock('@/features/ChunkPager', () => ({
  default: ({ chunks }: { chunks: { text: string }[] }) => <p>{chunks[0].text}</p>,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const open = () =>
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AttachmentChunks
        account="owner"
        fileId="doc"
        name="Notes.pdf"
        onClose={vi.fn()}
        pagePending={false}
      />
    </SWRConfig>,
  );

it('loads chunks for the notebook attachment without mounting the file manager', async () => {
  mocks.read.mockResolvedValue({
    chunkCount: 1,
    finishEmbedding: true,
    embeddingStatus: 'success',
  });
  mocks.chunks.mockResolvedValue([{ id: 'chunk', text: 'Parsed text' }]);
  open();
  expect(await screen.findByText('Parsed text')).toBeTruthy();
  expect(screen.getByText('ready')).toBeTruthy();
  expect(screen.getByText('Chunk 1')).toBeTruthy();
  expect(mocks.chunks).toHaveBeenCalledWith({ id: 'doc' });
  expect(screen.queryByText('repairHint')).toBeNull();
});

it.each([
  ['error', null, 'parseFailed'],
  ['success', 'error', 'embeddingFailed'],
  ['success', 'success', 'stale'],
] as const)(
  'directs %s / %s back to page reindex',
  async (chunkingStatus, embeddingStatus, label) => {
    mocks.read.mockResolvedValue({
      chunkCount: 0,
      chunkingStatus,
      embeddingStatus,
      finishEmbedding: false,
    });
    open();
    expect(await screen.findByText(label)).toBeTruthy();
    expect(screen.getByText('repairHint')).toBeTruthy();
    expect(mocks.chunks).not.toHaveBeenCalled();
  },
);

it('hides the previous chunks during a new parse', async () => {
  mocks.read.mockResolvedValue({ chunkCount: 2, chunkingStatus: 'processing' });
  open();
  expect(await screen.findByText('parsing')).toBeTruthy();
  expect(screen.queryByText('repairHint')).toBeNull();
  expect(mocks.chunks).not.toHaveBeenCalled();
});
