'use client';

import { Button, Empty, Input, Spin, Tree, Typography } from 'antd';
import type { DataNode } from 'antd/es/tree';
import { BookOpen, FileText, FolderOpen, Import, Plus, Trash2 } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSWRConfig } from 'swr';

import { message } from '@/components/AntdStaticMethods';
import { LibraryId, attachmentRoot, notebookRoot, pageRoot } from '@/tools/knowledge/model';

import CopyReference from './CopyReference';
import { api, useCatalog } from './catalog';
import { importPage } from './files';
import { useStyles } from './style';

type Hits = Awaited<ReturnType<typeof api.search.query>>;

export default function Navigation({ onSelect }: { onSelect?: () => void }) {
  const { data, mutate, error, account } = useCatalog();
  const router = useRouter();
  const { mutate: revalidate } = useSWRConfig();
  const pathname = usePathname();
  const { styles } = useStyles();
  const { t } = useTranslation('file', { keyPrefix: 'workspace' });
  const [hits, setHits] = useState<Hits>();
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const [destination, setDestination] = useState(LibraryId);
  const navigate = (url: string) => {
    router.push(url);
    onSelect?.();
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch {
      message.error(t('failed'));
    } finally {
      setBusy(false);
    }
  };
  const search = (value: string, start = 0) =>
    run(async () => {
      if (!value.trim()) {
        setHits(undefined);
        return;
      }
      const rows = await api.search.query({ offset: start, query: value });
      setQuery(value);
      setHits(start ? [...(hits ?? []), ...rows] : rows);
      setOffset(rows.length >= 30 ? start + 30 : 0);
    });
  const create = (notebook: string, file?: File) =>
    run(async () => {
      const body = file ? await importPage(file) : { markdown: '', title: t('untitled') };
      const page = await api.save.mutate({ ...body, notebook, parentId: null });
      await mutate();
      navigate(pageRoot + page.id);
    });
  if (!data) return error ? <Empty description={t('failed')} /> : <Spin />;
  const children = new Map<string, DataNode[]>();
  const append = (key: string, node: DataNode) => {
    const list = children.get(key) ?? [];
    list.push(node);
    children.set(key, list);
  };
  for (const p of data.pages) children.set(p.id, []);
  for (const p of data.pages)
    append(p.deleted ? 'trash' : (p.parentId ?? p.agentId ?? LibraryId), {
      children: children.get(p.id),
      key: p.id,
      title: (
        <div className={styles.row}>
          <FileText size={14} />
          <span title={p.title}>{p.title}</span>
          {!p.deleted && <CopyReference id={p.id} kind="page" />}
        </div>
      ),
    });
  const tree: DataNode[] = data.notebooks.map((book) => ({
    children: children.get(book.id),
    key: book.id,
    title: (
      <div className={styles.row}>
        <BookOpen size={16} />
        <span>{book.inbox ? t('inbox') : book.id === LibraryId ? t('library') : book.title}</span>
        <CopyReference id={book.id} kind="notebook" />
        <Button
          aria-label={t('newPage')}
          icon={<Plus size={15} />}
          onClick={(e) => {
            e.stopPropagation();
            void create(book.id);
          }}
          size="small"
          type="text"
        />
        <Button
          aria-label={t('import')}
          icon={<Import size={15} />}
          onClick={(e) => {
            e.stopPropagation();
            setDestination(book.id);
            picker.current?.click();
          }}
          size="small"
          type="text"
        />
      </div>
    ),
  }));
  tree.push({
    children: children.get('trash'),
    key: 'trash',
    title: (
      <div className={styles.row}>
        <Trash2 size={15} />
        {t('trash')}
      </div>
    ),
  });
  return (
    <div className={styles.nav}>
      <Typography.Text strong>{t('notebooks')}</Typography.Text>
      <Input.Search
        allowClear
        loading={busy}
        onSearch={(value) => search(value)}
        placeholder={t('search')}
      />
      <input
        accept=".md,.zip"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void create(destination, file);
          e.target.value = '';
        }}
        ref={picker}
        type="file"
      />
      {hits ? (
        <>
          {!hits.length && <Empty description={t('noResults')} />}
          {hits.map((hit) => (
            <div key={hit.id}>
              <Typography.Link
                onClick={() =>
                  hit.kind === 'page'
                    ? navigate(pageRoot + hit.id)
                    : window.open(attachmentRoot + hit.id, '_blank', 'noopener')
                }
              >
                {hit.title}
              </Typography.Link>
              <Typography.Paragraph ellipsis={{ rows: 3 }} type="secondary">
                {hit.snippet}
              </Typography.Paragraph>
            </div>
          ))}
          {!!offset && <Button onClick={() => search(query, offset)}>{t('more')}</Button>}
          <Button onClick={() => setHits(undefined)} type="text">
            {t('notebooks')}
          </Button>
        </>
      ) : (
        <Tree
          allowDrop={({ dropNode, dropPosition }) =>
            dropPosition === 0 &&
            dropNode.key !== 'trash' &&
            !data.pages.some((p) => p.id === dropNode.key && p.deleted)
          }
          blockNode
          defaultExpandAll
          draggable={{
            icon: false,
            nodeDraggable: (n) => data.pages.some((p) => p.id === n.key && !p.deleted),
          }}
          onDrop={({ dragNode, node }) =>
            run(async () => {
              const { page } = await api.page.query({ id: String(dragNode.key) });
              const target = data.pages.find((p) => p.id === node.key);
              const notebook = target ? (target.agentId ?? LibraryId) : String(node.key);
              await api.save.mutate({
                id: page.id,
                markdown: page.markdown,
                notebook,
                parentId: target?.id ?? null,
                revision: page.revision,
                title: page.title,
              });
              await Promise.all([mutate(), revalidate(['notebook-page', account, page.id])]);
            })
          }
          onSelect={(_, info) => {
            if (data.pages.some((p) => p.id === info.node.key))
              navigate(pageRoot + String(info.node.key));
            else if (data.notebooks.some((book) => book.id === info.node.key))
              navigate(notebookRoot + String(info.node.key));
          }}
          selectedKeys={[pathname.split('/').at(-1) ?? '']}
          treeData={tree}
        />
      )}
      <Button
        icon={<FolderOpen size={16} />}
        onClick={() => navigate('/knowledge/sources')}
        type="text"
      >
        {t('sources')}
      </Button>
    </div>
  );
}
