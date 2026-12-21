'use client';

import type { EditorView } from '@codemirror/view';
import { Markdown } from '@lobehub/ui';
import {
  Alert,
  Breadcrumb,
  Button,
  Dropdown,
  Input,
  Modal,
  Segmented,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import { Download, Ellipsis, FileText, Paperclip, Plus } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';

import { message } from '@/components/AntdStaticMethods';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';
import {
  LibraryId,
  type PageInput,
  attachmentMarkdown,
  attachmentRoot,
  notebookRoot,
  pageRoot,
} from '@/tools/knowledge/model';

import { useCopyActions } from './CopyReference';
import Editor from './Editor';
import FormatBar from './FormatBar';
import { notebookBlocks } from './reading';
import { type Catalog, type Detail, api } from './catalog';
import { exportPage, uploadAttachment } from './files';
import { useStyles } from './style';

const toDraft = (page: Detail['page']): PageInput => ({
  deleted: page.deleted,
  id: page.id,
  markdown: page.markdown,
  notebook: page.agentId ?? LibraryId,
  parentId: page.parentId,
  revision: page.revision,
  title: page.title,
});
const drafts = new Map<string, PageInput>();

export default function Page({
  catalog,
  detail,
  refresh,
}: {
  catalog: Catalog;
  detail: Detail;
  refresh: () => Promise<void>;
}) {
  const { page, history, backlinks, files } = detail;
  const router = useRouter();
  const { styles } = useStyles();
  const { t } = useTranslation('file', { keyPrefix: 'workspace' });
  const account = useUserStore(authSelectors.currentUserScope);
  const key = account + ':' + page.id;
  const [draft, setDraft] = useState(() => drafts.get(key) ?? toDraft(page));
  const latest = useRef(draft);
  const editor = useRef<EditorView | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<'saved' | 'saving' | 'conflict' | 'failed'>(
    drafts.has(key) ? 'failed' : 'saved',
  );
  const [mode, setMode] = useState('live');
  const [modal, setModal] = useState('');
  const [busy, setBusy] = useState(false);
  const [parent, setParent] = useState('');
  const [book, setBook] = useState(draft.notebook);
  const { data: sources } = useSWR(modal === 'attach' ? ['notebook-files', account] : null, () =>
    api.sources.query(),
  );
  const params = useSearchParams();
  const chunk = params.get('chunk');
  const { data: focusText } = useSWR(
    chunk ? ['notebook-chunk', account, page.id, chunk] : null,
    () => api.chunk.query({ chunk: chunk!, id: page.id }),
  );
  const queue = useRef(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  const owned = () => authSelectors.currentUserScope(useUserStore.getState()) === account;
  const setValue = (value: PageInput) => {
    latest.current = value;
    if (mounted.current) setDraft(value);
  };
  const save = async () => {
    const input = latest.current;
    if (!owned()) throw new Error('Account changed');
    if (!drafts.has(key)) return;
    if (!input.title.trim()) throw new Error('Missing title');
    const saved = await api.save.mutate(input);
    if (!owned()) throw new Error('Account changed');
    if (drafts.get(key) !== latest.current) return;
    if (input === latest.current) {
      drafts.delete(key);
      setValue(toDraft(saved));
      if (mounted.current) setStatus('saved');
    } else {
      const next = { ...latest.current, revision: saved.revision };
      drafts.set(key, next);
      setValue(next);
    }
    void refresh();
  };
  const flush = () => {
    clearTimeout(timer.current);
    queue.current = queue.current.then(save, save).catch((error) => {
      if (mounted.current) setStatus(error?.data?.code === 'CONFLICT' ? 'conflict' : 'failed');
      throw error;
    });
    return queue.current;
  };
  const edit = (change: Partial<PageInput>) => {
    const next = { ...latest.current, ...change };
    setValue(next);
    drafts.set(key, next);
    setStatus('saving');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush().catch(() => {}), 750);
  };
  useEffect(() => {
    mounted.current = true;
    const warn = (e: BeforeUnloadEvent) => {
      if (drafts.has(key)) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      mounted.current = false;
      window.removeEventListener('beforeunload', warn);
      void flush().catch(() => {});
    };
  }, [key]);
  useEffect(() => {
    if (!drafts.has(key) && page.revision > (latest.current.revision ?? 0)) setValue(toDraft(page));
  }, [page]);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch {
      message.error(t('failed'));
    } finally {
      setBusy(false);
    }
  };
  const insert = (text: string) => {
    const view = editor.current;
    if (view) view.dispatch(view.state.replaceSelection('\n' + text + '\n'));
    else edit({ markdown: latest.current.markdown + '\n' + text + '\n' });
  };
  const upload = (items: File[]) =>
    run(async () => {
      for (const file of items) {
        const saved = await uploadAttachment(file);
        if (!owned() || !mounted.current) return;
        insert(attachmentMarkdown(saved));
      }
    });
  const create = (duplicate: boolean) =>
    run(async () => {
      await flush();
      const current = latest.current;
      const result = await api.save.mutate({
        markdown: duplicate ? current.markdown : '',
        notebook: current.notebook,
        parentId: duplicate ? current.parentId : page.id,
        title: duplicate ? current.title + ' ' + t('copy') : t('untitled'),
      });
      await refresh();
      router.push(pageRoot + result.id);
    });
  const active = catalog.pages.filter((p) => !p.deleted);
  const byId = new Map(active.map((item) => [item.id, item]));
  const ancestors = [];
  let cursor = draft.parentId;
  while (cursor) {
    const ancestor = byId.get(cursor);
    if (!ancestor) break;
    ancestors.unshift({
      title: (
        <Typography.Link onClick={() => router.push(pageRoot + ancestor.id)}>
          {ancestor.title}
        </Typography.Link>
      ),
    });
    cursor = ancestor.parentId;
  }
  const books = catalog.notebooks.map((n) => ({
    label: n.inbox ? t('inbox') : n.id === LibraryId ? t('library') : n.title,
    value: n.id,
  }));
  const name = books.find((b) => b.value === draft.notebook)?.label;
  const copyActions = useCopyActions();
  const items = [
    ...copyActions({ id: page.id, kind: 'page' }),
    {
      key: 'move',
      label: t('move'),
      onClick: () => {
        setBook(draft.notebook);
        setParent(draft.parentId ?? '');
        setModal('move');
      },
    },
    { key: 'duplicate', label: t('duplicate'), onClick: () => create(true) },
    { key: 'versions', label: t('versions'), onClick: () => setModal('versions') },
    { key: 'attach', label: t('existing'), onClick: () => setModal('attach') },
    {
      key: 'export',
      label: t('export'),
      onClick: () => exportPage(draft.title, draft.markdown, files, false),
    },
    {
      key: 'bundle',
      label: t('bundle'),
      onClick: () =>
        run(async () => {
          await flush();
          const state = await api.page.query({ id: page.id });
          await exportPage(state.page.title, state.page.markdown, state.files, true);
        }),
    },
    {
      key: 'reindex',
      label: t('reindex'),
      onClick: () =>
        run(async () => {
          await flush();
          await api.reindex.mutate({ id: page.id });
          await refresh();
        }),
    },
    { danger: true, key: 'delete', label: t('delete'), onClick: () => setModal('delete') },
  ];
  const apply = async (change: Partial<PageInput>) => {
    await flush();
    const result = await api.save.mutate({ ...latest.current, ...change });
    setValue(toDraft(result));
    setModal('');
    await refresh();
  };
  const labels = {
    deleted: t('trash'),
    failed: t('indexFailed'),
    pending: t('pending'),
    ready: t('ready'),
    stale: t('stale'),
    unconfigured: t('unconfigured'),
  };
  return (
    <>
      <div className={styles.toolbar}>
        <Breadcrumb
          items={[
            {
              title: (
                <Typography.Link onClick={() => router.push(notebookRoot + draft.notebook)}>
                  {name}
                </Typography.Link>
              ),
            },
            ...ancestors,
          ]}
        />
        {draft.deleted ? (
          <Button onClick={() => run(() => apply({ deleted: false }))}>{t('restore')}</Button>
        ) : (
          <>
            <Typography.Text type="secondary">{busy ? t('working') : t(status)}</Typography.Text>
            <Segmented
              onChange={setMode}
              options={['live', 'source', 'read'].map((value) => ({
                label: t(value as 'live' | 'source' | 'read'),
                value,
              }))}
              size="small"
              value={mode}
            />
            <Button
              aria-label={t('newChild')}
              icon={<Plus size={18} />}
              onClick={() => create(false)}
              title={t('newChild')}
              type="text"
            />
            <Button
              aria-label={t('attach')}
              icon={<Paperclip size={17} />}
              onClick={() => picker.current?.click()}
              title={t('attach')}
              type="text"
            />
            <input
              accept="image/png,image/jpeg,image/webp,image/gif,.pdf,.docx,.pptx,.md,.txt,.csv,.epub"
              hidden
              multiple
              onChange={(e) => {
                void upload(Array.from(e.target.files ?? []));
                e.target.value = '';
              }}
              ref={picker}
              type="file"
            />
            <Dropdown menu={{ items }} trigger={['click']}>
              <Button aria-label={t('more')} icon={<Ellipsis />} type="text" />
            </Dropdown>
          </>
        )}
      </div>
      <article className={styles.paper}>
        {(status === 'conflict' || status === 'failed') && (
          <Alert
            action={
              <Space>
                <Button
                  onClick={() =>
                    run(async () => {
                      await exportPage(draft.title, draft.markdown, files, false);
                    })
                  }
                >
                  {t('export')}
                </Button>
                <Button
                  onClick={() =>
                    run(async () => {
                      const fresh = await api.page.query({ id: page.id });
                      drafts.delete(key);
                      setValue(toDraft(fresh.page));
                      setStatus('saved');
                      await refresh();
                    })
                  }
                >
                  {t('reload')}
                </Button>
              </Space>
            }
            message={t(status)}
            type="warning"
          />
        )}
        <Input.TextArea
          autoSize
          className={styles.title}
          maxLength={512}
          onChange={(e) => edit({ title: e.target.value })}
          placeholder={t('untitled')}
          readOnly={draft.deleted || mode === 'read'}
          value={draft.title}
          variant="borderless"
        />
        <Tag>{labels[page.indexStatus as keyof typeof labels]}</Tag>
        {!draft.deleted && mode !== 'read' && <FormatBar editor={editor} />}
        {draft.deleted || mode === 'read' ? (
          <Markdown
            allowHtml={false}
            enableGithubAlert
            enableLatex
            remarkPlugins={[notebookBlocks]}
          >
            {draft.markdown}
          </Markdown>
        ) : (
          <Editor
            focusText={focusText ?? undefined}
            live={mode === 'live'}
            onChange={(markdown) => edit({ markdown })}
            onFiles={upload}
            onReady={(view) => {
              editor.current = view;
            }}
            pages={active}
            value={draft.markdown}
          />
        )}
        {files
          .filter((f) => !f.fileType.startsWith('image/'))
          .map((f) => (
            <div className={styles.card} key={f.id}>
              <FileText size={18} />
              <span>
                {f.name} · {Math.ceil(f.size / 1024)} KB
              </span>
              <Button href={attachmentRoot + f.id} target="_blank" type="link">
                {t('preview')}
              </Button>
              <Button
                aria-label={t('download')}
                download={f.name}
                href={attachmentRoot + f.id}
                icon={<Download size={15} />}
              />
            </div>
          ))}
        {!!backlinks.length && (
          <>
            <Typography.Title level={5}>{t('backlinks')}</Typography.Title>
            {backlinks.map((link) => (
              <Button key={link.id} onClick={() => router.push(pageRoot + link.id)} type="link">
                {link.title}
              </Button>
            ))}
          </>
        )}
      </article>
      <Modal
        confirmLoading={busy}
        onCancel={() => setModal('')}
        open={!!modal}
        title={modal ? t(modal as 'move' | 'delete' | 'versions' | 'attach') : ''}
        {...(['move', 'delete'].includes(modal)
          ? {
              onOk: () =>
                run(() =>
                  apply(
                    modal === 'delete'
                      ? { deleted: true, parentId: null }
                      : { notebook: book, parentId: parent || null },
                  ),
                ),
            }
          : { footer: null })}
      >
        {modal === 'delete' && t('deleteHint')}
        {modal === 'move' && (
          <Space direction="vertical">
            <Select
              onChange={(id) => {
                setBook(id);
                setParent('');
              }}
              options={books}
              value={book}
            />
            <Select
              onChange={setParent}
              options={[
                { label: t('root'), value: '' },
                ...active
                  .filter((p) => p.id !== page.id && (p.agentId ?? LibraryId) === book)
                  .map((p) => ({ label: p.title, value: p.id })),
              ]}
              value={parent}
            />
          </Space>
        )}
        {modal === 'versions' &&
          history.map((v) => (
            <div className={styles.card} key={v.revision}>
              <span>
                v{v.revision} · {new Date(v.savedAt).toLocaleString()}
              </span>
              <Button
                disabled={v.revision === draft.revision}
                onClick={() =>
                  run(async () => {
                    const version = await api.revision.query({ id: page.id, revision: v.revision });
                    await apply({ markdown: version.markdown, title: version.title });
                  })
                }
              >
                {t('restore')}
              </Button>
            </div>
          ))}
        {modal === 'attach' && (
          <Select
            onChange={(id) => {
              const file = sources?.find((f) => f.id === id);
              if (file) insert(attachmentMarkdown(file));
              setModal('');
            }}
            optionFilterProp="label"
            options={sources?.map((f) => ({ label: f.name, value: f.id }))}
            placeholder={t('existing')}
            showSearch
          />
        )}
      </Modal>
    </>
  );
}
