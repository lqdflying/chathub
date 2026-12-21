import { indentWithTab } from '@codemirror/commands';
import { foldGutter, foldService, syntaxTree } from '@codemirror/language';
import { type EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';

export const marks = {
  bold: ['**', '**', 'Mod-b'],
  code: ['`', '`', 'Mod-e'],
  equation: ['$', '$', 'Mod-Shift-e'],
  highlight: ['<mark>', '</mark>', 'Mod-Shift-h'],
  italic: ['*', '*', 'Mod-i'],
  strike: ['~~', '~~', 'Mod-Shift-s'],
  underline: ['<u>', '</u>', 'Mod-u'],
} as const;

export type Mark = keyof typeof marks;

export function formatSelection(view: EditorView, mark: Mark) {
  const [left, right] = marks[mark];
  const { state } = view;
  const { from, to } = state.selection.main;
  const text = state.sliceDoc(from, to);
  const wrapped =
    from >= left.length &&
    state.sliceDoc(from - left.length, from) === left &&
    state.sliceDoc(to, to + right.length) === right;
  const start = wrapped ? from - left.length : from;
  const anchor = wrapped ? start : start + left.length;
  view.dispatch({
    changes: {
      from: start,
      insert: wrapped ? text : left + text + right,
      to: wrapped ? to + right.length : to,
    },
    selection: { anchor, head: anchor + text.length },
    userEvent: 'input.format',
  });
  view.focus();
  return true;
}

export const blocks: Record<string, string> = {
  '/bullet': '- ',
  '/callout': '> [!NOTE]\n> ',
  '/code': '```\n|cursor|\n```',
  '/divider': '\n---\n',
  '/h1': '# ',
  '/h2': '## ',
  '/h3': '### ',
  '/link': '[[',
  '/list': '- ',
  '/math': '$$\n|cursor|\n$$',
  '/number': '1. ',
  '/quote': '> ',
  '/table': '| A | B |\n| --- | --- |\n| |cursor| |   |',
  '/tip': '> [!TIP]\n> ',
  '/toc': '[TOC]\n',
  '/todo': '- [ ] ',
  '/toggle': '> [!TOGGLE] ',
  '/warning': '> [!WARNING]\n> ',
};

export function insertBlock(
  view: EditorView,
  command: string,
  from: number,
  to: number,
  selected = '',
) {
  const [before, after = ''] = blocks[command].split('|cursor|');
  view.dispatch({
    changes: { from, insert: before + selected + after, to },
    selection: { anchor: from + before.length + selected.length },
    userEvent: 'input.complete',
  });
}

const listPrefixes: Record<string, string> = {
  '"': '> ',
  '1.': '1. ',
  '>': '> [!TOGGLE] ',
  '[]': '- [ ] ',
  'a.': '1. ',
  'i.': '1. ',
};

export function shortcut(prefix: string, typed: string) {
  const indent = prefix.match(/^\s*/)?.[0] ?? '';
  const marker = prefix.slice(indent.length);
  if (typed === ']' && marker === '[') return indent + '- [ ] ';
  if (typed === ' ' && Object.hasOwn(listPrefixes, marker)) return indent + listPrefixes[marker];
}

export function inCode(state: EditorState, position: number) {
  let node = syntaxTree(state).resolveInner(position, -1);
  for (;;) {
    if (['FencedCode', 'CodeBlock', 'InlineCode'].includes(node.name)) return true;
    if (!node.parent) return false;
    node = node.parent;
  }
}

const liveInput = EditorView.inputHandler.of((view, from, to, typed) => {
  if (view.composing || from !== to || typed.length !== 1 || inCode(view.state, from)) return false;
  const line = view.state.doc.lineAt(from);
  const prefix = view.state.sliceDoc(line.from, from);
  if (typed === '~' && /(?:^|\s)~[^\n~]+$/.test(prefix)) {
    const start = line.from + prefix.lastIndexOf('~');
    view.dispatch({
      changes: { from: start, insert: '~' + view.state.sliceDoc(start, from) + '~~', to },
      selection: { anchor: from + 3 },
      userEvent: 'input.type',
    });
    return true;
  }
  const insert = shortcut(prefix, typed);
  if (!insert) return false;
  view.dispatch({
    changes: { from: line.from, insert, to },
    selection: { anchor: line.from + insert.length },
    userEvent: 'input.type',
  });
  return true;
});

const toggleFold = foldService.of((state, start, end) => {
  const line = state.doc.lineAt(start);
  if (!/^> \[!toggle]/i.test(line.text) || inCode(state, end)) return null;
  let to = end;
  for (let i = line.number + 1; i <= state.doc.lines; i++) {
    const next = state.doc.line(i);
    if (!next.text.startsWith('>') || /^> \[!toggle]/i.test(next.text)) break;
    to = next.to;
  }
  return to > end ? { from: end, to } : null;
});

export const liveFormatting = [
  liveInput,
  toggleFold,
  foldGutter(),
  Prec.highest(
    keymap.of([
      {
        key: 'Enter',
        run: (view) => {
          const { state } = view;
          const line = state.doc.lineAt(state.selection.main.from);
          if (
            !state.selection.main.empty ||
            !/^\s*[*+-] \[[ Xx]]\s*$/.test(line.text) ||
            inCode(state, line.to)
          )
            return false;
          view.dispatch({
            changes: { from: line.from, insert: '', to: line.to },
            userEvent: 'input',
          });
          return true;
        },
      },
      ...Object.entries(marks).map(([mark, binding]) => ({
        key: binding[2],
        run: (view: EditorView) => formatSelection(view, mark as Mark),
      })),
      indentWithTab,
    ]),
  ),
];
