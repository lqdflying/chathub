import { remark } from 'remark';
import remarkGfm from 'remark-gfm';

import { attachmentRoot, notebookRoot, pageRoot } from '@/tools/knowledge/model';

import { MAX_TOPIC_REFERENCES, type TopicReferenceMessage } from './topicReference';

export type KnowledgeReference = { id: string; kind: 'notebook' | 'page' };

export type KnowledgeLink = KnowledgeReference | { id: string; kind: 'file' };

export const referencePath = ({ kind, id }: KnowledgeLink) =>
  (kind === 'file' ? attachmentRoot : kind === 'page' ? pageRoot : notebookRoot) +
  encodeURIComponent(id);

export const referenceId = ({ kind, id }: KnowledgeReference) =>
  (kind === 'page' ? 'kb:' : 'kb-notebook:') + id;

const token =
  /^(kb:|kb-notebook:|\/knowledge\/pages\/|\/knowledge\/notebooks\/|\/webapi\/knowledge\/)([\w-]+)$/;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function parseKnowledgeLink(input: string, origin?: string): KnowledgeLink | undefined {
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
  if (match[1] === attachmentRoot) return { id, kind: 'file' };
  if (match[1] === pageRoot || match[1] === 'kb:') return { id, kind: 'page' };
  return { id, kind: 'notebook' };
}

function chatReference(ref?: KnowledgeLink): ref is KnowledgeReference {
  return !!ref && (ref.kind === 'notebook' || (ref.kind === 'page' && uuid.test(ref.id)));
}

export function parseKnowledgeReference(input: string, origin?: string) {
  const ref = parseKnowledgeLink(input, origin);
  return chatReference(ref) ? ref : undefined;
}

export function* knowledgeLinks(text: string, origin?: string) {
  const matches = text.matchAll(
    /(?:^|[\s"'(<[{\u3000-\u303F])((?:https?:\/\/[^\s/<>]+)?\/(?:knowledge\/(?:pages|notebooks)|webapi\/knowledge)\/[\w-]+|kb(?:-notebook)?:[\w-]+)(?![\w/-])/gi,
  );
  for (const match of matches) {
    const ref = parseKnowledgeLink(match[1], origin);
    if (!ref || (match[1].startsWith('kb:') && !uuid.test(ref.id))) continue;
    const from = match.index + match[0].length - match[1].length;
    yield { from, ref, to: from + match[1].length };
  }
}

const markdown = remark().use(remarkGfm);
type MarkdownNodes = ReturnType<typeof markdown.parse>['children'];

// Definitions may follow their uses. Keep the first destination for each
// normalized label, even when it points outside Knowledge.
function linkDefinitions(nodes: MarkdownNodes, urls = new Map<string, string>()) {
  for (const node of nodes) {
    if (node.type === 'definition' && !urls.has(node.identifier)) {
      urls.set(node.identifier, node.url);
    } else if ('children' in node) {
      linkDefinitions(node.children, urls);
    }
  }
  return urls;
}

// PageLink renders cards for links only. An unused definition, image, or URL
// in prose, HTML, or code doesn't provide a download control.
export function inlineKnowledgeFileIds(text: string, origin?: string): string[] {
  if (!text.includes(attachmentRoot)) return [];
  const nodes = markdown.parse(text).children;
  const definitions = linkDefinitions(nodes);
  const ids: string[] = [];
  function visit(children: MarkdownNodes) {
    for (const node of children) {
      if (node.type === 'link' || node.type === 'linkReference') {
        const url = node.type === 'link' ? node.url : definitions.get(node.identifier);
        const ref = url && parseKnowledgeLink(url, origin);
        if (ref && ref.kind === 'file') ids.push(ref.id);
      } else if ('children' in node) {
        visit(node.children);
      }
    }
  }
  visit(nodes);
  return ids;
}

// Only prose and link destinations can request notebook context. Code and HTML
// nodes (including comments) are examples, even when they contain a valid ID.
function* markdownReferences(
  nodes: MarkdownNodes,
  origin?: string,
  definitions = linkDefinitions(nodes),
): Generator<KnowledgeReference> {
  for (const node of nodes) {
    switch (node.type) {
      case 'text': {
        for (const { ref } of knowledgeLinks(node.value, origin)) {
          if (chatReference(ref)) yield ref;
        }
        break;
      }
      case 'link':
      case 'image':
      case 'linkReference':
      case 'imageReference': {
        const url = 'url' in node ? node.url : definitions.get(node.identifier);
        const ref = url && parseKnowledgeReference(url, origin);
        if (ref) yield ref;
        break;
      }
      default: {
        if ('children' in node) yield* markdownReferences(node.children, origin, definitions);
      }
    }
  }
}

export function parseKnowledgeReferences(messages: TopicReferenceMessage[], origin?: string) {
  const result: KnowledgeReference[] = [];
  const seen = new Set<string>();
  // Prefer recently pasted references. Never follow links supplied by a tool or retrieved passage.
  for (let i = messages.length - 1; i >= 0; i--) {
    const { role, content } = messages[i];
    if (role !== 'user' || typeof content !== 'string') continue;
    const text = content.split('<knowledge_base_qa_info>')[0];
    if (!/kb(?:-notebook)?:|\/knowledge\//.test(text)) continue;
    for (const ref of markdownReferences(markdown.parse(text).children, origin)) {
      if (seen.has(referenceId(ref))) continue;
      result.push(ref);
      seen.add(referenceId(ref));
      if (result.length === MAX_TOPIC_REFERENCES) return result;
    }
  }
  return result;
}
