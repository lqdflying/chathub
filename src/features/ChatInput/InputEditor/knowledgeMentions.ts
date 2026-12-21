import type { SlashOptions } from '@lobehub/editor';

import { referencePath } from '@/helpers/knowledgeReference';
import { lambdaClient } from '@/libs/trpc/client';
import { getChatStoreState } from '@/store/chat';
import { getNotebookSelection } from '@/store/knowledgeBase/selection';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';

export async function suggestPages(query: string) {
  const account = authSelectors.currentUserScope(useUserStore.getState());
  const { activeId, activeTopicId } = getChatStoreState();
  if (!account) return [];
  const selected = getNotebookSelection(account, activeId, activeTopicId);
  if (!selected?.scope.notebooks.length) return [];
  const rows = await lambdaClient.notebook.mentions.query({
    notebooks: selected.scope.notebooks,
    query,
  });
  const current = getChatStoreState();
  if (
    current.activeId !== activeId ||
    current.activeTopicId !== activeTopicId ||
    authSelectors.currentUserScope(useUserStore.getState()) !== account ||
    getNotebookSelection(account, activeId, activeTopicId) !== selected
  )
    return [];
  return rows.map((page) => ({
    description: selected.names.find((n) => n.id === (page.agentId ?? 'library'))?.name,
    key: 'kb:' + page.id,
    label: page.title,
    metadata: { id: page.id, knowledge: true },
  }));
}

export function withKnowledgeMentions(existing?: SlashOptions['items']): SlashOptions['items'] {
  return async (match) => {
    const query = match?.matchingString ?? '';
    const members =
      typeof existing === 'function'
        ? await existing(match)
        : (existing ?? []).filter(
            (item) =>
              'label' in item && String(item.label).toLowerCase().includes(query.toLowerCase()),
          );
    const results = await suggestPages(query).catch(() => []);
    return [...members, ...results];
  };
}

export const pageMentionMarkdown = (id: string, label: string) =>
  '[' + label.replaceAll(/[\n\r<>[\\\]]/g, ' ') + '](' + referencePath({ id, kind: 'page' }) + ')';
