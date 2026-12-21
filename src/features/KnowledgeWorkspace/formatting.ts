import { indentWithTab, isolateHistory } from '@codemirror/commands';
import { foldGutter, foldService, syntaxTree } from '@codemirror/language';
import { type EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';

import { blockPrefixes } from './blockFormatting';
import { linkLabelRange, selectionTree } from './markdownSyntax';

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

export function inCode(state: EditorState, from: number, to = from) {
  const tree = selectionTree(state);
  // Keep the text literal if the parser hasn't reached the selection yet.
  if (!tree) return true;
  let found = false;
  tree.iterate({
    enter(node) {
      if (found) return false;
      if (node.name === 'InlineCode') {
        found = node.from < to && from < node.to;
      } else if (node.name === 'FencedCode' || node.name === 'CodeBlock') {
        found = from === to || (node.from < to && from < node.to);
        return false;
      }
    },
    from,
    to,
  });
  return found;
}

const syntaxMarks: Record<string, Mark> = {
  Emphasis: 'italic',
  InlineCode: 'code',
  Strikethrough: 'strike',
  StrongEmphasis: 'bold',
};

type InlineRange = ReturnType<typeof linkLabelRange>;

interface Wrapper extends InlineRange {
  mark: Mark;
}

interface InlineRanges {
  displayMath: { from: number; to: number }[];
  html: Map<number, Wrapper>;
  tree: ReturnType<typeof syntaxTree>;
}

// CodeMirror parses HTML tags individually and doesn't pair math fences.
// Reuse the pairs while moving the cursor, and refresh them as the parser advances.
const rangesByDocument = new WeakMap<EditorState['doc'], InlineRanges>();

export function inlineRanges(state: EditorState): InlineRanges {
  const tree = selectionTree(state) ?? syntaxTree(state);
  const cached = rangesByDocument.get(state.doc);
  if (cached?.tree === tree) return cached;
  const html = new Map<number, Wrapper>();
  const opened = { highlight: [] as number[], underline: [] as number[] };
  const displayMath: InlineRanges['displayMath'] = [];
  let mathStart: number | undefined;
  const text = state.doc.toString();
  for (const match of text.matchAll(/<\/?(?:u|mark)>|\${2,}/g)) {
    const start = match.index;
    const token = match[0];
    const end = start + token.length;
    if (token.startsWith('$')) {
      if (text[start - 1] === '\\' || inCode(state, start + 1)) continue;
      if (mathStart === undefined) mathStart = start;
      else {
        displayMath.push({ from: mathStart, to: end });
        mathStart = undefined;
      }
      continue;
    }
    // Stay in the Markdown tree. resolveInner enters the embedded HTML parser.
    const node = tree.resolve(start + 1);
    if (node.name !== 'HTMLTag' || node.from !== start || node.to !== end) continue;
    const mark = token.includes('mark') ? 'highlight' : 'underline';
    if (!token.startsWith('</')) opened[mark].push(start);
    else {
      const open = opened[mark].pop();
      if (open !== undefined) {
        html.set(open, { end, from: open + marks[mark][0].length, mark, start: open, to: start });
      }
    }
  }
  if (mathStart !== undefined) displayMath.push({ from: mathStart, to: mathStart + 2 });
  const ranges = { displayMath, html, tree };
  rangesByDocument.set(state.doc, ranges);
  return ranges;
}

export function inDisplayMath(state: EditorState, from: number, to = from) {
  return inlineRanges(state).displayMath.some((range) =>
    from === to ? range.from <= from && from <= range.to : range.from < to && from < range.to,
  );
}

// Use the parser's delimiter boundaries: an asterisk inside **bold** isn't italic.
function wrappers(state: EditorState) {
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from);
  const last = state.doc.lineAt(to);
  const result: Wrapper[] = [];
  const ranges = inlineRanges(state);
  const touches = (start: number, end: number) =>
    from === to ? start < from && from < end : start <= to && from <= end;
  for (const span of ranges.html.values()) {
    if (touches(span.start, span.end)) result.push(span);
  }
  ranges.tree.iterate({
    enter: ({ name, node, from: start, to: end }) => {
      const mark = syntaxMarks[name];
      if (mark && node.firstChild && node.lastChild && touches(start, end)) {
        result.push({ end, from: node.firstChild.to, mark, start, to: node.lastChild.from });
      }
    },
    from,
    to,
  });
  for (let i = first.number; i <= last.number; i++) {
    const line = state.doc.line(i);
    for (const match of line.text.matchAll(/(?<![$\\])\$[^\n$]+\$(?!\$)/g)) {
      const start = line.from + match.index;
      const end = start + match[0].length;
      if (
        start >= to ||
        from >= end ||
        inCode(state, start + 1) ||
        inDisplayMath(state, start, end)
      )
        continue;
      result.push({ end, from: start + 1, mark: 'equation', start, to: end - 1 });
    }
  }
  // Empty pairs and selections outside CodeMirror's parsed range have no nodes.
  if (!result.length && (from === to || ranges.tree.length === 0) && !inCode(state, from, to)) {
    for (const mark of Object.keys(marks) as Mark[]) {
      const [left, right] = marks[mark];
      if (mark === 'equation' && (from === to || inDisplayMath(state, from, to))) continue;
      if (
        from >= left.length &&
        state.sliceDoc(from - left.length, from) === left &&
        state.sliceDoc(to, to + right.length) === right
      ) {
        result.push({ end: to + right.length, from, mark, start: from - left.length, to });
        break;
      }
    }
  }
  return result;
}

