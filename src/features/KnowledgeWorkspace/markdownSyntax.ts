import { ensureSyntaxTree, language, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';

type SyntaxNode = ReturnType<typeof syntaxTree>['topNode'];

// A jump can reach a paragraph before the background parser does. Share one
// bounded parse attempt across the toolbar and preview for that selection.
const pendingSelections = new WeakMap<EditorState, ReturnType<typeof ensureSyntaxTree>>();

export function selectionTree(state: EditorState) {
  const tree = syntaxTree(state);
  if (tree.length === state.doc.length || !state.facet(language)) return tree;
  const end = state.doc.lineAt(state.selection.main.to).to;
  if (tree.length >= end) return tree;
  const cached = pendingSelections.get(state);
  if (cached !== undefined) return cached;
  const parsed = ensureSyntaxTree(state, end);
  pendingSelections.set(state, parsed);
  return parsed;
}

export function linkLabelRange(node: SyntaxNode) {
  const [open, close] = node.getChildren('LinkMark');
  return { end: node.to, from: open.to, start: node.from, to: close.from };
}

export function readMarkdownLink(state: EditorState, node: SyntaxNode) {
  const label = linkLabelRange(node);
  const destination = node.getChild('URL');
  const title = node.getChild('LinkTitle');
  const url = destination ? state.sliceDoc(destination.from, destination.to) : '';
  return {
    from: node.from,
    label: state.sliceDoc(label.from, label.to),
    title: title ? ' ' + state.sliceDoc(title.from, title.to) : '',
    to: node.to,
    url: url.startsWith('<') && url.endsWith('>') ? url.slice(1, -1) : url,
  };
}

export function selectedLink(state: EditorState) {
  const { from, to } = state.selection.main;
  let node = selectionTree(state)?.resolve(from, 1);
  if (!node) return null;
  while (node.parent && node.name !== 'Link') node = node.parent;
  if (node.name === 'Link' && node.to >= to) {
    return { ...readMarkdownLink(state, node), existing: true };
  }
  return { existing: false, from, label: state.sliceDoc(from, to), title: '', to, url: '' };
}
