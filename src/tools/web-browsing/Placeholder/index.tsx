import { BuiltinPlaceholderProps } from '@lobechat/types';
import { Spin, Typography } from 'antd';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Flexbox } from 'react-layout-kit';

import { WebBrowsingApiName } from '@/tools/web-browsing';

const Placeholder = memo<BuiltinPlaceholderProps>(({ apiName }) => {
  const { t } = useTranslation('tool');
  const searching = apiName === WebBrowsingApiName.search;

  return (
    <Flexbox align={'center'} gap={6} horizontal>
      <Spin size={'small'} />
      <Typography.Text style={{ fontSize: 12 }} type={'secondary'}>
        {t(searching ? 'webBrowsing.searching' : 'webBrowsing.reading')}
      </Typography.Text>
    </Flexbox>
  );
});

Placeholder.displayName = 'WebBrowsingPlaceholder';

export default Placeholder;
