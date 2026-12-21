'use client';

import { type CompletionContext, autocompletion } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { Compartment, type EditorState, type Range, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap } from '@codemirror/view';
import { useEffect, useRef } from 'react';

import { attachmentRoot, pageRoot } from '@/tools/knowledge/model';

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
    link.rel = 'noopener';
    if (this.image) {
      const image = document.createElement('img');
      image.alt = this.label;
      image.src = this.href;
      image.addEventListener('load', () => view.requestMeasure());
      link.append(image);
    } else {
      link.textContent = this.label;
      link.className = this.href.startsWith(pageRoot) ? 'kb-link' : 'kb-file';
    }
    return link;
  }
}

function decorate(state: EditorState) {
  const ranges: Range<Decoration>[] = [];
  const cursor = state.selection.main;
  syntaxTree(state).iterate({
    enter: ({ from, to, name }) => {
      const editing = cursor.from <= to && cursor.to >= from;
      if (name === 'Link' || name === 'Image') {
        const match = state
          .sliceDoc(from, to)
          .match(/^!?\[([^\]]*)]\((\/(?:webapi\/knowledge|knowledge\/pages)\/[\w-]+)\)$/);
        if (match && (!editing || match[2].startsWith(attachmentRoot))) {
          const widget = new Reference(match[2], match[1], name === 'Image');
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
          const width = name.startsWith('ATXHeading')
            ? Number(name.at(-1)) + 1
            : name === 'StrongEmphasis' || name === 'Strikethrough'
              ? 2
              : 1;
          if (to - from > width * 2 || (name.startsWith('ATXHeading') && to - from > width)) {
            ranges.push(Decoration.replace({}).range(from, from + width));
            if (!name.startsWith('ATXHeading'))
              ranges.push(Decoration.replace({}).range(to - width, to));
          }
        }
      }
    },
  });
  return Decoration.set(ranges, true);
}
const preview = StateField.define({
  create: decorate,
  provide: (field) => EditorView.decorations.from(field),
  update: (value, tr) =>
    tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state)
      ? decorate(tr.state)
      : value,
});

interface Props {
  focusText?: string;
  live: boolean;
  onChange: (text: string) => void;
  onFiles: (files: File[]) => void;
  onReady: (view: EditorView | null) => void;
  pages: { id: string; title: string }[];
  value: string;
}
export default function Editor(props: Props) {
  const root = useRef<HTMLDivElement>(null);
  const current = useRef(props);
  current.current = props;
  const mode = useRef(new Compartment());
  const editor = useRef<EditorView | null>(null);
  useEffect(() => {
    const initial = current.current;
    const complete = (context: CompletionContext) => {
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
        options: Object.entries({
          '/code': '```\n\n```',
          '/h1': '# ',
          '/h2': '## ',
          '/h3': '### ',
          '/link': '[[',
          '/list': '- ',
          '/quote': '> ',
          '/table': '| A | B |\n| --- | --- |\n|   |   |',
          '/todo': '- [ ] ',
        }).map(([label, apply]) => ({ apply, label })),
      };
    };
    const view = new EditorView({
      doc: initial.value,
      extensions: [
        markdown({ base: markdownLanguage }),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.lineWrapping,
        autocompletion({ override: [complete] }),
        mode.current.of(initial.live ? preview : []),
        EditorView.updateListener.of((update) => {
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
    initial.onReady(view);
    return () => {
      initial.onReady(null);
      view.destroy();
      editor.current = null;
    };
  }, []);
  useEffect(() => {
    editor.current?.dispatch({ effects: mode.current.reconfigure(props.live ? preview : []) });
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
  return <div ref={root} />;
}
