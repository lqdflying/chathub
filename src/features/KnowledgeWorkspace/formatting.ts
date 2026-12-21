import { indentWithTab, isolateHistory } from '@codemirror/commands';
import { foldGutter, foldService, syntaxTree } from '@codemirror/language';
import { type ChangeSpec, type EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';

import { blockPrefixes } from './blockFormatting';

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

export function inCode(state: EditorState, position: number) {
  let node = syntaxTree(state).resolveInner(position, -1);
  for (;;) {
    if (['FencedCode', 'CodeBlock', 'InlineCode'].includes(node.name)) return true;
    if (!node.parent) return false;
    node = node.parent;
  }
}

const syntaxMarks: Record<string, Mark> = {
  Emphasis: 'italic',
  InlineCode: 'code',
  Strikethrough: 'strike',
  StrongEmphasis: 'bold',
};

interface Wrapper {
  end: number;
  from: number;
  mark: Mark;
  start: number;
  to: number;
}

// Use the parser's delimiter boundaries: an asterisk inside **bold** isn't italic.
function wrappers(state: EditorState, includeSelected = false) {
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from);
  const last = state.doc.lineAt(to);
  const result: Wrapper[] = [];
  const add = (mark: Mark, start: number, left: number, right: number, end: number) => {
    const inside = left <= from && to <= right;
    // Redo can restore a selection that includes only part of nested delimiters.
    const includesBody = start <= from && from <= left && right <= to && to <= end;
    if (inside || includesBody || (includeSelected && from <= start && to >= end)) {
      result.push({ end, from: left, mark, start, to: right });
    }
  };
  syntaxTree(state).iterate({
    enter: ({ name, node, from: start, to: end }) => {
      const mark = syntaxMarks[name];
      if (mark && node.firstChild && node.lastChild) {
        add(mark, start, node.firstChild.to, node.lastChild.from, end);
      }
      if (name === 'HTMLTag') {
        const tag = state.sliceDoc(start, end);
        if (tag !== '<u>' && tag !== '<mark>') return;
        const close = '</' + tag.slice(1);
        const rest = state.sliceDoc(end, state.doc.lineAt(end).to);
        const offset = rest.indexOf(close);
        if (offset >= 0)
          add(
            tag === '<u>' ? 'underline' : 'highlight',
            start,
            end,
            end + offset,
            end + offset + close.length,
          );
      }
    },
    from: first.from,
    to: includeSelected ? last.to : first.to,
  });
  if (first.number === last.number) {
    for (const match of first.text.matchAll(/(?<![$\\])\$([^\n$]*)\$(?!\$)/g)) {
      const start = first.from + match.index;
      const end = start + match[0].length;
      if (!inCode(state, start + 1)) add('equation', start, start + 1, end - 1, end);
    }
  }
  // Empty pairs and selections outside CodeMirror's parsed range have no nodes.
  if (!result.length && (from === to || syntaxTree(state).length === 0)) {
    for (const mark of Object.keys(marks) as Mark[]) {
      const [left, right] = marks[mark];
      if (
        from >= left.length &&
        state.sliceDoc(from - left.length, from) === left &&
        state.sliceDoc(to, to + right.length) === right
      ) {
        add(mark, from - left.length, from, to, to + right.length);
        break;
      }
    }
  }
  return result;
}

export const selectedMarks = (state: EditorState) => wrappers(state).map(({ mark }) => mark);

function removeWrappers(view: EditorView, spans: Wrapper[]) {
  const changes: ChangeSpec[] = [];
  for (const { start, from, to, end } of spans) {
    changes.push({ from: start, to: from }, { from: to, to: end });
  }
  if (!changes.length) return;
  view.dispatch({
    annotations: isolateHistory.of('full'),
    changes,
    scrollIntoView: true,
    userEvent: 'input.format',
  });
}

export function clearFormatting(view: EditorView) {
  removeWrappers(view, wrappers(view.state, true));
  view.focus();
}

export function formatSelection(view: EditorView, mark: Mark) {
  const { state } = view;
  const active = wrappers(state).find((span) => span.mark === mark);
  const { from, to } = state.selection.main;
  if (active && from === to && to === active.to && active.from < active.to) {
    view.dispatch({ scrollIntoView: true, selection: { anchor: active.end } });
  } else if (active) {
    removeWrappers(view, [active]);
  } else {
    const [left, right] = marks[mark];
    const selection = state.sliceDoc(from, to);
    const text = mark === 'code' ? selection : selection.trim();
    const start = from + selection.indexOf(text);
    view.dispatch({
      annotations: isolateHistory.of('full'),
      changes: { from: start, insert: left + text + right, to: start + text.length },
      scrollIntoView: true,
      selection: { anchor: start + left.length, head: start + left.length + text.length },
      userEvent: 'input.format',
    });
  }
  view.focus();
  return true;
}

export const blocks: Record<string, string> = {
  '/bullet': blockPrefixes.bullet,
  '/callout': '> [!NOTE]\n> ',
  '/code': '```\n|cursor|\n```',
  '/divider': '\n---\n',
  '/h1': blockPrefixes.h1,
  '/h2': blockPrefixes.h2,
  '/h3': blockPrefixes.h3,
  '/link': '[[',
  '/list': blockPrefixes.bullet,
  '/math': '$$\n|cursor|\n$$',
  '/number': blockPrefixes.number,
  '/quote': blockPrefixes.quote,
  '/table': '| A | B |\n| --- | --- |\n| |cursor| |   |',
  '/tip': '> [!TIP]\n> ',
  '/toc': '[TOC]\n',
  '/todo': blockPrefixes.todo,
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
  const { state } = view;
  const [before, after = ''] = blocks[command].split('|cursor|');
  const block = command !== '/link';
  const lead = block && from > state.doc.lineAt(from).from ? '\n\n' : '';
  const tail = block && to < state.doc.lineAt(to).to ? '\n\n' : '';
  const content = before.startsWith('> ') ? selected.replaceAll('\n', '\n> ') : selected;
  view.dispatch({
    annotations: isolateHistory.of('full'),
    changes: { from, insert: lead + before + content + after + tail, to },
    scrollIntoView: true,
    selection: { anchor: from + lead.length + before.length + content.length },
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

export const formattingKeymap = Prec.highest(
  keymap.of(
    Object.entries(marks).map(([mark, binding]) => ({
      key: binding[2],
      run: (view) => formatSelection(view, mark as Mark),
    })),
  ),
);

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
      indentWithTab,
    ]),
  ),
];
