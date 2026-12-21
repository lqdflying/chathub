import { type ItemType } from '@lobehub/ui';
import { ExternalLink, LibraryBig } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';

import { message } from '@/components/AntdStaticMethods';
import { lambdaClient } from '@/libs/trpc/client';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { isPendingUncreatedTopicId } from '@/store/chat/utils/pendingTopicClientId';
import { selectionKey, useNotebookSelections } from '@/store/knowledgeBase/selection';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';
import { type KnowledgeScope, notebookRoot } from '@/tools/knowledge/model';

import CheckboxItem from '../components/CheckbokWithLoading';

const writes = new Map<string, Promise<void>>();
export const useControls = ({
  setUpdating,
  enabled,
}: {
  enabled: boolean;
  setUpdating: (value: boolean) => void;
}) => {
  const { t } = useTranslation('file');
  const router = useRouter();
  const account = useUserStore(authSelectors.currentUserScope);
  const session = useChatStore((s) => s.activeId);
  const group = useChatStore((s) => s.activeSessionType === 'group');
  const topicId = useChatStore((s) => s.activeTopicId);
  const pending = useChatStore((s) =>
    isPendingUncreatedTopicId(s.pendingTopicClientIds, s.activeTopicId),
  );
  const topicScope = useChatStore(
    (s) => s.topicMaps[session]?.find((row) => row.id === topicId)?.metadata?.knowledge,
  );
  const agent = useAgentStore((s) => agentSelectors.currentAgentConfig(s)?.id);
  const key = selectionKey(account ?? '', session, topicId);
  const selected = useNotebookSelections((s) => s[key]);
  const { data, mutate } = useSWR(
    enabled && account && !pending ? ['notebook-selection', key] : null,
    () => lambdaClient.notebook.selection.query({ topicId }),
  );
  const choices = data?.notebooks ?? [];
  const current = group
    ? undefined
    : session === 'inbox'
      ? (choices.find((n) => n.inbox)?.id ?? agent)
      : choices.find((n) => n.id === agent)?.id;
  const fallback = { automatic: true, notebooks: current ? [current] : [] };
  const scope = selected?.scope ?? data?.scope ?? topicScope ?? fallback;
  const title = (n: (typeof choices)[number]) =>
    n.inbox ? t('workspace.inbox') : n.id === 'library' ? t('workspace.library') : n.title;
  const cache = (value: KnowledgeScope, speakerDefault = false) => {
    const books = choices.filter((n) => value.notebooks.includes(n.id));
    useNotebookSelections.setState({
      [key]: {
        ...(speakerDefault && {
          speakerNotebooks: choices.filter((n) => n.count > 0 || n.hasSources).map((n) => n.id),
        }),
        hasPages: books.some((n) => n.count > 0 || n.hasSources),
        names: books.map((n) => ({ id: n.id, name: title(n) })),
        scope: value,
      },
    });
  };
  useEffect(() => {
    if (!data || writes.has(key)) return;
    const draft = useNotebookSelections.getState()[key];
    const next =
      topicScope ?? data.scope ?? (!topicId && !draft?.speakerNotebooks ? draft?.scope : undefined);
    if (next || current || group) cache(next ?? fallback, group && !next);
  }, [data, key, current, topicScope, group]);
  const update = async (id: string, checked: boolean) => {
    setUpdating(true);
    const save = async () => {
      if (authSelectors.currentUserScope(useUserStore.getState()) !== account) return;
      const before = useNotebookSelections.getState()[key]?.scope ?? scope;
      const next =
        id === 'automatic'
          ? { ...before, automatic: checked }
          : {
              ...before,
              notebooks: checked
                ? [...new Set([...before.notebooks, id])]
                : before.notebooks.filter((n) => n !== id),
            };
      if (topicId) await lambdaClient.notebook.setSelection.mutate({ scope: next, topicId });
      if (authSelectors.currentUserScope(useUserStore.getState()) !== account) return;
      cache(next);
      if (topicId && data) void mutate({ ...data, scope: next }, { revalidate: false });
      const chat = useChatStore.getState();
      const topic = chat.topicMaps[session]?.find((row) => row.id === topicId);
      if (topic && topicId)
        chat.internal_dispatchTopic(
          {
            id: topicId,
            type: 'updateTopic',
            value: { metadata: { ...topic.metadata, knowledge: next } },
          },
          undefined,
          session,
        );
    };
    const write = (writes.get(key) ?? Promise.resolve()).then(save, save);
    writes.set(key, write);
    try {
      await write;
    } catch {
      message.error(t('workspace.failed'));
    } finally {
      if (writes.get(key) === write) writes.delete(key);
      setUpdating(false);
    }
  };
  if (pending) return [];
  const items: ItemType[] = [
    {
      key: 'automatic',
      label: (
        <CheckboxItem
          checked={scope.automatic}
          id="automatic"
          label={t('workspace.automatic')}
          onUpdate={update}
        />
      ),
    },
    ...(selected?.speakerNotebooks
      ? [{ disabled: true, key: 'speaker', label: t('workspace.speakerDefault') }]
      : []),
    { type: 'divider' },
    ...choices.map((n) => ({
      key: n.id,
      label: (
        <CheckboxItem
          checked={scope.notebooks.includes(n.id)}
          id={n.id}
          label={
            <span>
              {title(n)} · {n.count}{' '}
              <a
                aria-label={t('workspace.openNotebook', { name: title(n) })}
                href={notebookRoot + encodeURIComponent(n.id)}
                onClick={(event) => event.stopPropagation()}
                rel="noopener noreferrer"
                target="_blank"
              >
                <ExternalLink size={14} />
              </a>
            </span>
          }
          onUpdate={update}
        />
      ),
    })),
    { type: 'divider' },
    {
      icon: LibraryBig,
      key: 'open',
      label: t('workspace.open'),
      onClick: () => router.push('/knowledge'),
    },
  ];
  return items;
};
