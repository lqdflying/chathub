import { StateEffect } from '@codemirror/state';
import { type EditorView, WidgetType } from '@codemirror/view';
import { PencilLine } from 'lucide-react';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import MarkdownPreview, { Attachment } from './MarkdownPreview';

export const focusChanged = StateEffect.define<boolean>();
export type MountPreview = (host: HTMLElement, content?: ReactNode) => void;

function EditableBlock({ edit, text }: { edit: () => void; text: string }) {
  const { t } = useTranslation('common');
  return (
    <>
      <button
        aria-label={t('edit')}
        className="kb-edit-block"
        onClick={edit}
        onMouseDown={(event) => event.preventDefault()}
        title={t('edit')}
        type="button"
      >
        <PencilLine size={15} />
      </button>
      <div
        onClick={(event) => {
          const target = event.target as Element;
          if (
            event.defaultPrevented ||
            !event.currentTarget.contains(target) ||
            target.closest('a, button, [role="button"], [role="toolbar"], summary, input, img') ||
            !window.getSelection()?.isCollapsed
          )
            return;
          edit();
        }}
      >
        <MarkdownPreview>{text}</MarkdownPreview>
      </div>
    </>
  );
}

export class LiveBlock extends WidgetType {
  constructor(
    readonly mount: MountPreview,
    readonly text: string,
    readonly fileId?: string,
  ) {
    super();
  }

  eq(other: LiveBlock) {
    return this.text === other.text && this.fileId === other.fileId;
  }

  toDOM(view: EditorView) {
    const host = document.createElement(this.fileId ? 'span' : 'div');
    host.className = this.fileId ? 'kb-file-host' : 'kb-block';
    const edit = () => {
      // Resolve the current position because preceding edits can move a reused widget.
      const from = view.posAtDOM(host);
      const first = view.state.doc.lineAt(from);
      const anchor =
        this.text.includes('\n') &&
        /^\s*(?:```|~~~|\$\$)/.test(first.text) &&
        first.to < view.state.doc.length
          ? first.to + 1
          : from;
      view.focus();
      view.dispatch({
        effects: focusChanged.of(true),
        scrollIntoView: true,
        selection: { anchor },
      });
    };
    this.mount(
      host,
      this.fileId ? (
        <Attachment id={this.fileId} label={this.text} />
      ) : (
        <EditableBlock edit={edit} text={this.text} />
      ),
    );
    return host;
  }

  destroy(host: HTMLElement) {
    this.mount(host);
  }
}
