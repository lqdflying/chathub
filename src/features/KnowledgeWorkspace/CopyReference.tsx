import { copyToClipboard } from '@lobehub/ui';
import { Button, Dropdown } from 'antd';
import { Copy, Ellipsis, Link2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { message } from '@/components/AntdStaticMethods';
import { type KnowledgeReference, referenceId, referencePath } from '@/helpers/knowledgeReference';

export function useCopyActions() {
  const { t } = useTranslation('file', { keyPrefix: 'workspace' });
  const copy = async (value: string) => {
    try {
      await copyToClipboard(value);
      message.success(t('copied'));
    } catch {
      message.error(t('failed'));
    }
  };
  return (ref: KnowledgeReference) => [
    {
      icon: <Link2 size={15} />,
      key: 'copyLink',
      label: t('copyLink'),
      onClick: () => copy(new URL(referencePath(ref), window.location.origin).href),
    },
    {
      icon: <Copy size={15} />,
      key: 'copyId',
      label: t('copyId'),
      onClick: () => copy(referenceId(ref)),
    },
  ];
}

export default function CopyReference(ref: KnowledgeReference) {
  const actions = useCopyActions();
  const { t } = useTranslation('file', { keyPrefix: 'workspace' });
  return (
    <Dropdown
      menu={{ items: actions(ref), onClick: ({ domEvent }) => domEvent.stopPropagation() }}
      trigger={['click']}
    >
      <Button
        aria-label={t('more')}
        icon={<Ellipsis size={16} />}
        onClick={(event) => event.stopPropagation()}
        size="small"
        type="text"
      />
    </Dropdown>
  );
}
