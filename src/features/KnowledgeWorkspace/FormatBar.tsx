import type { EditorView } from '@codemirror/view';
import { Button, Dropdown, Tooltip } from 'antd';
import {
  Bold,
  Code,
  Highlighter,
  Italic,
  Plus,
  Sigma,
  Strikethrough,
  Underline,
} from 'lucide-react';
import { type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { type Mark, blocks, formatSelection, insertBlock, marks } from './formatting';
import { useStyles } from './style';

const icons = {
  bold: Bold,
  code: Code,
  equation: Sigma,
  highlight: Highlighter,
  italic: Italic,
  strike: Strikethrough,
  underline: Underline,
};

export default function FormatBar({ editor }: { editor: RefObject<EditorView | null> }) {
  const { t } = useTranslation('file', { keyPrefix: 'workspace' });
  const { styles } = useStyles();
  return (
    <div aria-label={t('format')} className={styles.format} role="toolbar">
      <Dropdown
        menu={{
          items: Object.keys(blocks).map((command) => ({ key: command, label: command })),
          onClick: ({ key }) => {
            const view = editor.current;
            if (!view) return;
            const { from, to } = view.state.selection.main;
            insertBlock(view, key, from, to, view.state.sliceDoc(from, to));
            view.focus();
          },
        }}
        trigger={['click']}
      >
        <Button aria-label={t('insert')} icon={<Plus size={16} />} size="small" type="text" />
      </Dropdown>
      {(Object.keys(marks) as Mark[]).map((mark) => {
        const Icon = icons[mark];
        return (
          <Tooltip key={mark} title={t(mark) + ' · ' + marks[mark][2]}>
            <Button
              aria-label={t(mark)}
              icon={<Icon size={15} />}
              onClick={() => editor.current && formatSelection(editor.current, mark)}
              onMouseDown={(e) => e.preventDefault()}
              size="small"
              type="text"
            />
          </Tooltip>
        );
      })}
    </div>
  );
}
