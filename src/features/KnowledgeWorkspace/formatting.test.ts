import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import { formatSelection, insertBlock, shortcut } from './formatting';

describe('Markdown writing controls', () => {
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
