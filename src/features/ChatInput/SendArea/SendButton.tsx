import { SendButton as Send } from '@lobehub/editor/react';
import { Button } from '@lobehub/ui';
import { createStyles } from 'antd-style';
import isEqual from 'fast-deep-equal';
import { ListPlus } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import StopLoadingIcon from '@/components/StopLoading';

import { selectors, useChatInputStore } from '../store';

const useStyles = createStyles(({ css, prefixCls }) => ({
  stop: css`
    &.${prefixCls}-btn {
      flex: none;
      width: 32px;
      height: 32px;
      padding-inline: 0 !important;
    }
  `,
}));

const SendButton = memo(() => {
  const { styles } = useStyles();
  const { t } = useTranslation('chat');
  const sendMenu = useChatInputStore((s) => s.sendMenu);
  const shape = useChatInputStore((s) => s.sendButtonProps?.shape);
  const { generating, disabled, queueAvailable } = useChatInputStore(
    selectors.sendButtonProps,
    isEqual,
  );
  const [send, handleStop] = useChatInputStore((s) => [s.handleSendButton, s.handleStop]);

  if (generating) {
    return (
      <>
        {queueAvailable && (
          <Button
            disabled={disabled}
            icon={<ListPlus size={16} />}
            onClick={() => send()}
            shape={shape}
            title={t('input.queue.addHint')}
          >
            {t('input.queue.add')}
          </Button>
        )}
        <Button
          aria-label={t('input.stop')}
          className={styles.stop}
          data-testid={'chat-send-stop'}
          icon={<StopLoadingIcon size={24} />}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            handleStop();
          }}
          shape={shape}
          type={'primary'}
        />
      </>
    );
  }

  return (
    <Send
      disabled={disabled}
      generating={false}
      menu={sendMenu as any}
      onClick={() => send()}
      placement={'topRight'}
      shape={shape}
      trigger={['hover']}
    />
  );
});

SendButton.displayName = 'SendButton';

export default SendButton;
