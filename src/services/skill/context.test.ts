import type { UIChatMessage } from '@lobechat/types';
import { expect, it, vi } from 'vitest';

import { KnowledgeIdentifier } from '@/tools/knowledge/model';

import { prepareSkillContext, selectedSkillMetadata } from './context';

it('lists all matching skills once regardless of link order or previous picks', () => {
  const installed = Array.from({ length: 32 }, (_, i) => ({
    contentHash: 'v' + i,
    createdAt: new Date(0),
    description: 'Research',
    identifier: 'skill-' + i,
    linkedToolIds: ['docs', 'lobe-topic-history'],
    name: 'skill-' + i,
    sourceType: 'file' as const,
    updatedAt: new Date(0),
  }));
  const saved = installed.map((item) => item.identifier);
  expect(selectedSkillMetadata(saved, installed, [])).toEqual([]);
  expect(selectedSkillMetadata([], installed, ['docs'])).toEqual(installed);
  expect(selectedSkillMetadata(saved, installed, ['lobe-topic-history', 'docs'])).toEqual(
    installed,
  );
});

it('retains Knowledge decision targets without replaying drafts or unrelated arguments', async () => {
  const calls = [
    {
      apiName: 'kb_update',
      arguments: JSON.stringify({
        append: 'private addition',
        notebook: 'azure',
        pageId: 'page-a',
        title: 'DNS',
      }),
      id: 'update',
    },
    {
      apiName: 'kb_create',
      arguments: JSON.stringify({ markdown: 'private draft', notebook: 'azure', title: 'Plan' }),
      id: 'create',
    },
    {
      apiName: 'kb_attach',
      arguments: JSON.stringify({ fileId: 'file-a', pageId: 'page-a', extra: 'private metadata' }),
      id: 'attach',
    },
  ].map((call) => ({ ...call, identifier: KnowledgeIdentifier, type: 'builtin' }));
  const history = [
    { content: '', id: 'assistant', role: 'assistant', tools: calls },
    ...calls.map((plugin) => ({
      content: JSON.stringify(
        plugin.id === 'create' ? { status: 'approved', pageId: 'page-b' } : { status: 'rejected' },
      ),
      id: plugin.id,
      parentId: 'assistant',
      plugin,
      role: 'tool',
      tool_call_id: plugin.id,
    })),
    { content: 'What did you change?', id: 'question', role: 'user' },
  ] as UIChatMessage[];

  const { messages } = await prepareSkillContext(history, [], vi.fn());
  expect(messages[0].tools?.map((tool) => tool.arguments)).toEqual(['{}', '{}', '{}']);
  expect(messages.slice(1, 4).map((row) => row.plugin?.arguments)).toEqual(['{}', '{}', '{}']);
  expect(messages.slice(1, 4).map((row) => JSON.parse(row.content))).toEqual([
    { apiName: 'kb_update', notebook: 'azure', pageId: 'page-a', status: 'rejected', title: 'DNS' },
    {
      apiName: 'kb_create',
      notebook: 'azure',
      pageId: 'page-b',
      status: 'approved',
      title: 'Plan',
    },
    { apiName: 'kb_attach', fileId: 'file-a', pageId: 'page-a', status: 'rejected' },
  ]);
  expect(JSON.stringify(messages)).not.toContain('private');
  expect(history[2].plugin?.arguments).toContain('private draft');
});