function active(span: Wrapper, from: number, to: number) {
  // Redo can restore a selection that includes only part of nested delimiters.
  return (
    (span.from <= from && to <= span.to) ||
    (span.start <= from && from <= span.from && span.to <= to && to <= span.end)
  );
}

export function selectedMarks(state: EditorState) {
  const { from, to } = state.selection.main;
  return wrappers(state)
    .filter((span) => active(span, from, to))
    .map((span) => span.mark);
}

function delimiterChanges(spans: Wrapper[]) {
  return spans.flatMap(({ start, from, to, end }) => [
    { from: start, to: from },
    { from: to, to: end },
  ]);
}

export function clearFormatting(view: EditorView) {
  const { from, to } = view.state.selection.main;
  const spans = wrappers(view.state).filter(
    (span) => active(span, from, to) || (from <= span.start && span.end <= to),
  );
  if (spans.length) {
    view.dispatch({
      annotations: isolateHistory.of('full'),
      changes: delimiterChanges(spans),
      scrollIntoView: true,
      userEvent: 'input.format',
    });
  }
  view.focus();
}

// Split the mark at nested styles and link labels so delimiters never cross.
function unmark(state: EditorState, span: Wrapper, spans: Wrapper[]) {
  const { from, to } = state.selection.main;
  if (from === to || (from <= span.from && to >= span.to)) return delimiterChanges([span]);

  const nested: InlineRange[] = [...spans];
  inlineRanges(state).tree.iterate({
    enter({ name, node }) {
      if (name === 'Link') nested.push(linkLabelRange(node));
    },
    from,
    to,
  });
  const [open, close] = marks[span.mark];
  const keep = (start: number, end: number) => {
    const text = state.sliceDoc(start, end);
    const body = text.trim();
    return body ? text.replace(body, () => open + body + close) : text;
  };
  let left = span.from;
  let right = span.to;
  let prefix = '';
  let suffix = '';
  for (const inner of nested.sort((a, b) => a.start - b.start)) {
    if (inner.start < span.from || inner.end > span.to) continue;
    if (inner.from <= from && from <= inner.to) {
      prefix += keep(left, inner.start) + state.sliceDoc(inner.start, inner.from);
      left = inner.from;
    }
    if (inner.from <= to && to <= inner.to) {
      suffix = state.sliceDoc(inner.to, inner.end) + keep(inner.end, right) + suffix;
      right = inner.to;
    }
  }
  return [
    { from: span.start, insert: prefix + keep(left, from), to: from },
    { from: to, insert: keep(to, right) + suffix, to: span.end },
  ];
}

