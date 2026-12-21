import { startCompletion } from '@codemirror/autocomplete';
import { indentLess, indentMore, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { useSize } from 'ahooks';
import { Dropdown, type MenuProps, Tooltip } from 'antd';
import {
  Bold,
  ChevronDown,
  Code,
  CodeXml,
  Ellipsis,
  FileSymlink,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  IndentDecrease,
  IndentIncrease,
  Info,
  Italic,
  Lightbulb,
  Link2,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  Paperclip,
  Plus,
  Quote,
  Redo2,
  RemoveFormatting,
  Sigma,
  SquareChevronRight,
  Strikethrough,
  Table2,
  TableOfContents,
  TriangleAlert,
  Type,
  Underline,
  Undo2,
} from 'lucide-react';
import { type KeyboardEvent, type RefObject, memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { browserInfo } from '@/utils/platform';

import { type BlockStyle, changeBlock, currentBlock } from './blockFormatting';
import {
  type Mark,
  clearFormatting,
  formatSelection,
  inCode,
  inDisplayMath,
  insertBlock,
  marks,
  selectedMarks,
} from './formatting';
import { useStyles } from './style';

const blockIcons: Record<BlockStyle, typeof Type> = {
  bullet: List,
  h1: Heading1,
  h2: Heading2,
  h3: Heading3,
  number: ListOrdered,
  paragraph: Type,
  quote: Quote,
  todo: ListTodo,
};
const icons = {
  ...blockIcons,
  attach: Paperclip,
  bold: Bold,
  callout: Info,
  clear: RemoveFormatting,
  code: Code,
  codeBlock: CodeXml,
  divider: Minus,
  equation: Sigma,
  highlight: Highlighter,
  indent: IndentIncrease,
  italic: Italic,
  link: Link2,
  math: Sigma,
  outdent: IndentDecrease,
  pageLink: FileSymlink,
  redo: Redo2,
  strike: Strikethrough,
  table: Table2,
  tip: Lightbulb,
  toc: TableOfContents,
  toggle: SquareChevronRight,
  underline: Underline,
  undo: Undo2,
  warning: TriangleAlert,
};
type Tool = keyof typeof icons;
const isMark = (key: Tool): key is Mark => key in marks;
const isBlock = (key: Tool): key is BlockStyle => key in blockIcons;
const lists: Tool[] = ['bullet', 'number', 'todo', 'quote'];
const inline: Tool[] = ['bold', 'italic', 'underline', 'strike', 'highlight', 'code', 'link'];
const historyTools: Tool[] = ['undo', 'redo'];
const commands = { clear: clearFormatting, indent: indentMore, outdent: indentLess, redo, undo };
const insertCommands = {
  callout: '/callout',
  codeBlock: '/code',
  divider: '/divider',
  math: '/math',
  pageLink: '/link',
  table: '/table',
  tip: '/tip',
  toc: '/toc',
  toggle: '/toggle',
  warning: '/warning',
} as const;
const isInsert = (key: Tool): key is keyof typeof insertCommands => key in insertCommands;

const isMac = ['Mac OS', 'iOS'].includes(browserInfo.os ?? '');
const keyLabel = (key: string) =>
  key
    .replace(/-([a-z])$/, (_, char: string) => '-' + char.toUpperCase())
    .replace('Mod', isMac ? '⌘' : 'Ctrl')
    .replace('Shift', isMac ? '⇧' : 'Shift')
    .replaceAll('-', isMac ? '' : '+');

function shortcut(key: Tool) {
  if (isMark(key)) return keyLabel(marks[key][2]);
  if (isInsert(key)) return insertCommands[key];
  if (key === 'link') return keyLabel('Mod-k');
  if (key === 'undo') return keyLabel('Mod-z');
  if (key === 'redo') return keyLabel('Mod-Shift-z');
  if (key === 'indent') return keyLabel('Mod-]');
  if (key === 'outdent') return keyLabel('Mod-[');
  if (isBlock(key) && key !== 'paragraph') return '/' + key;
}

export const toolbarState = (view: EditorView) => {
  const { state } = view;
  const { from, to } = state.selection.main;
  return {
    block: currentBlock(state),
    canRedo: redoDepth(state) > 0,
    canUndo: undoDepth(state) > 0,
    code: inCode(state, from, to),
    displayMath: inDisplayMath(state, from, to),
    pressed: selectedMarks(state),
    view,
  };
};

function navigate(event: KeyboardEvent<HTMLDivElement>) {
  const bar = event.currentTarget;
  if (!bar.contains(event.target as Node)) return;
  const buttons = Array.from(bar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  if (event.key === 'ArrowDown' && buttons[index].hasAttribute('aria-haspopup')) {
    event.preventDefault();
    buttons[index].click();
    return;
  }
  const next = { ArrowLeft: index - 1, ArrowRight: index + 1, End: buttons.length - 1, Home: 0 };
  if (!Object.hasOwn(next, event.key)) return;
  event.preventDefault();
  buttons[(next[event.key as keyof typeof next] + buttons.length) % buttons.length].focus();
}

interface FormatBarProps {
  bar: RefObject<HTMLDivElement | null>;
  onAttach: () => void;
  onLink: () => void;
  state: ReturnType<typeof toolbarState>;
}

const FormatBar = memo(({ bar, onAttach, onLink, state }: FormatBarProps) => {
  const { t } = useTranslation('file', { keyPrefix: 'workspace' });
  const { styles } = useStyles();
  const { block, canRedo, canUndo, pressed, view } = state;
  const [menuHeight, setMenuHeight] = useState(480);
  const fitMenu = (open: boolean) => {
    if (!open || !bar.current) return;
    const { top, bottom } = bar.current.getBoundingClientRect();
    setMenuHeight(Math.min(480, Math.max(top, window.innerHeight - bottom) - 12));
  };
  const width = useSize(bar)?.width || 800;
  const compact = width < 535;
  const showLists = width >= 690;
  const showTable = width >= 754;
  const showName = width >= 610 + (showLists ? 146 : 0) + (showTable ? 34 : 0);
  const visible: Tool[] = compact ? ['bold', 'italic'] : inline;
  if (compact && width >= 280) visible.push('underline');
  if (compact && width >= 330) visible.push('link');
  const hidden = inline.filter((tool) => !visible.includes(tool));
  const disabled = (key: Tool) =>
    (isBlock(key) && block === null) ||
    (state.code &&
      (isInsert(key) || (isMark(key) && !(key === 'code' && pressed.includes('code'))))) ||
    (key === 'equation' && state.displayMath) ||
    (key === 'undo' && !canUndo) ||
    (key === 'redo' && !canRedo);
  const active = (key: Tool) =>
    isBlock(key) ? block === key : isMark(key) ? pressed.includes(key) : undefined;
  const label = (key: Tool) => (isMark(key) || key === 'attach' ? t(key) : t(`tools.${key}`));

  function run(key: Tool) {
    if (isMark(key)) return formatSelection(view, key);
    if (isBlock(key)) return changeBlock(view, key);
    if (key === 'link') return onLink();
    if (key === 'attach') return onAttach();
    if (isInsert(key)) {
      const { from, to } = view.state.selection.main;
      insertBlock(view, insertCommands[key], from, to, view.state.sliceDoc(from, to));
    } else {
      commands[key](view);
    }
    view.focus();
    if (key === 'pageLink') startCompletion(view);
  }

  function button(key: Tool) {
    const Icon = icons[key];
    const name = label(key);
    const hint = shortcut(key);
    return (
      <Tooltip key={key} title={hint ? name + ' · ' + hint : name}>
        <button
          aria-label={name}
          aria-pressed={active(key)}
          disabled={disabled(key)}
          onClick={() => run(key)}
          tabIndex={-1}
          type="button"
        >
          <Icon aria-hidden size={17} strokeWidth={key === 'bold' ? 2.7 : 2} />
        </button>
      </Tooltip>
    );
  }

  function menu(...groups: Tool[][]): MenuProps {
    const items: MenuProps['items'] = [];
    for (const group of groups) {
      if (!group.length) continue;
      if (items.length) items.push({ type: 'divider' });
      for (const key of group) {
        const Icon = icons[key];
        const hint = shortcut(key);
        items.push({
          disabled: disabled(key),
          icon: <Icon aria-hidden size={16} />,
          key,
          label: (
            <span className={styles.command}>
              {label(key)}
              {hint && <kbd>{hint}</kbd>}
            </span>
          ),
          onClick: () => run(key),
        });
      }
    }
    return {
      items,
      selectable: true,
      selectedKeys: groups.flat().filter(active),
      style: { maxHeight: menuHeight, minWidth: 224, overflowY: 'auto' },
    };
  }

  const BlockIcon = block ? icons[block] : Type;
  const blockLabel = block ? label(block) : t('tools.blockStyle');
  const separator = <span className="kb-separator" />;
  return (
    <div
      aria-label={t('format')}
      className={styles.format}
      onKeyDown={navigate}
      onMouseDown={(event) => {
        if (event.currentTarget.contains(event.target as Node)) event.preventDefault();
      }}
      ref={bar}
      role="toolbar"
    >
      <Dropdown
        autoFocus
        menu={menu(['paragraph', 'h1', 'h2', 'h3'], lists)}
        onOpenChange={fitMenu}
        trigger={['click']}
      >
        <button
          aria-haspopup="menu"
          aria-label={block ? t('tools.blockStyle') + ' · ' + blockLabel : blockLabel}
          className="kb-style"
          title={t('tools.blockStyle')}
          type="button"
        >
          <BlockIcon aria-hidden size={17} />
          {showName && <span>{blockLabel}</span>}
          <ChevronDown aria-hidden size={13} />
        </button>
      </Dropdown>
      {separator}
      {visible.map(button)}
      {showLists && separator}
      {showLists && lists.map(button)}
      {showTable && button('table')}
      <Dropdown
        autoFocus
        menu={menu(
          hidden,
          ['equation', 'clear'],
          ['indent', 'outdent'],
          compact ? historyTools : [],
        )}
        onOpenChange={fitMenu}
        placement="bottom"
        trigger={['click']}
      >
        <button
          aria-haspopup="menu"
          aria-label={t('more')}
          tabIndex={-1}
          title={t('more')}
          type="button"
        >
          <Ellipsis aria-hidden size={18} />
        </button>
      </Dropdown>
      <span className="kb-space" />
      {!compact && separator}
      {!compact && historyTools.map(button)}
      <Dropdown
        autoFocus
        menu={menu(
          ['attach', 'pageLink'],
          ['table', 'codeBlock', 'math', 'divider', 'toc'],
          ['toggle', 'callout', 'tip', 'warning'],
        )}
        onOpenChange={fitMenu}
        placement="bottomRight"
        trigger={['click']}
      >
        <button
          aria-haspopup="menu"
          aria-label={t('insert')}
          className="kb-insert"
          tabIndex={-1}
          title={t('insert')}
          type="button"
        >
          <Plus aria-hidden size={16} />
          {width >= 380 && t('tools.insert')}
          <ChevronDown aria-hidden size={13} />
        </button>
      </Dropdown>
    </div>
  );
});

export default FormatBar;
