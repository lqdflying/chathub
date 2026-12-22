import { Avatar as A } from '@lobehub/ui';
import { type CSSProperties, memo } from 'react';
import { Flexbox } from 'react-layout-kit';

import type { ChatItemStyles } from '../style';
import type { ChatItemProps } from '../type';
import Loading from './Loading';

export interface AvatarProps {
  addon?: ChatItemProps['avatarAddon'];
  alt?: string;
  avatar: ChatItemProps['avatar'];
  loading?: ChatItemProps['loading'];
  onClick?: ChatItemProps['onAvatarClick'];
  size: number;
  style?: CSSProperties;
  styles: Pick<ChatItemStyles, 'avatarContainer' | 'avatarGroupContainer' | 'loading'>;
  unoptimized?: boolean;
}

const Avatar = memo<AvatarProps>(
  ({ loading, avatar, unoptimized, addon, onClick, size, style, styles, alt }) => {
    const avatarContent = (
      <div className={styles.avatarContainer} style={style}>
        <A
          alt={alt || avatar.title}
          animation={loading}
          avatar={avatar.avatar}
          background={avatar.backgroundColor}
          onClick={onClick}
          size={size}
          title={avatar.title}
          unoptimized={unoptimized}
        />
        {loading && <Loading className={styles.loading} />}
      </div>
    );

    if (!addon) return avatarContent;
    return (
      <Flexbox align={'center'} className={styles.avatarGroupContainer} gap={8}>
        {avatarContent}
        {addon}
      </Flexbox>
    );
  },
);

export default Avatar;
