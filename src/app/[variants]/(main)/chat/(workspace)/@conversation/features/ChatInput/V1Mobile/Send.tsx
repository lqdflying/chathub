import { ActionIcon, type ActionIconSize, Button } from '@lobehub/ui';
import { ListPlus, Loader2, SendHorizontal } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

export interface MobileChatSendButtonProps {
  disabled?: boolean;
  loading?: boolean;
  onSend?: () => void;
  onStop?: () => void;
  queueAvailable?: boolean;
}

const MobileChatSendButton = memo<MobileChatSendButtonProps>(
  ({ loading, onStop, onSend, disabled, queueAvailable }) => {
    const { t } = useTranslation('chat');
    const size: ActionIconSize = {
      blockSize: 40,
      size: 17,
    };

    return loading ? (
      <>
        {queueAvailable && (
          <Button
            aria-label={t('input.queue.add')}
            disabled={disabled}
            icon={ListPlus}
            onClick={onSend}
            style={{ flex: 'none', minHeight: 40, minWidth: 44 }}
            title={t('input.queue.addHint')}
            type={'primary'}
          />
        )}
        <ActionIcon
          active
          aria-label={t('input.stop')}
          icon={Loader2}
          onClick={onStop}
          size={size}
          spin
        />
      </>
    ) : (
      <Button
        disabled={disabled}
        icon={SendHorizontal}
        onClick={onSend}
        style={{ flex: 'none', minHeight: 40, minWidth: 44 }}
        type={'primary'}
      />
    );
  },
);

export default MobileChatSendButton;
