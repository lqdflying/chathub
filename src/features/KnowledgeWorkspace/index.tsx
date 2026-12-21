'use client';

import { useSize } from 'ahooks';
import { Button, Empty, Spin, Typography } from 'antd';
import { BookOpen, FileText, Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';

import { message } from '@/components/AntdStaticMethods';
import { FOLDER_WIDTH } from '@/const/layoutTokens';
import TogglePanelButton from '@/features/FileManager/Header/TogglePanelButton';
import FileSidePanel from '@/features/FileSidePanel';
import { useRegisterFilesHotkeys } from '@/hooks/useHotkeys';
import { LibraryId, notebookRoot, pageRoot } from '@/tools/knowledge/model';

import CopyReference from './CopyReference';
import Navigation from './Navigation';
import Page from './Page';
import { api, useCatalog } from './catalog';
import { useStyles } from './style';

function DesktopNavigation({ width }: { width?: number }) {
  useRegisterFilesHotkeys();
  const { styles } = useStyles();
  return (
    <FileSidePanel maxWidth={width ? Math.max(FOLDER_WIDTH, Math.floor(width / 2)) : undefined}>
      <nav className={styles.sidebar}>
        <Navigation />
      </nav>
    </FileSidePanel>
  );
}

export default function Workspace({
  id,
  mobile,
  notebookId,
}: {
  id?: string;
  mobile: boolean;
  notebookId?: string;
}) {
  const { account, data, mutate, error } = useCatalog();
  const { t } = useTranslation('file', { keyPrefix: 'workspace' });
  const router = useRouter();
  const { styles } = useStyles();
  const root = useRef<HTMLDivElement>(null);
  const size = useSize(root);
  const toggle = !mobile && <TogglePanelButton />;
  const detail = useSWR(
    account && id ? ['notebook-page', account, id] : null,
    () => api.page.query({ id: id! }),
    {
      refreshInterval: (value) => (value?.page.indexStatus === 'pending' ? 3000 : 0),
    },
  );
  const create = async (notebook: string) => {
    try {
      const page = await api.save.mutate({
        markdown: '',
        notebook,
        parentId: null,
        title: t('untitled'),
      });
      await mutate();
      router.push(pageRoot + page.id);
    } catch {
      message.error(t('failed'));
    }
  };
  const page = id && !error && !detail.error ? detail.data : undefined;
  const notebook = data?.notebooks.find((book) => book.id === notebookId);
  const visible =
    data?.pages.filter(
      (p) => !p.deleted && (!notebookId || (p.agentId ?? LibraryId) === notebookId),
    ) ?? [];
  return (
    <div className={styles.root} ref={root}>
      {!mobile && <DesktopNavigation width={size?.width} />}
      <main className={styles.main} key={account + '-' + id}>
        {toggle && (!data || !page) && <div className={styles.toolbar}>{toggle}</div>}
        {error || detail.error ? (
          <Empty description={t('failed')} />
        ) : !data || (id && !detail.data) ? (
          <Spin />
        ) : page ? (
          <Page
            catalog={data}
            detail={page}
            panelToggle={toggle}
            refresh={async () => {
              await Promise.all([detail.mutate(), mutate()]);
            }}
          />
        ) : notebookId && !notebook ? (
          <Empty description={t('unavailable')} />
        ) : (
          <div className={styles.paper}>
            {notebook && (
              <Button onClick={() => router.push('/knowledge')} type="link">
                {t('notebooks')}
              </Button>
            )}
            <Typography.Title level={2}>
              {notebook
                ? notebook.inbox
                  ? t('inbox')
                  : notebook.id === LibraryId
                    ? t('library')
                    : notebook.title
                : t('notebooks')}
            </Typography.Title>
            <Typography.Paragraph type="secondary">{t('intro')}</Typography.Paragraph>
            {(notebook ? [notebook] : data.notebooks).map((book) => (
              <div className={styles.card} key={book.id}>
                <BookOpen size={18} />
                <Typography.Link onClick={() => router.push(notebookRoot + book.id)}>
                  {book.inbox ? t('inbox') : book.id === 'library' ? t('library') : book.title} ·{' '}
                  {book.count}
                </Typography.Link>
                <CopyReference id={book.id} kind="notebook" />
                <Button icon={<Plus size={15} />} onClick={() => create(book.id)}>
                  {t('newPage')}
                </Button>
              </div>
            ))}
            <Typography.Title level={4}>{notebook ? t('pages') : t('recent')}</Typography.Title>
            {(notebook ? visible : visible.slice(0, 12)).map((p) => (
              <div key={p.id}>
                <Button
                  icon={<FileText size={15} />}
                  onClick={() => router.push(pageRoot + p.id)}
                  type="text"
                >
                  {p.title}
                </Button>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
