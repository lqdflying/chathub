import { create } from 'zustand';

import type { KnowledgeScope } from '@/tools/knowledge/model';

type Entry = {
  hasPages: boolean;
  names: { id: string; name: string }[];
  scope: KnowledgeScope;
  speakerNotebooks?: string[];
};
export const selectionKey = (account: string, session: string, topic?: string | null) =>
  JSON.stringify([account, session, topic ?? null]);
export const useNotebookSelections = create<Record<string, Entry>>(() => ({}));
export const getNotebookSelection = (account: string, session: string, topic?: string | null) =>
  useNotebookSelections.getState()[selectionKey(account, session, topic)];

// Group defaults follow the speaker. Persist only a selection the user actually made.
export const draftNotebookScope = (account: string, session: string) => {
  const entry = getNotebookSelection(account, session);
  return entry?.speakerNotebooks ? undefined : entry?.scope;
};

export function moveNotebookSelection(
  account: string,
  session: string,
  topic: string,
  scope?: KnowledgeScope,
) {
  if (!scope) return;
  const draft = selectionKey(account, session);
  const target = selectionKey(account, session, topic);
  useNotebookSelections.setState((state) => {
    if (state[draft]?.scope !== scope) return state;
    const next = { ...state, [target]: state[draft] };
    delete next[draft];
    return next;
  }, true);
}
