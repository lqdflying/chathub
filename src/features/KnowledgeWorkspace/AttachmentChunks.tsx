'use client';

import { AsyncTaskStatus } from '@lobechat/types';
import { Alert, Drawer, Spin, Tag } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';

import ChunkPager from '@/features/ChunkPager';
import ChunkItem from '@/features/FileManager/ChunkDrawer/ChunkList/ChunkItem';
import { lambdaClient } from '@/libs/trpc/client';
import { fileService } from '@/services/file';
import type { FileListItem } from '@/types/files';

const busy = (status?: AsyncTaskStatus | null) =>
  status === AsyncTaskStatus.Pending || status === AsyncTaskStatus.Processing;

function indexState(file: FileListItem) {
  if (busy(file.chunkingStatus)) return 'parsing';
  if (busy(file.embeddingStatus)) return 'embedding';
  if (file.chunkingStatus === AsyncTaskStatus.Error) return 'parseFailed';
  if (file.embeddingStatus === AsyncTaskStatus.Error) return 'embeddingFailed';
  return file.finishEmbedding ? 'ready' : 'stale';
}

interface AttachmentChunksProps {
  account: string;
  fileId: string;
  name: string;
  onClose: () => void;
  pagePending: boolean;
}

export default function AttachmentChunks({
  account,
  fileId,
  name,
  onClose,
  pagePending,
}: AttachmentChunksProps) {
  const { t } = useTranslation('file', { keyPrefix: 'workspace' });
  const [page, setPage] = useState(1);
  const { data: file, error } = useSWR(
    ['notebook-attachment', account, fileId, pagePending],
    () => fileService.getFileItem(fileId),
    {
      dedupingInterval: 0,
      refreshInterval: (data) =>
        pagePending || busy(data?.chunkingStatus) || busy(data?.embeddingStatus) ? 3000 : 0,
    },
  );
  const state = file && indexState(file);
  const waiting = state === 'parsing' || state === 'embedding';
  const needsIndex = !waiting && state !== 'ready';
  // Parsing replaces all chunks. Avoid displaying the old version while the task runs.
  const { data: chunks, error: chunkError } = useSWR(
    file?.chunkCount && state !== 'parsing'
      ? ['notebook-attachment-chunks', account, fileId, file.updatedAt, file.chunkCount]
      : null,
    () => lambdaClient.chunk.getAllByFileId.query({ id: fileId }),
    { revalidateOnFocus: false },
  );
  const current = chunks?.[Math.min(page, chunks.length) - 1];

  return (
    <Drawer
      onClose={onClose}
      open
      styles={{
        body: { display: 'flex', flexDirection: 'column', padding: 0 },
        header: { overflowWrap: 'anywhere' },
      }}
      title={name}
      width="min(720px, 100vw)"
    >
      {error || chunkError ? (
        <Alert message={t('failed')} type="error" />
      ) : !file || !state ? (
        <Spin />
      ) : (
        <>
          <div style={{ padding: '12px 16px' }}>
            <div aria-live="polite">
              <Tag color={waiting ? 'processing' : needsIndex ? 'warning' : 'success'}>
                {t(state)}
              </Tag>
              {t('chunkCount', { count: file.chunkCount ?? 0 })}
            </div>
            {needsIndex && <p>{t(pagePending ? 'pending' : 'repairHint')}</p>}
          </div>
          {current && chunks ? (
            <>
              <ChunkItem
                id={current.id}
                index={current.index ?? page - 1}
                metadata={current.metadata}
                text={current.text}
                type={current.type}
              />
              <ChunkPager chunks={chunks} onPageChange={setPage} />
            </>
          ) : waiting || (file.chunkCount && !chunks) ? (
            <Spin />
          ) : null}
        </>
      )}
    </Drawer>
  );
}
