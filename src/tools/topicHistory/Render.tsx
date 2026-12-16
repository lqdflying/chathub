import type { BuiltinRenderProps } from '@lobechat/types';
import { Typography } from 'antd';
import { useTranslation } from 'react-i18next';

const TopicHistoryRender = ({ content }: BuiltinRenderProps<{ error?: string }>) => {
  const { t } = useTranslation('tool');
  return (
    <Typography.Text type="secondary">
      {t(content?.error ? 'serverTool.failed' : 'serverTool.success')}
    </Typography.Text>
  );
};

export default TopicHistoryRender;
