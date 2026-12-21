import { history, redo, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';

import { changeBlock, currentBlock } from './blockFormatting';
import {
  clearFormatting,
  formatSelection,
  insertBlock,
  selectedMarks,
  shortcut,
} from './formatting';

const editors: EditorView[] = [];
function edit(doc: string, anchor = 0, head = anchor) {
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [markdown({ base: markdownLanguage }), history()],
      selection: { anchor, head },
    }),
  });
  editors.push(view);
  return view;
}
afterEach(() => {
  for (const view of editors.splice(0)) view.destroy();
});

describe('Markdown writing controls', () => {
  it.each([
    ['- [ ]', 'bullet', '- '],
    ['- [ ]', 'todo', ''],
    ['- [x]', 'todo', ''],
    ['1. [x] done', 'todo', 'done'],
    ['> - [ ] item', 'todo', '> item'],
    ['> 2. [x] item', 'bullet', '> - item'],
    ['> - [ ] item', 'quote', '> item'],
  ] as const)('treats %s as a single task when choosing %s', (doc, style, expected) => {
    const view = edit(doc, doc.length);
    expect(currentBlock(view.state)).toBe('todo');
    changeBlock(view, style);
    expect(view.state.doc.toString()).toBe(expected);
    undo(view);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it.each([
    ['#### Deep', 'Deep', 'paragraph'],
    ['###### Details', 'Details', 'paragraph'],
    ['| A | B |', 'A', 'bullet'],
    ['A | B\n--- | ---\nitem | 2', 'item', 'number'],
    ['```md\n## code\n```', 'code', 'h2'],
    ['    ## code', 'code', 'h2'],
  ] as const)('does not restyle protected lines in %s', (doc, word, style) => {
    const view = edit(doc, doc.indexOf(word));
    expect(currentBlock(view.state)).toBeNull();
    changeBlock(view, style);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('only converts eligible lines in a selection containing a fenced sample', () => {
    const doc = 'before\n```\n# example\n```\nafter';
    const view = edit(doc, 0, doc.length);
    changeBlock(view, 'number');
    expect(view.state.doc.toString()).toBe('1. before\n```\n# example\n```\n2. after');
  });

  it.each(['underline', 'highlight'] as const)('toggles and clears multiline %s', (mark) => {
    const text = 'one\ntwo';
    const view = edit(text, 0, text.length);
    formatSelection(view, mark);
    expect(selectedMarks(view.state)).toContain(mark);
    formatSelection(view, mark);
    expect(view.state.doc.toString()).toBe(text);
    formatSelection(view, mark);
    const second = view.state.doc.toString().indexOf('two');
    view.dispatch({ selection: { anchor: second } });
    expect(selectedMarks(view.state)).toContain(mark);
    clearFormatting(view);
    expect(view.state.doc.toString()).toBe(text);
  });

  it.each([
    ['$$\nE=mc\n$$', 1],
    ['$$\nE=mc\n$$', 5],
    ['$$\nE=mc\n$$', 9],
    ['$$x$$', 2],
  ] as const)('protects display math in %s at %i', (doc, pos) => {
    const view = edit(doc, pos);
    expect(selectedMarks(view.state)).not.toContain('equation');
    formatSelection(view, 'equation');
    expect(view.state.doc.toString()).toBe(doc);
    clearFormatting(view);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('keeps inline math editable outside display math', () => {
    const view = edit('$$x$$ then $y$', 12, 13);
    expect(selectedMarks(view.state)).toContain('equation');
    formatSelection(view, 'equation');
    expect(view.state.doc.toString()).toBe('$$x$$ then y');
  });

  it.each(['```\nfoo\n```', 'Example: `foo`', '    foo'])('keeps code literal in %s', (doc) => {
    const at = doc.indexOf('foo');
    const view = edit(doc, at, at + 3);
    formatSelection(view, 'bold');
    formatSelection(view, 'bold');
    insertBlock(view, '/table', at, at + 3);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it.each([
    ['**hello world**', 8, 13, '**hello** world'],
    ['**hello world**', 2, 7, 'hello **world**'],
    ['**one two three**', 6, 9, '**one** two **three**'],
    ['**hello** world', 0, 15, '**hello world**'],
    ['**hello** world', 0, 14, '**hello worl**d'],
    ['hello **world**', 0, 13, '**hello world**'],
    ['a  b', 1, 3, 'a  b'],
  ] as const)('preserves unselected text in %s (%i to %i)', (doc, from, to, expected) => {
    const view = edit(doc, from, to);
    formatSelection(view, 'bold');
    expect(view.state.doc.toString()).toBe(expected);
    if (doc !== expected) {
      undo(view);
      expect(view.state.doc.toString()).toBe(doc);
    }
  });

  it.each([
    ['/h1 Quarterly', '/h1', '# Quarterly'],
    ['Hello /h1 plan', '/h1', 'Hello # plan'],
    ['/bullet item', '/bullet', '- item'],
    ['a/dividerb', '/divider', 'a\n---\nb'],
    ['Hello /callout', '/callout', 'Hello \n\n> [!NOTE]\n> '],
    ['/callout Keep', '/callout', '> [!NOTE]\n> Keep'],
    ['/toggle Title', '/toggle', '> [!TOGGLE] Title'],
    ['before\n/toc\nafter', '/toc', 'before\n\n[TOC]\n\nafter'],
    ['before\n\n/toc\n\nafter', '/toc', 'before\n\n[TOC]\n\nafter'],
  ])('keeps surrounding text in place when completing %s', (doc, command, expected) => {
    const from = doc.indexOf(command);
    const view = edit(doc, from);
    insertBlock(view, command, from, from + command.length);
    expect(view.state.doc.toString()).toBe(expected);
  });

  it('uses the existing space after a partially typed slash command', () => {
    const view = edit('/h Quarterly', 2);
    insertBlock(view, '/h1', 0, 2);
    expect(view.state.doc.toString()).toBe('# Quarterly');
    expect(view.state.selection.main.head).toBe(2);
  });

  it.each([
    ['/callout', '> [!NOTE]\n> '],
    ['/tip', '> [!TIP]\n> '],
    ['/warning', '> [!WARNING]\n> '],
    ['/toggle', '> [!TOGGLE] '],
    ['/toc', '[TOC]'],
  ])('isolates %s from the prose on both sides of the cursor', (command, marker) => {
    const view = edit('before after', 6);
    insertBlock(view, command, 6, 6);
    expect(view.state.doc.toString()).toBe('before\n\n' + marker + '\n\n after');
    const beforeCursor = 'before\n\n' + marker + (command === '/toc' ? '\n\n' : '');
    expect(view.state.selection.main.head).toBe(beforeCursor.length);
    undo(view);
    expect(view.state.doc.toString()).toBe('before after');
    redo(view);
    expect(view.state.doc.toString()).toBe('before\n\n' + marker + '\n\n after');
  });

  it('keeps the contents marker separate from text typed immediately after insertion', () => {
    const view = edit('');
    insertBlock(view, '/toc', 0, 0);
    view.dispatch(view.state.replaceSelection('Introduction'));
    expect(view.state.doc.toString()).toBe('[TOC]\n\nIntroduction');
  });

  it('inserts the contents marker before selected text without splitting that text', () => {
    const view = edit('before selected text', 7, 15);
    insertBlock(view, '/toc', 7, 15, 'selected');
    expect(view.state.doc.toString()).toBe('before \n\n[TOC]\n\nselected text');
  });

  it('quotes only the selected lines when inserting a callout inside a paragraph', () => {
    const selected = 'one\ntwo';
    const from = 'before '.length;
    const to = from + selected.length;
    const view = edit('before ' + selected + ' after', from, to);
    insertBlock(view, '/callout', from, to, selected);
    expect(view.state.doc.toString()).toBe('before \n\n> [!NOTE]\n> one\n> two\n\n after');
  });

  it('changes the whole current line and maps the cursor through the new heading', () => {
    const view = edit('Intro\n## Release notes', 12);
    expect(currentBlock(view.state)).toBe('h2');
    changeBlock(view, 'h1');
    expect(view.state.doc.toString()).toBe('Intro\n# Release notes');
    expect(view.state.selection.main.head).toBe(11);
    changeBlock(view, 'paragraph');
    expect(view.state.doc.toString()).toBe('Intro\nRelease notes');
  });

  it('converts each selected line, excludes the trailing line and supports undo', () => {
    const view = edit('first\nsecond\nnext', 0, 13);
    changeBlock(view, 'number');
    expect(view.state.doc.toString()).toBe('1. first\n2. second\nnext');
    changeBlock(view, 'todo');
    expect(view.state.doc.toString()).toBe('- [ ] first\n- [ ] second\nnext');
    undo(view);
    expect(view.state.doc.toString()).toBe('1. first\n2. second\nnext');
    redo(view);
    changeBlock(view, 'todo');
    expect(view.state.doc.toString()).toBe('first\nsecond\nnext');
  });

  it('converts a setext heading without leaving the underline behind', () => {
    const view = edit('Title\n=====\n\nNext', 2);
    changeBlock(view, 'h3');
    expect(view.state.doc.toString()).toBe('### Title\n\nNext');
  });

  it('normalizes a mixed list without resetting completed tasks or indenting blank lines', () => {
    const doc = '- [x] Done\n  - Nested\n\nNext';
    const view = edit(doc, 0, doc.length);
    changeBlock(view, 'todo');
    expect(view.state.doc.toString()).toBe('- [x] Done\n  - [ ] Nested\n\n- [ ] Next');
  });

  it('keeps the selected space outside emphasis so Markdown can render it', () => {
    const view = edit('hello world', 0, 6);
    formatSelection(view, 'bold');
    expect(view.state.doc.toString()).toBe('**hello** world');
    expect(view.state.selection.main.to).toBe(7);
  });

  it('ends bold typing without removing emphasis from the previous word', () => {
    const view = edit('**done**', 6);
    formatSelection(view, 'bold');
    view.dispatch(view.state.replaceSelection(' next'));
    expect(view.state.doc.toString()).toBe('**done** next');
  });

  it('keeps bold when italic is layered on and off', () => {
    const view = edit('**word**', 2, 6);
    formatSelection(view, 'italic');
    expect(view.state.doc.toString()).toBe('***word***');
    expect(selectedMarks(view.state)).toEqual(expect.arrayContaining(['bold', 'italic']));
    formatSelection(view, 'italic');
    expect(view.state.doc.toString()).toBe('**word**');
    clearFormatting(view);
    expect(view.state.doc.toString()).toBe('word');
  });

  it('keeps bold on both words when only one word loses italic', () => {
    const view = edit('***one two***', 7, 10);
    formatSelection(view, 'italic');
    expect(view.state.doc.toString()).toBe('***one* two**');
    expect(selectedMarks(view.state)).toEqual(['bold']);
    undo(view);
    expect(view.state.doc.toString()).toBe('***one two***');
  });

  it.each([
    ['**one *two three* four**', '**one** ***two** three* **four**', ['italic']],
    ['**one [two three](url) four**', '**one** [**two** three](url) **four**', []],
  ] as const)(
    'keeps surrounding styles and link destinations intact in %s',
    (doc, expected, active) => {
      const from = doc.indexOf('three');
      const view = edit(doc, from, from + 'three'.length);
      formatSelection(view, 'bold');
      expect(view.state.doc.toString()).toBe(expected);
      expect(selectedMarks(view.state)).toEqual(active);
      undo(view);
      expect(view.state.doc.toString()).toBe(doc);
    },
  );

  it('joins adjacent bold ranges when a partial change is toggled back on', () => {
    const view = edit('**abc**', 3, 4);
    formatSelection(view, 'bold');
    expect(view.state.doc.toString()).toBe('**a**b**c**');
    formatSelection(view, 'bold');
    expect(view.state.doc.toString()).toBe('**abc**');
  });

  it('checks the selected paragraph when jumping beyond the initial parse', () => {
    const before = 'paragraph\n\n'.repeat(500);
    const doc = before + '**word**';
    const start = doc.indexOf('word');
    const view = edit(doc, start, start + 4);
    expect(selectedMarks(view.state)).toContain('bold');
    formatSelection(view, 'bold');
    expect(view.state.doc.sliceString(before.length)).toBe('word');
  });

  it('protects a code fence after a long document prefix', () => {
    const doc = 'paragraph\n\n'.repeat(500) + '```\n## foo\n```';
    const start = doc.indexOf('foo');
    const view = edit(doc, start, start + 3);
    expect(currentBlock(view.state)).toBeNull();
    formatSelection(view, 'bold');
    insertBlock(view, '/table', start, start + 3);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('inserts standalone Markdown blocks without joining surrounding prose', () => {
    const view = edit('before after', 6);
    insertBlock(view, '/code', 6, 6);
    expect(view.state.doc.toString()).toBe('before\n\n```\n\n```\n\n after');
    expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe('');
  });

  it('expands writing shortcuts only at the start of a block', () => {
    expect(shortcut('[', ']')).toBe('- [ ] ');
    expect(shortcut('  a.', ' ')).toBe('  1. ');
    expect(shortcut('i.', ' ')).toBe('1. ');
    expect(shortcut('"', ' ')).toBe('> ');
    expect(shortcut('>', ' ')).toBe('> [!TOGGLE] ');
    expect(shortcut('text [', ']')).toBeUndefined();
  });
  it('wraps and unwraps selected text without losing the selection', () => {
    const view = new EditorView({
      state: EditorState.create({ doc: 'abc', selection: { anchor: 0, head: 3 } }),
    });
    try {
      formatSelection(view, 'bold');
      expect(view.state.doc.toString()).toBe('**abc**');
      formatSelection(view, 'bold');
      expect(view.state.doc.toString()).toBe('abc');
      insertBlock(view, '/code', 0, 3);
      expect(view.state.doc.toString()).toBe('```\n\n```');
      expect(view.state.selection.main.from).toBe(4);
    } finally {
      view.destroy();
    }
  });
});
