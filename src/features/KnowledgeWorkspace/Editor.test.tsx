import type { EditorView } from '@codemirror/view';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import Editor from './Editor';
import MarkdownPreview, { PageFiles } from './MarkdownPreview';

vi.stubGlobal('React', React);
vi.mock('@/components/HtmlPreview', () => ({ HtmlPreviewAction: () => null }));
vi.mock('@/store/user', () => ({ useUserStore: () => ({}) }));
vi.mock('@/store/user/selectors', () => ({ userGeneralSettingsSelectors: { config: vi.fn() } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

afterEach(cleanup);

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
  '[Report.pdf](/webapi/knowledge/file_1)',
].join('\n');

const openEditor = (value: string) => {
  const onChange = vi.fn();
  let view!: EditorView;
  const props = {
    onChange,
    onFiles: vi.fn(),
    onReady: (editor: EditorView | null) => {
      if (editor) view = editor;
    },
    pages: [],
    value,
  };
  const result = render(<Editor {...props} live />);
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

it('keeps file controls in Read without interpreting code samples as attachments', async () => {
  const { container } = render(
    <PageFiles.Provider
      value={[{ id: 'file_1', name: 'Report.pdf', size: 2048, fileType: 'application/pdf' }]}
    >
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
