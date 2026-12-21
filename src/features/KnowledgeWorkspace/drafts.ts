import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';
import { LibraryId, type PageInput } from '@/tools/knowledge/model';

import { type Detail, api } from './catalog';

type Page = Detail['page'];
type Snapshot = { draft: PageInput; status: 'saved' | 'saving' | 'conflict' | 'failed' };
type Account = ReturnType<typeof authSelectors.currentUserScope>;

const drafts = new Map<string, PageDraft>();
const draftKey = (account: Account, id: string) => JSON.stringify([account, id]);

const toDraft = (page: Page): PageInput => ({
  deleted: page.deleted,
  id: page.id,
  markdown: page.markdown,
  notebook: page.agentId ?? LibraryId,
  parentId: page.parentId,
  revision: page.revision,
  title: page.title,
});

// The queue belongs to the page. Navigation and a remounted editor can both
// submit changes before the first editor has received its saved revision.
export class PageDraft {
  private readonly listeners = new Set<() => void>();
  private readonly key: string;
  private snapshot: Snapshot;
  private pending?: Promise<void>;

  constructor(
    private readonly account: Account,
    page: Page,
  ) {
    this.key = draftKey(account, page.id);
    this.snapshot = { draft: toDraft(page), status: 'saved' };
  }

  getSnapshot = () => this.snapshot;

  subscribe = (fn: () => void) => {
    drafts.set(this.key, this);
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
      this.release();
    };
  };

  private release() {
    if (
      !this.listeners.size &&
      !this.pending &&
      this.snapshot.status === 'saved' &&
      drafts.get(this.key) === this
    )
      drafts.delete(this.key);
  }

  private publish(draft: PageInput, status: Snapshot['status']) {
    this.snapshot = { draft, status };
    for (const listener of this.listeners) listener();
  }

  edit(change: Partial<PageInput>) {
    this.publish({ ...this.snapshot.draft, ...change }, 'saving');
  }

  sync(page: Page) {
    if (
      this.snapshot.status === 'saved' &&
      !this.pending &&
      page.revision > (this.snapshot.draft.revision ?? 0)
    )
      this.publish(toDraft(page), 'saved');
  }

  async discard() {
    const original = this.snapshot;
    const { page } = await api.page.query({ id: original.draft.id! });
    if (this.owned() && this.snapshot === original) this.publish(toDraft(page), 'saved');
  }

  private owned() {
    return authSelectors.currentUserScope(useUserStore.getState()) === this.account;
  }

  save(change?: Partial<PageInput>) {
    if (!change && this.snapshot.status === 'saved') return this.pending ?? Promise.resolve();
    drafts.set(this.key, this);
    const persist = async () => {
      const { draft, status } = this.snapshot;
      if (!change && status === 'saved') return;
      if (!this.owned()) throw new Error('Account changed');
      const input = { ...draft, ...change };
      if (!input.title.trim()) throw new Error('Missing title');
      const result = await api.save.mutate(input);
      if (!this.owned()) throw new Error('Account changed');
      const current = this.snapshot.draft;
      const saved = toDraft(result);
      if (current === draft) this.publish(saved, 'saved');
      else {
        // Keep edits made during a move, restore or trash request, including
        // when the current editor mounted after that request began.
        if (current.title !== draft.title) saved.title = current.title;
        if (current.markdown !== draft.markdown) saved.markdown = current.markdown;
        this.publish(saved, 'saving');
      }
    };
    const task = (this.pending ?? Promise.resolve())
      .then(persist)
      .catch((error) => {
        this.publish(this.snapshot.draft, error?.data?.code === 'CONFLICT' ? 'conflict' : 'failed');
        throw error;
      })
      .finally(() => {
        if (this.pending === task) this.pending = undefined;
        this.release();
      });
    this.pending = task;
    return task;
  }
}

export const pageDraft = (account: Account, page: Page) =>
  drafts.get(draftKey(account, page.id)) ?? new PageDraft(account, page);

export async function movePage(
  account: Account,
  id: string,
  notebook: string,
  parentId: string | null,
) {
  const draft = drafts.get(draftKey(account, id));
  if (draft) return draft.save({ notebook, parentId });
  const { page } = await api.page.query({ id });
  return pageDraft(account, page).save({ notebook, parentId });
}
