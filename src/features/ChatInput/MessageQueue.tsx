'use client';

import type { ChangeQueuedMessageInput, MessageQueueScope, QueuedMessage } from '@lobechat/types';
import { ActionIcon, Button, Icon, TextArea } from '@lobehub/ui';
import { createStyles } from 'antd-style';
import { ListOrdered, Paperclip, Pencil, Trash2 } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Flexbox } from 'react-layout-kit';

import { useClientDataSWR } from '@/libs/swr';
import { conversationGenerationService } from '@/services/conversationGeneration';
import { sensitiveAccountScope } from '@/store/accountMutation';
import { useChatStore } from '@/store/chat';
import { chatSelectors } from '@/store/chat/selectors';
import { currentQueueTarget, messageQueueKey } from '@/store/chat/utils/messageQueue';
import { useServerConfigStore } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';

import { getPastedTextPreview } from './pastedText/helpers';

const useStyles = createStyles(({ css, token }) => ({
  heading: css`
    font-size: 12px;
    font-weight: 500;
    color: ${token.colorTextSecondary};
  `,
  list: css`
    overflow-y: auto;
    overscroll-behavior: contain;
    max-height: min(28dvh, 200px);
  `,
  panel: css`
    flex: none;

    min-width: 0;
    margin-block-end: 10px;
    margin-inline: 12px;
    padding-block: 8px 4px;
    padding-inline: 12px;
    border: 1px solid ${token.colorBorderSecondary};
    border-radius: ${token.borderRadiusLG}px;

    background: ${token.colorFillQuaternary};
  `,
  preview: css`
    overflow: hidden;
    flex: 1;

    min-width: 0;

    font-size: 13px;
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  prompt: css`
    flex: 1;
    min-width: 0;
  `,
  row: css`
    min-height: 36px;
    padding-block: 4px;

    & + & {
      border-block-start: 1px solid ${token.colorSplit};
    }
  `,
}));

const QueueRow = memo<{
  busy: boolean;
  item: QueuedMessage;
  operationId?: string;
  scope: MessageQueueScope;
}>(({ busy, item, operationId, scope }) => {
  const { styles } = useStyles();
  const { t } = useTranslation(['chat', 'common']);
  const [content, setContent] = useState(item.content);
  const [saving, setSaving] = useState(false);
  const update = useChatStore((s) => s.changeQueuedMessage);
  const change = async (change: ChangeQueuedMessageInput['change']) => {
    if (saving) return;
    setSaving(true);
    try {
      await update({ ...scope, change, id: item.id, revision: item.revision });
    } finally {
      setSaving(false);
    }
  };
  const files = item.fileIds.length > 0 && (
    <Flexbox align={'center'} className={styles.heading} gap={3} horizontal>
      <Icon icon={Paperclip} size={13} />
      {t('input.queue.attachments', { count: item.fileIds.length })}
    </Flexbox>
  );

  if (item.editing) {
    return (
      <Flexbox className={styles.row} gap={6}>
        <TextArea
          aria-label={t('edit', { ns: 'common' })}
          autoFocus
          autoSize={{ maxRows: 4, minRows: 1 }}
          disabled={saving}
          onChange={(event) => setContent(event.target.value)}
          value={content}
        />
        <Flexbox align={'center'} gap={6} horizontal justify={'flex-end'} wrap={'wrap'}>
          <Flexbox className={styles.prompt}>
            <span className={styles.heading}>{t('input.queue.editHint')}</span>
            {files}
          </Flexbox>
          <Button
            disabled={saving}
            onClick={() => change({ content: item.content, type: 'save' })}
            size={'small'}
          >
            {t('cancel', { ns: 'common' })}
          </Button>
          <Button
            disabled={saving || (!content.trim() && !item.fileIds.length)}
            onClick={() => change({ content, type: 'save' })}
            size={'small'}
            type={'primary'}
          >
            {t('save', { ns: 'common' })}
          </Button>
        </Flexbox>
      </Flexbox>
    );
  }

  return (
    <Flexbox align={'center'} className={styles.row} gap={6} horizontal>
      <Flexbox className={styles.prompt}>
        {item.content && (
          <span className={styles.preview}>{getPastedTextPreview(item.content)}</span>
        )}
        {files}
      </Flexbox>
      <Button
        disabled={saving || (busy && !operationId)}
        onClick={() => change({ operationId: operationId ?? null, type: 'sendNow' })}
        size={'small'}
        title={operationId ? t('input.queue.interrupt') : t('input.queue.sendNow')}
        type={'text'}
      >
        {t('input.queue.sendNow')}
      </Button>
      <ActionIcon
        aria-label={t('edit', { ns: 'common' })}
        disabled={saving}
        icon={Pencil}
        onClick={() => change({ type: 'edit' })}
        title={t('edit', { ns: 'common' })}
      />
      <ActionIcon
        aria-label={t('delete', { ns: 'common' })}
        disabled={saving}
        icon={Trash2}
        onClick={() => change({ type: 'delete' })}
        title={t('delete', { ns: 'common' })}
      />
    </Flexbox>
  );
});

const MessageQueue = memo(() => {
  const { t } = useTranslation('chat');
  const { styles } = useStyles();
  const account = useUserStore(sensitiveAccountScope);
  const enabled = useServerConfigStore((s) => s.featureFlags.enableDurableConversationGeneration);
  const [sessionId, topicId, threadId, group, operationId, busy] = useChatStore((s) => [
    s.activeId,
    s.activeTopicId,
    s.activeThreadId,
    s.activeSessionType === 'group',
    currentQueueTarget(s)?.operationId,
    chatSelectors.isCurrentChatTurnBusy(s),
  ]);
  const scope = { sessionId, threadId, topicId };
  const { data } = useClientDataSWR<QueuedMessage[]>(
    enabled && sessionId && account && !group ? messageQueueKey(account, scope) : null,
    () => conversationGenerationService.listQueuedMessages(scope),
  );
  if (!data?.length) return null;
  const paused = !operationId || data[0].editing;
  return (
    <Flexbox className={styles.panel} gap={4}>
      <Flexbox align={'center'} aria-live={'polite'} className={styles.heading} gap={6} horizontal>
        <Icon icon={ListOrdered} size={15} />
        {t(paused ? 'input.queue.paused' : 'input.queue.title', { count: data.length })}
      </Flexbox>
      <div className={styles.list}>
        {data.map((item) => (
          <QueueRow
            busy={busy}
            item={item}
            key={`${item.id}:${item.revision}`}
            operationId={operationId}
            scope={scope}
          />
        ))}
      </div>
    </Flexbox>
  );
});

export default MessageQueue;
