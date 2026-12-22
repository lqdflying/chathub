import { App } from 'antd';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import BlockingPages from '@/components/BlockingPages';
import { useFileStore } from '@/store/file';

export const useConfirmFileDeletion = () => {
  const { t } = useTranslation('components');
  const { message, modal } = App.useApp();
  const [removeFile, removeFiles] = useFileStore((s) => [s.removeFileItem, s.removeFiles]);

  return useCallback(
    (target: string | string[], onDeleted?: () => void) => {
      const count = Array.isArray(target) ? target.length : 1;
      modal.confirm({
        okButtonProps: { danger: true },
        onOk: async () => {
          const blocked = Array.isArray(target)
            ? await removeFiles(target)
            : await removeFile(target);
          if (!blocked) return;
          if (blocked.length) {
            modal.warning({
              content: <BlockingPages references={blocked} />,
              title: t('FileManager.actions.deleteBlocked'),
            });
            return;
          }
          onDeleted?.();
          message.success(t('FileManager.actions.deleteSuccess'));
        },
        title:
          count === 1
            ? t('FileManager.actions.confirmDelete')
            : t('FileManager.actions.confirmDeleteMultiFiles', { count }),
      });
    },
    [message, modal, removeFile, removeFiles, t],
  );
};
