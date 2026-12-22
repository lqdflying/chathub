import { t } from 'i18next';
import React from 'react';
import { useTranslation } from 'react-i18next';

import { modal } from '@/components/AntdStaticMethods';
import { pageRoot } from '@/tools/knowledge/model';
import type { FilePageReference } from '@/types/files';

export default function BlockingPages({ references }: { references: FilePageReference[] }) {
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

export const showBlockingPages = (references: FilePageReference[]) => {
  modal.warning({
    content: <BlockingPages references={references} />,
    title: t('FileManager.actions.deleteBlocked', { ns: 'components' }),
  });
};
