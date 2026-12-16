import { ActionIcon, Dropdown, Icon, type MenuProps } from '@lobehub/ui';
import { Download, MoreVertical } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useIsMobile } from '@/hooks/useIsMobile';
import { useChatStore } from '@/store/chat';

interface TopicMenuProps {
  id?: string;
  items?: MenuProps['items'];
  showMore?: boolean;
  title: string;
}

const TopicMenu = ({ id, items = [], showMore, title }: TopicMenuProps) => {
  const { t } = useTranslation(['topic', 'common']);
  const mobile = useIsMobile();
  const exportTopic = useChatStore((s) => s.exportTopic);
  if (!showMore && !mobile) return null;

  return (
    <Dropdown
      arrow={false}
      menu={{
        items: [
          {
            icon: <Icon icon={Download} />,
            key: 'export',
            label: t('actions.export'),
            onClick: () => exportTopic(id, title),
          },
          ...items,
        ],
        onClick: ({ domEvent }) => domEvent.stopPropagation(),
      }}
      trigger={['click']}
    >
      <ActionIcon
        aria-label={t('tab.more', { ns: 'common' })}
        className="topic-more"
        icon={MoreVertical}
        onClick={(e) => e.stopPropagation()}
        size={'small'}
      />
    </Dropdown>
  );
};

export default TopicMenu;
