import type { EditorView } from '@codemirror/view';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from 'antd';
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { attachmentMarkdown } from '@/tools/knowledge/model';

import Editor from './Editor';
import MarkdownPreview, { PageFiles } from './MarkdownPreview';

vi.stubGlobal('React', React);
vi.mock('@/components/HtmlPreview', () => ({ HtmlPreviewAction: () => null }));
vi.mock('@/store/user', () => ({ useUserStore: () => ({}) }));
vi.mock('@/store/user/selectors', () => ({ userGeneralSettingsSelectors: { config: vi.fn() } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

afterEach(cleanup);

const report = { fileType: 'application/pdf', id: 'file_1', name: 'Report.pdf', size: 2048 };
const markdown = [
  '## Attachment verification',
  '',
  'Page marker.',
  '',
  '```yaml',
  'check:',
  '  enabled: true',
  '```',
  '',
  '| Name | Value |',
  '| --- | --- |',
  '| Alpha | 1 |',
  '',
  attachmentMarkdown(report),
].join('\n');

const openEditor = (value: string) => {
  const onChange = vi.fn();
  let view!: EditorView;
  const props = {
    onAttach: vi.fn(),
    onChange,
    onFiles: vi.fn(),
    onInlineFilesChange: vi.fn(),
    onReady: (editor: EditorView | null) => {
      if (editor) view = editor;
    },
    pages: [],
    value,
  };
  const result = render(<Editor {...props} live />, { wrapper: App });
  return { ...result, onChange, props, view };
};

it('renders chat code and tables before focus and restores the exact source on mode change', async () => {
  const { container, onChange, props, rerender, view } = openEditor(markdown);
  expect(await screen.findByRole('cell', { name: 'Alpha' })).toBeTruthy();
  expect(container.querySelector('.cm-content')?.textContent).not.toContain('## ');
  expect(container.querySelector('[data-code-type=highlighter]')?.textContent).toContain('YAML');
  expect(container.querySelector('.cm-content')?.textContent).not.toContain('```');
  expect(screen.getByRole('link', { name: 'Report.pdf' }).getAttribute('href')).toBe(
    '/webapi/knowledge/file_1',
  );
  expect(screen.getByRole('toolbar', { name: /copyAsMarkdown/ })).toBeTruthy();
  rerender(<Editor {...props} live={false} />);
  await waitFor(() => expect(container.querySelector('.kb-block')).toBeNull());
  expect(container.textContent).toContain('```yaml');
  expect(view.state.doc.toString()).toBe(markdown);
  expect(onChange).not.toHaveBeenCalled();
});

it('reveals only the active block at its position after a preceding edit', async () => {
  const { view, container } = openEditor(markdown);
  await screen.findByRole('table');
  act(() => view.dispatch({ changes: { from: 0, insert: 'Introduction\n\n' } }));
  fireEvent.click(screen.getAllByRole('button', { name: 'edit' })[0]);
  expect(container.querySelector('.kb-FencedCode')?.textContent).toBe('```yaml');
  expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe('check:');
  expect(screen.getByRole('table')).toBeTruthy();
  act(() => view.dispatch({ selection: { anchor: 0 } }));
  await waitFor(() => expect(container.querySelector('[data-code-type=highlighter]')).toBeTruthy());
  expect(view.state.doc.toString()).toBe('Introduction\n\n' + markdown);
});

it.each(['=====', '-----'])('edits the clicked setext heading with underline %s', async (line) => {
  const source = `Intro\n\nTitle\n${line}`;
  const { container, view, onChange } = openEditor(source);
  const heading = await screen.findByRole('heading', { name: 'Title' });

  fireEvent.click(heading);
  expect(container.querySelector('.kb-block')).toBeNull();
  expect(container.querySelector('.cm-content')?.textContent).toContain(line);
  expect(view.state.selection.main.head).toBe(source.indexOf('Title'));
  expect(view.state.doc.toString()).toBe(source);
  expect(onChange).not.toHaveBeenCalled();
});

it('opens the Mermaid fence at its first body line when clicking the preview', async () => {
  const source = 'Intro\n\n```mermaid\ngraph TD; A-->B;\n```';
  const { container, view, onChange } = openEditor(source);
  const diagram = await screen.findByText('Mermaid');

  fireEvent.click(diagram);
  expect(container.querySelector('.kb-FencedCode')?.textContent).toBe('```mermaid');
  expect(view.state.selection.main.head).toBe(source.indexOf('graph TD'));
  expect(view.state.doc.toString()).toBe(source);
  expect(onChange).not.toHaveBeenCalled();
});

it('copies a table without opening its Markdown until a cell is clicked', async () => {
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
  try {
    const { view } = openEditor(markdown);
    const toolbar = await screen.findByRole('toolbar', { name: /copyAsMarkdown/ });
    fireEvent.click(within(toolbar).getAllByRole('button')[0]);
    expect(write).toHaveBeenCalledWith(expect.stringContaining('Alpha'));
    expect(view.state.selection.main.head).toBe(0);
    fireEvent.click(screen.getByRole('cell', { name: 'Alpha' }));
    expect(view.state.selection.main.head).toBe(markdown.indexOf('| Name'));
  } finally {
    write.mockRestore();
  }
});

it('keeps file controls in Read without interpreting code samples as attachments', async () => {
  const { container } = render(
    <PageFiles.Provider value={[report]}>
      <MarkdownPreview>
        {markdown +
          '\n\n```html\n<script>bad()</script>\n```\n\n`[example](/webapi/knowledge/file_2)`'}
      </MarkdownPreview>
    </PageFiles.Provider>,
  );
  expect(await screen.findByText('2 KB')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'download' }).getAttribute('download')).toBe(
    'Report.pdf',
  );
  expect(container.querySelectorAll('.kb-file')).toHaveLength(1);
  expect(container.querySelector('iframe,script')).toBeNull();
});

it('stops reporting an inline card when the last file link becomes code', async () => {
  const link = attachmentMarkdown(report);
  const { props, view } = openEditor(link);
  expect(await screen.findByRole('link', { name: 'download' })).toBeTruthy();
  expect(props.onInlineFilesChange).toHaveBeenLastCalledWith(['file_1']);
  act(() => view.dispatch({ changes: { from: 0, insert: '`' + link + '`', to: link.length } }));
  expect(props.onInlineFilesChange).toHaveBeenLastCalledWith([]);
  expect(screen.queryByRole('link', { name: 'download' })).toBeNull();
});

it('shows the current format, preserves the selection and undoes toolbar edits', () => {
  const { view, props, rerender } = openEditor('Selected text');
  const toolbar = within(screen.getByRole('toolbar', { name: 'format' }));
  const button = (name: string) => toolbar.getByRole('button', { name });
  expect(button('tools.undo').hasAttribute('disabled')).toBe(true);
  act(() => view.dispatch({ selection: { anchor: 0, head: 8 } }));
  fireEvent.click(button('bold'));
  expect(view.state.doc.toString()).toBe('**Selected** text');
  expect(button('bold').getAttribute('aria-pressed')).toBe('true');
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
    'Selected',
  );
  act(() => button('tools.undo').focus());
  fireEvent.click(button('tools.undo'));
  expect(view.state.doc.toString()).toBe('Selected text');
  act(() => button('tools.redo').focus());
  fireEvent.click(button('tools.redo'));
  expect(view.state.doc.toString()).toBe('**Selected** text');
  act(() => view.contentDOM.blur());
  rerender(<Editor {...props} live={false} />);
  fireEvent.keyDown(view.contentDOM, { ctrlKey: true, key: 'i' });
  expect(view.state.doc.toString()).toBe('***Selected*** text');
});

