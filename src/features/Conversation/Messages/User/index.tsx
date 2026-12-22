import { UIChatMessage } from '@lobechat/types';
import { Tag } from '@lobehub/ui';
import { useResponsive } from 'antd-style';
import { ReactNode, memo, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Flexbox } from 'react-layout-kit';

import Avatar from '@/features/ChatItem/components/Avatar';
import BorderSpacing from '@/features/ChatItem/components/BorderSpacing';
import MessageContent from '@/features/ChatItem/components/MessageContent';
import Title from '@/features/ChatItem/components/Title';
import { useStyles } from '@/features/ChatItem/style';
import { markdownElements } from '@/features/Conversation/MarkdownElements';
import {
  GENERATING_MARKDOWN_THROTTLE_DESKTOP_MS,
  GENERATING_MARKDOWN_THROTTLE_MOBILE_MS,
  useThrottledMarkdownValue,
} from '@/hooks/useThrottledMarkdownValue';
import { useUserAvatar } from '@/hooks/useUserAvatar';
import { useAgentStore } from '@/store/agent';
import { agentChatConfigSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { chatSelectors } from '@/store/chat/selectors';
import { useSessionStore } from '@/store/session';
import { sessionSelectors } from '@/store/session/selectors';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import { renderCodeBlockActions, renderCodeBlockBody } from '../../components/CodeBlockActions';
import MarkdownTable from '../../components/MarkdownTable';
import { useDoubleClickEdit } from '../../hooks/useDoubleClickEdit';
import { applyLightScrollMarkdownProps } from '../../utils/lightScrollMarkdown';
import { MessageActions } from '../MessageActions';
import { UserActionsBar } from './Actions';
import { UserBelowMessage } from './BelowMessage';
import { UserMessageExtra } from './Extra';
import { MarkdownRender as UserMarkdownRender } from './MarkdownRender';
import { UserMessageContent } from './MessageContent';

interface UserMessageProps extends UIChatMessage {
  disableEditing?: boolean;
  index: number;
  isScrolling?: boolean;
}

const rehypePlugins = markdownElements
  .filter((s) => s.scope !== 'assistant')
  .map((element) => element.rehypePlugin)
  .filter(Boolean);

const remarkPlugins = markdownElements
  .filter((s) => s.scope !== 'assistant')
  .map((element) => element.remarkPlugin)
  .filter(Boolean);

const UserMessage = memo<UserMessageProps>((props) => {
  const {
    id,
    ragQuery,
    content,
    createdAt,
    error,
    role,
    index,
    extra,
    disableEditing,
    targetId,
    isScrolling,
  } = props;

  const { t } = useTranslation('chat');
  const { mobile } = useResponsive();
  const avatar = useUserAvatar();
  const title = useUserStore(userProfileSelectors.displayUserName);

  const displayMode = useAgentStore(agentChatConfigSelectors.displayMode);

  const [editing, generating, isInRAGFlow] = useChatStore((s) => [
    chatSelectors.isMessageEditing(id)(s),
    chatSelectors.isMessageGenerating(id)(s),
    chatSelectors.isMessageInRAGFlow(id)(s),
  ]);

  const loading = isInRAGFlow || generating;

  // Get target name for DM indicator
  const userName = useUserStore(userProfileSelectors.nickName) || 'User';
  const agents = useSessionStore(sessionSelectors.currentGroupAgents);

  const dmIndicator = useMemo(() => {
    if (!targetId) return undefined;

    let targetName = targetId;
    if (targetId === 'user') {
      targetName = userName;
    } else {
      const targetAgent = agents?.find((agent) => agent.id === targetId);
      targetName = targetAgent?.title || targetId;
    }

    return <Tag>{t('dm.visibleTo', { target: targetName })}</Tag>;
  }, [targetId, userName, agents, t]);

  const placement = displayMode === 'chat' ? 'right' : 'left';
  const variant = displayMode === 'chat' ? 'bubble' : 'docs';

  const avatarSize = mobile ? 32 : 40;
  const { styles } = useStyles({
    avatarSize,
    editing,
    placement,
    primary: true,
    showTitle: false,
    time: createdAt,
    variant,
  });

  const onDoubleClick = useDoubleClickEdit({ disableEditing, error, id, index, role });

  const displayContent = useThrottledMarkdownValue(
    content,
    generating && !editing,
    mobile ? GENERATING_MARKDOWN_THROTTLE_MOBILE_MS : GENERATING_MARKDOWN_THROTTLE_DESKTOP_MS,
  );

  const renderMessage = useCallback(
    (editableContent: ReactNode) => (
      <UserMessageContent {...props} editableContent={editableContent} />
    ),
    [id, props.fileList, props.imageList, props.videoList],
  );

  const components = useMemo(
    () => ({
      ...Object.fromEntries(
        markdownElements.map((element) => {
          const Component = element.Component;

          return [element.tag, (props: any) => <Component {...props} id={id} />];
        }),
      ),
      table: MarkdownTable,
    }),
    [id],
  );

  const markdownProps = useMemo(
    () =>
      applyLightScrollMarkdownProps(
        {
          componentProps: {
            highlight: {
              actionsRender: renderCodeBlockActions,
              bodyRender: renderCodeBlockBody,
            },
          },
          components,
          customRender: (dom: ReactNode, { text }: { text: string }) => (
            <UserMarkdownRender displayMode={displayMode} dom={dom} id={id} text={text} />
          ),
          enableGithubAlert: true,
          rehypePlugins,
          remarkPlugins,
        },
        isScrolling,
      ),
    [components, displayMode, id, isScrolling],
  );

  return (
    <Flexbox
      className={styles.container}
      direction={placement === 'left' ? 'horizontal' : 'horizontal-reverse'}
      gap={mobile ? 6 : 12}
    >
      <Avatar
        alt={title}
        avatar={{ avatar, title }}
        loading={loading}
        size={avatarSize}
        style={{ marginTop: 6 }}
        styles={styles}
      />
      <Flexbox
        align={placement === 'left' ? 'flex-start' : 'flex-end'}
        className={styles.messageContainer}
      >
        <Title
          avatar={{ avatar, title }}
          className={styles.name}
          placement={placement}
          showTitle={false}
          time={createdAt}
          titleAddon={dmIndicator}
        />
        <Flexbox
          align={placement === 'left' ? 'flex-start' : 'flex-end'}
          className={styles.messageContent}
          direction={placement === 'left' ? 'horizontal' : 'horizontal-reverse'}
          gap={8}
        >
          <Flexbox flex={1} style={{ maxWidth: '100%', minWidth: 0 }}>
            <MessageContent
              editing={editing}
              id={id}
              markdownProps={markdownProps}
              message={displayContent}
              messageExtra={<UserMessageExtra content={content} extra={extra} id={id} />}
              onDoubleClick={onDoubleClick}
              renderMessage={renderMessage}
              styles={styles}
            />
          </Flexbox>

          {!disableEditing && !editing && (
            <MessageActions
              className={styles.actions}
              eager={!!(mobile || error)}
              label={t('input.more')}
            >
              <UserActionsBar data={props} id={id} index={index} />
            </MessageActions>
          )}
        </Flexbox>
        {ragQuery && ragQuery !== content && <UserBelowMessage id={id} ragQuery={ragQuery} />}
      </Flexbox>
      {mobile && variant === 'bubble' && <BorderSpacing borderSpacing={32} />}
    </Flexbox>
  );
});

export default UserMessage;
