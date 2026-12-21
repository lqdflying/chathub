import { describe, expect, it } from 'vitest';

import {
  parseKnowledgeReference,
  parseKnowledgeReferences,
  referenceId,
  referencePath,
} from './knowledgeReference';

const id = '01234567-89ab-cdef-0123-456789abcdef';
const origin = 'https://chat.example.org';
const page = { id, kind: 'page' as const };

describe('explicit knowledge references', () => {
  it('round trips both copy actions and recognizes a page mention and citation URL only once', () => {
    expect(parseKnowledgeReference(referenceId(page))).toEqual(page);
    expect(parseKnowledgeReference(origin + referencePath(page) + '?chunk=xyz', origin)).toEqual(
      page,
    );
    expect(
      parseKnowledgeReferences(
        [
          {
            role: 'user',
            content:
              'See [notes](' +
              referencePath(page) +
              ') ' +
              referenceId(page) +
              ' ' +
              origin +
              '/knowledge/notebooks/agt_12',
          },
        ],
        origin,
      ),
    ).toEqual([page, { id: 'agt_12', kind: 'notebook' }]);
  });
  it('loads reference-style links once in use order and ignores unused or shadowed definitions', () => {
    const content = [
      '[Page][Ref] and [again][ref] then [Notes][]',
      '',
      '[unused]: /knowledge/notebooks/unused',
      '[notes]: /knowledge/notebooks/notes',
      '[ref]: ' + referencePath(page),
      '[REF]: /knowledge/notebooks/shadowed',
    ].join('\n');

    expect(parseKnowledgeReferences([{ content, role: 'user' }], origin)).toEqual([
      page,
      { id: 'notes', kind: 'notebook' },
    ]);
  });

  it('keeps excluded destinations and code examples out of reference-style links', () => {
    const content = [
      '[External][external] and [Attachment][file] and `[Example][example]`',
      '',
      '[external]: https://other.example.org' + referencePath(page),
      '[file]: /webapi/knowledge/file-123',
      '[example]: ' + referencePath(page),
    ].join('\n');

    expect(parseKnowledgeReferences([{ content, role: 'user' }], origin)).toEqual([]);
  });

  it('uses the same copied path under different browser and worker origins', () => {
    const message = { role: 'user', content: referencePath(page) };
    expect(parseKnowledgeReferences([message], origin)).toEqual([page]);
    expect(parseKnowledgeReferences([message], 'https://internal.example.org')).toEqual([page]);
    expect(
      parseKnowledgeReferences(
        [{ role: 'user', content: 'https://unknown.example.org' + message.content }],
        origin,
      ),
    ).toEqual([]);
  });

  it('ignores unrelated IDs, third-party hosts, model output and retrieval text', () => {
    expect(
      parseKnowledgeReferences(
        [
          { role: 'assistant', content: referenceId(page) },
          { role: 'tool', content: referencePath(page) },
          {
            role: 'user',
            content:
              id +
              ' https://other.example.org' +
              referencePath(page) +
              ' /knowledge/pages/invalid\n<knowledge_base_qa_info>' +
              referenceId(page),
          },
        ],
        origin,
      ),
    ).toEqual([]);
  });
  it('ignores code and comments before deduplicating and limiting real links', () => {
    const content = [
      '`example kb-notebook:inline` and ``see `kb-notebook:span` here``',
      '',
      '```markdown',
      '[example](/knowledge/notebooks/fenced)',
      '```',
      '',
      '    kb-notebook:indented',
      '',
      '[PDF](/webapi/knowledge/file-123)',
      '',
      '<!-- kb-notebook:comment -->',
      'Text <!-- kb-notebook:hidden --> [Page](' + referencePath(page) + ')',
      '/knowledge/notebooks/real kb-notebook:another',
    ].join('\n');
    expect(parseKnowledgeReferences([{ content, role: 'user' }], origin)).toEqual([
      page,
      { id: 'real', kind: 'notebook' },
      { id: 'another', kind: 'notebook' },
    ]);
  });

  it('prefers the latest explicit links when the conversation exceeds the reference limit', () => {
    expect(
      parseKnowledgeReferences([
        { role: 'user', content: 'kb-notebook:a kb-notebook:b kb-notebook:c' },
        { role: 'user', content: referenceId(page) },
      ])[0],
    ).toEqual(page);
  });
});