it('opens link editing from the keyboard and rejects executable URLs', async () => {
  const { view } = openEditor('Project');
  act(() => view.dispatch({ selection: { anchor: 0, head: 7 } }));
  fireEvent.keyDown(view.contentDOM, { ctrlKey: true, key: 'k' });
  const address = await screen.findByLabelText('link.placeholder');
  fireEvent.change(address, { target: { value: 'javascript:alert(1)' } });
  fireEvent.keyDown(address, { key: 'Enter' });
  fireEvent.keyUp(address, { key: 'Enter' });
  expect(view.state.doc.toString()).toBe('Project');
  fireEvent.change(address, { target: { value: 'https://example.org/project' } });
  fireEvent.keyDown(address, { key: 'Enter' });
  expect(view.state.doc.toString()).toBe('[Project](https://example.org/project)');
});

it.each([
  ['[Notes](/knowledge/pages/abc)', '/knowledge/pages/abc', ''],
  ['[Notes](https://example.org "title")', 'https://example.org', ' "title"'],
  ['[Notes](<https://example.org>)', 'https://example.org', ''],
  ['[Notes]()', '', ''],
])('edits and unlinks the whole Markdown link %s', async (link, destination, title) => {
  const { view } = openEditor('See ' + link + ' now');
  const openLink = async () => {
    act(() => view.dispatch({ selection: { anchor: 7 } }));
    fireEvent.keyDown(view.contentDOM, { ctrlKey: true, key: 'k' });
    return screen.findByLabelText('link.placeholder');
  };
  const address = await openLink();
  expect((screen.getByLabelText('linkText') as HTMLInputElement).value).toBe('Notes');
  expect((address as HTMLInputElement).value).toBe(destination);
  expect(screen.getByText('link.unlink')).toBeTruthy();
  fireEvent.change(address, { target: { value: 'https://new.example.org' } });
  fireEvent.keyDown(address, { key: 'Enter' });
  expect(view.state.doc.toString()).toBe('See [Notes](https://new.example.org' + title + ') now');
  fireEvent.keyDown(view.contentDOM, { ctrlKey: true, key: 'z' });
  expect(view.state.doc.toString()).toBe('See ' + link + ' now');
  act(() => view.contentDOM.blur());
  await openLink();
  fireEvent.click(screen.getByText('link.unlink'));
  expect(view.state.doc.toString()).toBe('See Notes now');
});

