'use client';

import { type CompletionContext, autocompletion } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { Compartment, type EditorState, Prec, type Range, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap } from '@codemirror/view';
import isEqual from 'fast-deep-equal';
import { type ReactPortal, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  inlineKnowledgeFileIds,
  knowledgeLinks,
  parseKnowledgeLink,
  referencePath,
} from '@/helpers/knowledgeReference';
import { pageRoot } from '@/tools/knowledge/model';

import FormatBar, { toolbarState } from './FormatBar';
import LinkDialog from './LinkDialog';
import { LiveBlock, type MountPreview, focusChanged } from './LiveBlock';
import { blocks, formattingKeymap, inCode, insertBlock, liveFormatting } from './formatting';

class TaskBox extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly position: number,
  ) {
    super();
  }
  eq(other: TaskBox) {
    return other.checked === this.checked && other.position === this.position;
  }
  toDOM(view: EditorView) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = this.checked;
    box.setAttribute(
      'aria-label',
      view.state.sliceDoc(this.position + 3, view.state.doc.lineAt(this.position).to).trim(),
    );
    box.addEventListener('change', () => {
      view.dispatch({
        changes: {
          from: this.position + 1,
          insert: box.checked ? 'x' : ' ',
          to: this.position + 2,
        },
        userEvent: 'input',
      });
    });
    return box;
  }
}

class Reference extends WidgetType {
  constructor(
    readonly href: string,
    readonly label: string,
    readonly image: boolean,
  ) {
    super();
  }
  eq(other: Reference) {
    return this.href === other.href && this.label === other.label && this.image === other.image;
  }
  toDOM(view: EditorView) {
    const link = document.createElement('a');
    link.href = this.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    if (this.image) {
      const image = document.createElement('img');
      image.alt = this.label;
      image.src = this.href;
      image.addEventListener('load', () => view.requestMeasure());
      link.append(image);
    } else {
      link.textContent = this.label;
      link.className = 'kb-link';
    }
    return link;
  }
}

const focused = StateField.define({
  create: () => false,
  update: (value, tr) => tr.effects.find((effect) => effect.is(focusChanged))?.value ?? value,
});

function shouldPreviewBlock(name: string, text: string) {
  if (name === 'Paragraph') return /\$[^\n$]+\$|\$\$/.test(text);
  if (['Blockquote', 'OrderedList', 'BulletList'].includes(name)) {
    // Editable task markers must stay in CodeMirror so toggling a task remains undoable.
    return !/^\s*(?:>\s*)*(?:[*+-]|\d+[).])\s+\[[ Xx]]/m.test(text);
  }
  return [
    'FencedCode',
    'CodeBlock',
    'Table',
    'HorizontalRule',
    'SetextHeading1',
    'SetextHeading2',
  ].includes(name);
}

