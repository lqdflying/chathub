import { describe, expect, it, vi } from 'vitest';

import { parseKnowledgeReferences } from '@/helpers/knowledgeReference';

import { pageMentionMarkdown, withKnowledgeMentions } from './knowledgeMentions';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  selection: {
    names: [{ id: 'azure', name: 'Azure' }],
    scope: { automatic: false, notebooks: ['azure'] },
  },
  topicId: 'one',
}));
vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: { notebook: { mentions: { query: mocks.query } } },
}));
vi.mock('@/store/user', () => ({ useUserStore: { getState: () => ({}) } }));
vi.mock('@/store/user/selectors', () => ({ authSelectors: { currentUserScope: () => 'owner' } }));
vi.mock('@/store/chat', () => ({
  getChatStoreState: () => ({ activeId: 'session', activeTopicId: mocks.topicId }),
}));
vi.mock('@/store/knowledgeBase/selection', () => ({ getNotebookSelection: () => mocks.selection }));

describe('Knowledge page mentions', () => {
  const id = '01234567-89ab-cdef-0123-456789abcdef';
  const member = { key: 'agent', label: 'DNS engineer', metadata: { id: 'agent' } };
  const suggest = withKnowledgeMentions([member]);
  it('suggests scoped pages alongside members and serializes a clickable Markdown link', async () => {
    if (typeof suggest !== 'function') throw new Error('Expected a search function');
    mocks.query.mockResolvedValueOnce([{ agentId: 'azure', id, title: 'DNS notes' }]);
    const choices = await suggest({
      leadOffset: 0,
      matchingString: 'DNS',
      replaceableString: '@DNS',
    });
    expect(mocks.query).toHaveBeenCalledWith({ notebooks: ['azure'], query: 'DNS' });
    expect(choices).toMatchObject([
      member,
      { description: 'Azure', metadata: { id, knowledge: true } },
    ]);
    const content = pageMentionMarkdown(id, 'DNS [notes]');
    expect(content).not.toContain('<mention');
    expect(parseKnowledgeReferences([{ role: 'user', content }])).toEqual([{ id, kind: 'page' }]);
  });
  it('discards a result that returns after switching topics', async () => {
    if (typeof suggest !== 'function') throw new Error('Expected a search function');
    mocks.query.mockResolvedValueOnce([{ id, title: 'DNS notes' }]);
    const pending = suggest(null);
    mocks.topicId = 'two';
    expect(await pending).toEqual([member]);
  });
});