it('protects display math from the inline equation shortcut in the editor', () => {
  const source = '$$\nx\n$$\n\ny';
  const { view } = openEditor(source);
  const equation = () =>
    fireEvent.keyDown(view.contentDOM, {
      code: 'KeyE',
      ctrlKey: true,
      key: 'E',
      keyCode: 69,
      shiftKey: true,
    });
  act(() => view.dispatch({ selection: { anchor: 1 } }));
  equation();
  expect(view.state.doc.toString()).toBe(source);
  act(() => view.dispatch({ selection: { anchor: source.length - 1, head: source.length } }));
  equation();
  expect(view.state.doc.toString()).toBe('$$\nx\n$$\n\n$y$');
});

it('sanitizes the fallback link label while preserving the URL', async () => {
  const { view } = openEditor('');
  fireEvent.keyDown(view.contentDOM, { ctrlKey: true, key: 'k' });
  const address = await screen.findByLabelText('link.placeholder');
  fireEvent.change(address, { target: { value: 'https://example.org/a]b' } });
  fireEvent.keyDown(address, { key: 'Enter' });
  expect(view.state.doc.toString()).toBe('[https://example.org/a b](https://example.org/a]b)');
});

it('uses the actual destination of a titled or angle-bracket link in Live preview', async () => {
  openEditor('[First](https://example.org/one "T") and [Second](<https://example.org/two>)');
  const first = await screen.findByRole('link', { name: 'First' });
  expect(first.getAttribute('href')).toBe('https://example.org/one');
  expect(screen.getByRole('link', { name: 'Second' }).getAttribute('href')).toBe(
    'https://example.org/two',
  );
});

it('previews underline and highlight across a soft line break', async () => {
  const { container } = openEditor('<u>one\ntwo</u>\n\n<mark>red\nblue</mark>');
  const content = (selector: string) =>
    Array.from(container.querySelectorAll(selector), (node) => node.textContent).join('');
  await waitFor(() => expect(content('.kb-underline')).toBe('onetwo'));
  expect(content('.kb-highlight')).toBe('redblue');
});