function decorate(state: EditorState, mount: MountPreview) {
  const ranges: Range<Decoration>[] = [];
  // Track the whole document. CodeMirror unmounts offscreen widgets while scrolling.
  const inlineFiles: string[] = [];
  const hasFocus = state.field(focused);
  const editingRange = (from: number, to: number) =>
    hasFocus &&
    state.selection.ranges.some((selection) => selection.from <= to && selection.to >= from);
  const rendered = new Set<number>();
  syntaxTree(state).iterate({
    enter: ({ from, to, name, node }) => {
      const editing = editingRange(from, to);
      if (!editing && node.parent?.name === 'Document') {
        const start = state.doc.lineAt(from).from;
        const end = state.doc.lineAt(to).to;
        const text = state.sliceDoc(start, end);
        if (shouldPreviewBlock(name, text) && !editingRange(start, end)) {
          if (name !== 'FencedCode' && name !== 'CodeBlock') {
            inlineFiles.push(...inlineKnowledgeFileIds(text, window.location.origin));
          }
          ranges.push(
            Decoration.replace({ block: true, widget: new LiveBlock(mount, text) }).range(
              start,
              end,
            ),
          );
          rendered.add(from);
          return false;
        }
      }
      if (name === 'ListMark' && node.nextSibling?.name === 'Task') {
        ranges.push(Decoration.replace({}).range(from, node.nextSibling.from));
      }
      if (name === 'TaskMarker') {
        const checked = state.sliceDoc(from, to).toLowerCase() === '[x]';
        ranges.push(Decoration.replace({ widget: new TaskBox(checked, from) }).range(from, to));
      }
      if (name === 'HTMLTag') {
        const tag = state.sliceDoc(from, to);
        if (tag === '<u>' || tag === '<mark>') {
          const end = '</' + tag.slice(1);
          const rest = state.sliceDoc(to, state.doc.lineAt(to).to);
          const i = rest.indexOf(end);
          if (i > 0) {
            ranges.push(
              Decoration.mark({ class: tag === '<u>' ? 'kb-underline' : 'kb-highlight' }).range(
                to,
                to + i,
              ),
            );
            if (!editingRange(from, to + i + end.length)) {
              ranges.push(
                Decoration.replace({}).range(from, to),
                Decoration.replace({}).range(to + i, to + i + end.length),
              );
            }
          }
        }
      }
      if (['Blockquote', 'FencedCode', 'Table', 'HorizontalRule'].includes(name)) {
        const callout =
          name === 'Blockquote' &&
          /^> \[!(?:note|tip|warning|caution|important)]/i.test(state.doc.lineAt(from).text);
        const line = Decoration.line({ class: callout ? 'kb-callout' : 'kb-' + name });
        for (let i = state.doc.lineAt(from).number; i <= state.doc.lineAt(to).number; i++)
          ranges.push(line.range(state.doc.line(i).from));
      }
      if (name === 'Link' || name === 'Image') {
        const match = state.sliceDoc(from, to).match(/^!?\[([^\]]*)]\(([^)]+)\)$/);
        const ref = match && parseKnowledgeLink(match[2], window.location.origin);
        if (
          match &&
          !ref &&
          !editing &&
          name === 'Link' &&
          /^(?:https?:\/\/|mailto:)/i.test(match[2])
        ) {
          const widget = new Reference(match[2], match[1], false);
          ranges.push(Decoration.replace({ widget }).range(from, to));
          return false;
        }
        if (match && ref && (!editing || ref.kind === 'file')) {
          const isFileCard = ref.kind === 'file' && name === 'Link';
          if (isFileCard) inlineFiles.push(ref.id);
          const widget = isFileCard
            ? new LiveBlock(mount, match[1], ref.id)
            : new Reference(referencePath(ref), match[1], name === 'Image' && ref.kind === 'file');
          ranges.push(Decoration.replace({ widget }).range(from, to));
          return false;
        }
      }
      if (
        name.startsWith('ATXHeading') ||
        ['StrongEmphasis', 'Emphasis', 'InlineCode', 'Strikethrough'].includes(name)
      ) {
        ranges.push(Decoration.mark({ class: 'kb-' + name }).range(from, to));
        if (!editing) {
          const { firstChild, lastChild } = node;
          if (firstChild?.from === from && firstChild.to < to) {
            const end = firstChild.to + (name.startsWith('ATXHeading') ? 1 : 0);
            ranges.push(Decoration.replace({}).range(from, end));
          }
          if (
            lastChild &&
            lastChild.from > from &&
            lastChild.to === to &&
            lastChild.name.endsWith('Mark')
          ) {
            ranges.push(Decoration.replace({}).range(lastChild.from, to));
          }
        }
      }
    },
  });
  for (const { ref, from, to } of knowledgeLinks(state.doc.toString(), window.location.origin)) {
    if (editingRange(from, to) || inCode(state, from + 1)) continue;
    let node = syntaxTree(state).resolveInner(from + 1);
    while (
      node.parent &&
      node.parent.name !== 'Document' &&
      !['Link', 'Image', 'LinkReference'].includes(node.name)
    )
      node = node.parent;
    if (rendered.has(node.from) || ['Link', 'Image', 'LinkReference'].includes(node.name)) continue;
    const widget = new Reference(referencePath(ref), state.sliceDoc(from, to), false);
    ranges.push(Decoration.replace({ widget }).range(from, to));
  }
  return { decorations: Decoration.set(ranges, true), inlineFiles };
}
const createPreview = (mount: MountPreview) =>
  StateField.define({
    create: (state) => decorate(state, mount),
    provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
    update: (value, tr) =>
      tr.docChanged ||
      tr.selection ||
      tr.effects.some((e) => e.is(focusChanged)) ||
      syntaxTree(tr.startState) !== syntaxTree(tr.state)
        ? decorate(tr.state, mount)
        : value,
  });