function applyMark(state: EditorState, mark: Mark, matching: Wrapper[]) {
  const { from, to } = state.selection.main;
  const [left, right] = marks[mark];
  // Merging a mixed selection must not duplicate delimiters already in the selection.
  const start = matching.reduce((pos, span) => Math.min(pos, span.start), from);
  const end = matching.reduce((pos, span) => Math.max(pos, span.end), to);
  const strip = state.changes(delimiterChanges(matching));
  const plain = strip.apply(state.doc).sliceString(start, strip.mapPos(end));
  const text = mark === 'code' ? plain : plain.trim();
  const lead = plain.indexOf(text);
  const insert = plain.slice(0, lead) + left + text + right + plain.slice(lead + text.length);
  return {
    changes: { from: start, insert, to: end },
    selection: {
      anchor: Math.max(strip.mapPos(from), start + lead) + left.length,
      head: Math.min(strip.mapPos(to), start + lead + text.length) + left.length,
    },
  };
}

export function formatSelection(view: EditorView, mark: Mark) {
  const { state } = view;
  const { from, to } = state.selection.main;
  if (from !== to && !state.sliceDoc(from, to).trim()) return true;
  if (mark === 'equation' && inDisplayMath(state, from, to)) return true;
  const spans = wrappers(state);
  const matching = spans.filter((span) => span.mark === mark);
  const current = matching.find((span) => active(span, from, to));
  if (inCode(state, from, to) && current?.mark !== 'code') return true;

  if (current && from === to && to === current.to && current.from < current.to) {
    view.dispatch({ scrollIntoView: true, selection: { anchor: current.end } });
  } else {
    view.dispatch({
      ...(current ? { changes: unmark(state, current, spans) } : applyMark(state, mark, matching)),
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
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
  '/toc': '[TOC]\n\n',
  '/todo': blockPrefixes.todo,
  '/toggle': '> [!TOGGLE] ',
  '/warning': '> [!WARNING]\n> ',
};

// A single line break can still join a contents marker or a quote to nearby prose.
function paragraphGap(state: EditorState, pos: number, side: -1 | 1) {
  const line = state.doc.lineAt(pos);
  if (pos !== (side === -1 ? line.from : line.to)) return '\n\n';
  const adjacent = line.number + side;
  if (adjacent < 1 || adjacent > state.doc.lines) return '';
  return state.doc.line(adjacent).text.trim() ? '\n' : '';
}

export function insertBlock(
  view: EditorView,
  command: string,
  from: number,
  to: number,
  selected = '',
) {
  const { state } = view;
  if (inCode(state, from, to)) return;
  const [prefix, suffix = ''] = blocks[command].split('|cursor|');
  const completing = from < to && !selected;
  const atStart = from === state.doc.lineAt(from).from;
  const atEnd = to === state.doc.lineAt(to).to;
  let before = prefix + (prefix.startsWith('> ') ? selected.replaceAll('\n', '\n> ') : selected);
  let after = suffix;
  let end = to;
  if (command === '/toc') {
    // Keep [TOC] in its own paragraph, before any selected text.
    if (selected) end = from;
    before = paragraphGap(state, from, -1) + prefix;
    const next = state.sliceDoc(end, end + 2);
    if (next.startsWith('\n')) end += next === '\n\n' ? 2 : 1;
  } else if (prefix.startsWith('> [!')) {
    before = paragraphGap(state, from, -1) + before;
    // At the start of a line, "/callout Keep" uses Keep as the note body.
    const useLineText = completing && atStart && !atEnd;
    if (!useLineText) after = paragraphGap(state, to, 1);
  } else if (['/code', '/math', '/table'].includes(command)) {
    if (!atStart) before = '\n\n' + before;
    if (!atEnd) after += '\n\n';
  }
  if (completing && !after && prefix.endsWith(' ') && state.sliceDoc(to, to + 1) === ' ') end++;

  view.dispatch({
    annotations: isolateHistory.of('full'),
    changes: { from, insert: before + after, to: end },
    scrollIntoView: true,
    selection: { anchor: from + before.length },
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
