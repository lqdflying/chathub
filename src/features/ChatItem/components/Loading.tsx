import { Icon } from '@lobehub/ui';
import { Loader2 } from 'lucide-react';
import { memo } from 'react';
import { Flexbox } from 'react-layout-kit';

const Loading = memo<{ className: string }>(({ className }) => (
  <Flexbox align={'center'} className={className} justify={'center'}>
    <Icon icon={Loader2} size={{ size: 12, strokeWidth: 3 }} spin />
  </Flexbox>
));

export default Loading;