interface Props {
  focusText?: string;
  live: boolean;
  onAttach: () => void;
  onChange: (text: string) => void;
  onFiles: (files: File[]) => void;
  onInlineFilesChange?: (ids: string[]) => void;
  onReady: (view: EditorView | null) => void;
  pages: { id: string; title: string }[];
  value: string;
}
export default function Editor(props: Props) {
  const root = useRef<HTMLDivElement>(null);
  const current = useRef(props);
  current.current = props;
  const resize = useRef<ResizeObserver | null>(null);
  const [portals, setPortals] = useState<ReactPortal[]>([]);
  const [tools, setTools] = useState<ReturnType<typeof toolbarState>>();
  const bar = useRef<HTMLDivElement>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const openLink = useCallback(() => {
    setLinkOpen(true);
    return true;
  }, []);
  const [preview] = useState(() => {
    // React portals keep the chat renderer in the current theme and locale.
    const mounted = new Map<HTMLElement, ReactPortal>();
    let id = 0;
    return createPreview((host, content) => {
      if (content) {
        mounted.set(host, createPortal(content, host, String(++id)));
        resize.current?.observe(host);
      } else {
        mounted.delete(host);
        resize.current?.unobserve(host);
      }
      setPortals([...mounted.values()]);
    });
  });
  const mode = useRef(new Compartment());
  const editor = useRef<EditorView | null>(null);
  useEffect(() => {
    const initial = current.current;
    const updateTools = (view: EditorView) => {
      const next = toolbarState(view);
      setTools((previous) =>
        previous?.view === view && isEqual(previous, next) ? previous : next,
      );
    };
    const complete = (context: CompletionContext) => {
      if (inCode(context.state, context.pos)) return null;
      const match = context.matchBefore(/\[\[[^\n\]]*|(?:^|\s)\/[\w-]*/);
      if (!match) return null;
      if (match.text.startsWith('[['))
        return {
          filter: false,
          from: match.from,
          options: current.current.pages
            .filter((p) => p.title.toLowerCase().includes(match.text.slice(2).toLowerCase()))
            .map((p) => ({
              apply: '[' + p.title.replaceAll(/[[\]]/g, '') + '](' + pageRoot + p.id + ')',
              label: p.title,
            })),
          to: match.to,
        };
      return {
        from: match.from + match.text.indexOf('/'),
        options: Object.keys(blocks).map((label) => ({
          apply: (view: EditorView, _item: unknown, from: number, to: number) =>
            insertBlock(view, label, from, to),
          label,
        })),
      };
    };
    // Highlighting, expanding a toggle and wrapping long lines can all resize a mounted block.
    resize.current = new ResizeObserver(() => editor.current?.requestMeasure());
    const view = new EditorView({
      doc: initial.value,
      extensions: [
        markdown({ base: markdownLanguage }),
        history(),
        focused,
        formattingKeymap,
        // Reserve only the overlap. A permanent margin hides completions on the first line.
        EditorView.scrollMargins.of((view) => {
          if (!bar.current) return null;
          const { bottom, height } = bar.current.getBoundingClientRect();
          const overlap = bottom - view.scrollDOM.getBoundingClientRect().top;
          if (overlap <= 0) return null;
          const header = Number.parseFloat(getComputedStyle(bar.current).top) || 0;
          return { top: Math.min(overlap, header + height) };
        }),
        Prec.highest(
          keymap.of([
            {
              key: 'Mod-k',
              run: openLink,
              stopPropagation: true,
            },
          ]),
        ),
        EditorView.focusChangeEffect.of((_, value) => focusChanged.of(value)),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.lineWrapping,
        autocompletion({ override: [complete] }),
        mode.current.of(initial.live ? [preview, liveFormatting] : []),
        EditorView.updateListener.of((update) => {
          if (update.docChanged || update.selectionSet) updateTools(update.view);
          const files = update.state.field(preview, false)?.inlineFiles;
          if (files && !isEqual(files, update.startState.field(preview, false)?.inlineFiles)) {
            current.current.onInlineFilesChange?.(files);
          }
          if (!update.docChanged) return;
          const value = update.state.doc.toString();
          if (value !== current.current.value) current.current.onChange(value);
        }),
        EditorView.domEventHandlers({
          drop(event) {
            const files = Array.from(event.dataTransfer?.files ?? []);
            if (!files.length) return false;
            current.current.onFiles(files);
            return true;
          },
          paste(event) {
            const files = Array.from(event.clipboardData?.files ?? []);
            if (!files.length) return false;
            current.current.onFiles(files);
            return true;
          },
        }),
      ],
      parent: root.current!,
    });
    editor.current = view;
    updateTools(view);
    initial.onReady(view);
    initial.onInlineFilesChange?.(view.state.field(preview, false)?.inlineFiles ?? []);
    return () => {
      resize.current?.disconnect();
      resize.current = null;
      initial.onReady(null);
      view.destroy();
      editor.current = null;
    };
  }, [openLink]);
  useEffect(() => {
    editor.current?.dispatch({
      effects: mode.current.reconfigure(props.live ? [preview, liveFormatting] : []),
    });
  }, [props.live]);
  useEffect(() => {
    const view = editor.current;
    if (view && view.state.doc.toString() !== props.value)
      view.dispatch({ changes: { from: 0, insert: props.value, to: view.state.doc.length } });
  }, [props.value]);
  useEffect(() => {
    const view = editor.current;
    if (!view || !props.focusText) return;
    const at = view.state.doc.toString().indexOf(props.focusText);
    if (at >= 0)
      view.dispatch({
        effects: EditorView.scrollIntoView(at, { y: 'center' }),
        selection: { anchor: at },
      });
  }, [props.focusText]);
  return (
    <>
      {tools && <FormatBar bar={bar} onAttach={props.onAttach} onLink={openLink} state={tools} />}
      {tools && linkOpen && (
        <LinkDialog
          onClose={() => {
            setLinkOpen(false);
            tools.view.focus();
          }}
          view={tools.view}
        />
      )}
      <div className={props.live ? 'kb-live' : 'kb-source'} ref={root} />
      {portals}
    </>
  );
}
