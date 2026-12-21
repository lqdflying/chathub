import { isolateHistory } from '@codemirror/commands';
import { type ChangeSpec, type EditorState, type Line } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

import { selectionTree } from './markdownSyntax';

export const blockPrefixes = {
  bullet: '- ',
  h1: '# ',
  h2: '## ',
  h3: '### ',
  number: '1. ',
  paragraph: '',
  quote: '> ',
  todo: '- [ ] ',
} as const;

export type BlockStyle = keyof typeof blockPrefixes;

interface BlockPrefix {
  from: number;
  to: number;
  type: BlockStyle;
  underline?: Line;
}

function lineStyle(state: EditorState, line: Line): BlockPrefix | null {
  const text = line.text.trimStart();
  const start = line.to - text.length;
  const quote = /^(?:>[\t ]*)+/.exec(text)?.[0] ?? '';
  const from = start + quote.length;
  const content = text.slice(quote.length);
  let node = selectionTree(state)?.resolve(from, content ? 1 : -1);
  if (!node) return null;

  // A pipe row is still a paragraph until the table delimiter has been typed.
  if (/^\|.+\|\s*$/.test(content)) return null;
  for (;;) {
    if (['Table', 'FencedCode', 'CodeBlock'].includes(node.name)) return null;
    if (node.name.startsWith('SetextHeading')) {
      return {
        from: node.from,
        to: node.from,
        type: node.name === 'SetextHeading1' ? 'h1' : 'h2',
        underline: state.doc.lineAt(node.to),
      };
    }
    if (node.name.startsWith('ATXHeading')) {
      const level = Number(node.name.at(-1));
      if (level > 3) return null;
      const length = /^#+\s*/.exec(content)![0].length;
      return { from, to: from + length, type: ('h' + level) as BlockStyle };
    }
    if (node.name === 'ListMark' && node.from === from) {
      const list = node.parent!;
      const marker = list.getChild('Task')?.getChild('TaskMarker');
      const rest = state.sliceDoc(node.to, line.to);
      // Lezer doesn't emit TaskMarker for a checkbox without trailing text.
      const empty = /^\s+\[[ Xx]]\s*$/.test(rest);
      const end = marker?.to ?? (empty ? line.to : node.to);
      const to = end + /^\s*/.exec(state.sliceDoc(end, line.to))![0].length;
      const ordered = list.parent?.name === 'OrderedList';
      return { from, to, type: marker || empty ? 'todo' : ordered ? 'number' : 'bullet' };
    }
    if (!node.parent) break;
    node = node.parent;
  }
  return { from: start, to: from, type: quote ? 'quote' : 'paragraph' };
}

export function currentBlock(state: EditorState) {
  return lineStyle(state, state.doc.lineAt(state.selection.main.from))?.type ?? null;
}

export function changeBlock(view: EditorView, style: BlockStyle) {
  const { state } = view;
  const { from, to, anchor, head } = state.selection.main;
  const first = state.doc.lineAt(from);
  // A drag ending at column zero excludes that last line.
  const last = state.doc.lineAt(Math.max(from, to - 1));
  const prefixes: BlockPrefix[] = [];
  for (let i = first.number; i <= last.number; i++) {
    const line = state.doc.line(i);
    if (!line.text.trim() && first.number !== last.number) continue;
    const prefix = lineStyle(state, line);
    if (!prefix) continue;
    prefixes.push(prefix);
    if (prefix.underline) i = prefix.underline.number;
  }

  const target = prefixes.every((prefix) => prefix.type === style) ? 'paragraph' : style;
  const changes: ChangeSpec[] = [];
  let number = 1;
  for (const prefix of prefixes) {
    if (target === 'todo' && prefix.type === 'todo') continue;
    const quoted =
      target === 'quote' &&
      state.sliceDoc(state.doc.lineAt(prefix.from).from, prefix.from).includes('>');
    const insert = target === 'number' ? number++ + '. ' : quoted ? '' : blockPrefixes[target];
    changes.push({ from: prefix.from, insert, to: prefix.to });
    if (prefix.underline) {
      changes.push({ from: prefix.underline.from - 1, to: prefix.underline.to });
    }
  }
  if (!changes.length) return;

  const changeSet = state.changes(changes);
  view.dispatch({
    annotations: isolateHistory.of('full'),
    changes: changeSet,
    scrollIntoView: true,
    selection: { anchor: changeSet.mapPos(anchor, 1), head: changeSet.mapPos(head, 1) },
    userEvent: 'input.format',
  });
  view.focus();
}
