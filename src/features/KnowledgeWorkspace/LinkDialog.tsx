import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import type { EditorView } from '@codemirror/view';
import { Button, Input, Modal, Space } from 'antd';
import { type KeyboardEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

function selectedLink(view: EditorView) {
  const { state } = view;
  const { from, to } = state.selection.main;
  let node = syntaxTree(state).resolveInner(from, 1);
  while (node.parent && node.name !== 'Link') node = node.parent;
  if (node.name === 'Link' && node.to >= to) {
    const match = /^\[([^\]]*)]\((https?:\/\/\S+|mailto:\S+)\)$/i.exec(
      state.sliceDoc(node.from, node.to),
    );
    if (match) return { from: node.from, label: match[1], to: node.to, url: match[2] };
  }
  return { from, label: state.sliceDoc(from, to), to, url: '' };
}

export default function LinkDialog({ view, onClose }: { onClose: () => void; view: EditorView }) {
  const { t } = useTranslation('file', { keyPrefix: 'workspace.tools' });
  const { t: editor } = useTranslation('editor');
  const [selection] = useState(() => selectedLink(view));
  const [label, setLabel] = useState(selection.label);
  const [address, setAddress] = useState(selection.url);
  const url = address.trim();
  const valid = /^(?:https?:\/\/|mailto:)\S+$/i.test(url) && URL.canParse(url);

  const apply = (remove = false) => {
    if (!remove && !valid) return;
    const name = label.trim().replaceAll(/[\n\r[\]]/g, ' ') || url;
    const destination = url.replaceAll('(', '%28').replaceAll(')', '%29');
    const insert = remove ? selection.label : '[' + name + '](' + destination + ')';
    view.dispatch({
      annotations: isolateHistory.of('full'),
      changes: { from: selection.from, insert, to: selection.to },
      scrollIntoView: true,
      selection: { anchor: selection.from + insert.length },
      userEvent: 'input.format',
    });
    onClose();
  };

  const confirm = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    apply();
  };

  return (
    <Modal
      cancelText={editor('cancel')}
      footer={(_, { CancelBtn, OkBtn }) => (
        <>
          {selection.url && (
            <Button onClick={() => apply(true)} type="text">
              {editor('link.unlink')}
            </Button>
          )}
          <CancelBtn />
          <OkBtn />
        </>
      )}
      okButtonProps={{ disabled: !valid }}
      okText={editor('confirm')}
      onCancel={onClose}
      onOk={() => apply()}
      open
      title={selection.url ? editor('link.edit') : t('link')}
      width={400}
    >
      <Space direction="vertical" style={{ width: '100%' }}>
        <Input
          aria-label={t('linkText')}
          onChange={(event) => setLabel(event.target.value)}
          onPressEnter={confirm}
          placeholder={t('linkText')}
          value={label}
        />
        <Input
          aria-label={editor('link.placeholder')}
          autoFocus
          onChange={(event) => setAddress(event.target.value)}
          onPressEnter={confirm}
          placeholder={editor('link.placeholder')}
          status={url && !valid ? 'error' : undefined}
          value={address}
        />
      </Space>
    </Modal>
  );
}
