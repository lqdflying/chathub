import { notebookRoot, pageRoot } from '@/tools/knowledge/model';

import { MAX_TOPIC_REFERENCES, type TopicReferenceMessage } from './topicReference';

export type KnowledgeReference = { id: string; kind: 'notebook' | 'page' };

export const referencePath = ({ kind, id }: KnowledgeReference) =>
  (kind === 'page' ? pageRoot : notebookRoot) + encodeURIComponent(id);

export const referenceId = ({ kind, id }: KnowledgeReference) =>
  (kind === 'page' ? 'kb:' : 'kb-notebook:') + id;

const token = /^(kb:|kb-notebook:|\/knowledge\/pages\/|\/knowledge\/notebooks\/)([\w-]+)$/;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function parseKnowledgeReference(
  input: string,
  origin?: string,
): KnowledgeReference | undefined {
  let value = input.trim();
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (!origin || url.origin !== new URL(origin).origin || url.username || url.password) return;
      value = url.pathname;
    } catch {
      return;
    }
  }
  const match = token.exec(value.split(/[#?]/)[0].replace(/\/$/, ''));
  if (!match) return;
  const id = match[2];
  if (match[1] === 'kb:' || match[1] === pageRoot)
    return uuid.test(id) ? { id, kind: 'page' } : undefined;
  return { id, kind: 'notebook' };
}

export function parseKnowledgeReferences(messages: TopicReferenceMessage[], origin?: string) {
  const result: KnowledgeReference[] = [];
  const seen = new Set<string>();
  // Prefer recently pasted references. Never follow links supplied by a tool or retrieved passage.
  for (let i = messages.length - 1; i >= 0; i--) {
    const { role, content } = messages[i];
    if (role !== 'user' || typeof content !== 'string') continue;
    const text = content.split('<knowledge_base_qa_info>')[0];
    const matches = text.matchAll(
      /(?:^|[\s"'(<[{\u3000-\u303F])((?:https?:\/\/[^\s/<>]+)?\/knowledge\/(?:pages|notebooks)\/[\w-]+|kb(?:-notebook)?:[\w-]+)(?![\w/-])/gi,
    );
    for (const match of matches) {
      const ref = parseKnowledgeReference(match[1], origin);
      if (!ref || seen.has(referenceId(ref))) continue;
      result.push(ref);
      seen.add(referenceId(ref));
      if (result.length === MAX_TOPIC_REFERENCES) return result;
    }
  }
  return result;
}
