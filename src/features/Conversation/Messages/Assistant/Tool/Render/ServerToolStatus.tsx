import { Spin, Typography } from 'antd';
import { CheckCircle2, XCircle } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Flexbox } from 'react-layout-kit';

interface ServerToolStatusProps {
  cancelled?: boolean;
  loading?: boolean;
  success?: boolean;
}

const ServerToolStatus = memo<ServerToolStatusProps>(({ cancelled, loading, success }) => {
  const { t } = useTranslation('tool');

  if (loading) {
    return (
      <Flexbox align={'center'} gap={6} horizontal>
        <Spin size={'small'} />
        <Typography.Text style={{ fontSize: 12 }} type={'secondary'}>
          {t('serverTool.running')}
        </Typography.Text>
      </Flexbox>
    );
  }

  const Icon = success ? CheckCircle2 : XCircle;

  return (
    <Flexbox align={'center'} gap={6} horizontal>
      <Icon
        aria-hidden
        color={success ? 'var(--ant-color-success)' : 'var(--ant-color-error)'}
        size={14}
      />
      <Typography.Text style={{ fontSize: 12 }} type={'secondary'}>
        {t(cancelled ? 'serverTool.cancelled' : success ? 'serverTool.success' : 'serverTool.failed')}
      </Typography.Text>
    </Flexbox>
  );
});

ServerToolStatus.displayName = 'ServerToolStatus';

export default ServerToolStatus;
