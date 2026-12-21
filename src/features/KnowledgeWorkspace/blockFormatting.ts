import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { type ChangeSpec, type EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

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

function lineStyle(text: string): { length: number; type: BlockStyle } {
  const prefix = /^(?:#{1,6}(?:\s+|$)|[*+-]\s+\[[ Xx]]\s+|[*+-]\s+|\d+[).]\s+|>\s?)/.exec(
    text,
  )?.[0];
  if (!prefix) return { length: 0, type: 'paragraph' };
  let type: BlockStyle = 'bullet';
  if (prefix.startsWith('#')) {
    const level = prefix.trim().length;
    type = level <= 3 ? (('h' + level) as BlockStyle) : 'paragraph';
  } else if (prefix.startsWith('>')) type = 'quote';
  else if (prefix.includes('[')) type = 'todo';
  else if (/^\d/.test(prefix)) type = 'number';
  return { length: prefix.length, type };
}

function setextHeading(state: EditorState, pos: number) {
  let node = syntaxTree(state).resolve(pos, 1);
  while (node.parent && !node.name.startsWith('SetextHeading')) node = node.parent;
  return node.name.startsWith('SetextHeading') ? node : null;
}

export function currentBlock(state: EditorState): BlockStyle {
  const line = state.doc.lineAt(state.selection.main.from);
  const heading = setextHeading(state, line.from);
  if (heading) return heading.name === 'SetextHeading1' ? 'h1' : 'h2';
  return lineStyle(line.text.trimStart()).type;
}

export function changeBlock(view: EditorView, style: BlockStyle) {
  const { state } = view;
  const { from, to, anchor, head } = state.selection.main;
  const first = state.doc.lineAt(setextHeading(state, from)?.from ?? from);
  // A drag ending at column zero excludes that last line.
  const last = state.doc.lineAt(Math.max(from, to - 1));
  const lines = [];
  for (let i = first.number; i <= last.number; i++) {
    const line = state.doc.line(i);
    const content = line.text.trimStart();
    if (!content && first.number !== last.number) continue;
    const heading = setextHeading(state, line.from);
    const prefix = lineStyle(content);
    if (heading) prefix.type = heading.name === 'SetextHeading1' ? 'h1' : 'h2';
    lines.push({ heading, prefix, start: line.to - content.length });
    if (heading) i = state.doc.lineAt(heading.to).number;
  }
  const target = lines.every(({ prefix }) => prefix.type === style) ? 'paragraph' : style;
  const changes: ChangeSpec[] = [];
  let number = 1;
  for (const { heading, prefix, start } of lines) {
    if (target === 'todo' && prefix.type === 'todo') continue;
    const insert = target === 'number' ? number++ + '. ' : blockPrefixes[target];
    changes.push({ from: start, insert, to: start + prefix.length });
    if (heading) {
      const underline = state.doc.lineAt(heading.to);
      changes.push({ from: underline.from - 1, to: underline.to });
    }
  }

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
