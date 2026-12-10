import { BuiltinRenderProps } from '@lobechat/types';
import { Typography } from 'antd';
import { CheckCircle2, XCircle } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Flexbox } from 'react-layout-kit';

import { isToolResultSuccessful } from '@/tools/status';

const WebBrowsing = memo<BuiltinRenderProps>(({ pluginError, pluginState }) => {
  const { t } = useTranslation('tool');
  const success = isToolResultSuccessful(pluginState, pluginError);
  const Icon = success ? CheckCircle2 : XCircle;

  return (
    <Flexbox align={'center'} gap={6} horizontal>
      <Icon
        aria-hidden
        color={success ? 'var(--ant-color-success)' : 'var(--ant-color-error)'}
        size={14}
      />
      <Typography.Text style={{ fontSize: 12 }} type={'secondary'}>
        {t(success ? 'webBrowsing.success' : 'webBrowsing.failed')}
      </Typography.Text>
    </Flexbox>
  );
});

WebBrowsing.displayName = 'WebBrowsing';

export default WebBrowsing;
