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
