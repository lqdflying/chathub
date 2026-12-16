import { ActionIcon, Dropdown, Icon, type MenuProps } from '@lobehub/ui';
import { App } from 'antd';
import { Download, FileJson, MoreVertical } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useIsMobile } from '@/hooks/useIsMobile';
import { useChatStore } from '@/store/chat';
import { ResultFileCard } from '@/tools/sandbox/Render/components/ResultFileItem';

interface TopicMenuProps {
  id?: string;
  items?: MenuProps['items'];
  showMore?: boolean;
  title: string;
}

const TopicMenu = ({ id, items = [], showMore, title }: TopicMenuProps) => {
  const { t } = useTranslation(['topic', 'common']);
  const mobile = useIsMobile();
  const { modal } = App.useApp();
  const createTopicExportFile = useChatStore((s) => s.createTopicExportFile);
  const exportTopic = useChatStore((s) => s.exportTopic);
  if (!showMore && !mobile) return null;

  const showExportLink = async () => {
    const file = await createTopicExportFile(id, title);
    if (!file) return;
    modal.info({
      centered: true,
      content: (
        <>
          <p>{t('actions.exportLinkNotice')}</p>
          <ResultFileCard {...file} />
        </>
      ),
      icon: null,
      title: t('actions.exportLinkTitle'),
    });
  };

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
          {
            icon: <Icon icon={FileJson} />,
            key: 'exportLink',
            label: t('actions.exportLink'),
            onClick: showExportLink,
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
