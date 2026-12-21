'use client';

import { Button, Empty, Spin, Typography } from 'antd';
import { BookOpen, FileText, Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';

import { message } from '@/components/AntdStaticMethods';
import { pageRoot } from '@/tools/knowledge/model';

import Navigation from './Navigation';
import Page from './Page';
import { api, useCatalog } from './catalog';
import { useStyles } from './style';

export default function Workspace({ id, mobile }: { id?: string; mobile: boolean }) {
  const { account, data, mutate, error } = useCatalog();
  const { t } = useTranslation('file', { keyPrefix: 'workspace' });
  const router = useRouter();
  const { styles } = useStyles();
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
  return (
    <div className={styles.root}>
      {!mobile && (
        <aside className={styles.sidebar}>
          <Navigation />
        </aside>
      )}
      <main className={styles.main} key={account + '-' + id}>
        {error || detail.error ? (
          <Empty description={t('failed')} />
        ) : !data || (id && !detail.data) ? (
          <Spin />
        ) : id && detail.data ? (
          <Page
            catalog={data}
            detail={detail.data}
            refresh={async () => {
              await Promise.all([detail.mutate(), mutate()]);
            }}
          />
        ) : (
          <div className={styles.paper}>
            <Typography.Title level={2}>{t('notebooks')}</Typography.Title>
            <Typography.Paragraph type="secondary">{t('intro')}</Typography.Paragraph>
            {data.notebooks.map((book) => (
              <div className={styles.card} key={book.id}>
                <BookOpen size={18} />
                <span>
                  {book.inbox ? t('inbox') : book.id === 'library' ? t('library') : book.title} ·{' '}
                  {book.count}
                </span>
                <Button icon={<Plus size={15} />} onClick={() => create(book.id)}>
                  {t('newPage')}
                </Button>
              </div>
            ))}
            <Typography.Title level={4}>{t('recent')}</Typography.Title>
            {data.pages
              .filter((p) => !p.deleted)
              .slice(0, 12)
              .map((p) => (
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
