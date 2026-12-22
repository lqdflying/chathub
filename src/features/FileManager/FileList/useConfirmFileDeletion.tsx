import { App } from 'antd';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useFileStore } from '@/store/file';
import { pageRoot } from '@/tools/knowledge/model';
import type { FilePageReference } from '@/types/files';

function BlockingPages({ references }: { references: FilePageReference[] }) {
  const { t } = useTranslation('components');
  const groups = new Map<string, FilePageReference[]>();
  for (const item of references) {
    const pages = groups.get(item.fileId);
    if (pages) pages.push(item);
    else groups.set(item.fileId, [item]);
  }

  return (
    <>
      <p>{t('FileManager.actions.deleteBlockedHelp')}</p>
      <div style={{ maxHeight: '45dvh', overflowWrap: 'anywhere', overflowY: 'auto' }}>
        {[...groups].map(([fileId, pages]) => (
          <div key={fileId}>
            <strong>{pages[0].fileName}</strong>
            <ul>
              {pages.map(({ deleted, pageId, title }) => (
                <li key={pageId}>
                  <a href={pageRoot + encodeURIComponent(pageId)} rel="noopener" target="_blank">
                    {title}
                  </a>
                  {deleted && ' (' + t('FileManager.actions.inTrash') + ')'}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </>
  );
}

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
