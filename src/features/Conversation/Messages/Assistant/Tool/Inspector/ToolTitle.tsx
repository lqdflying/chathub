import { Icon } from '@lobehub/ui';
import { createStyles } from 'antd-style';
import isEqual from 'fast-deep-equal';
import { ChevronRight } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Flexbox } from 'react-layout-kit';

import { LOBE_PROVIDER_BUILTIN_IDENTIFIER } from '@lobechat/context-engine';

import { useChatStore } from '@/store/chat';
import { chatSelectors } from '@/store/chat/selectors';
import { pluginHelpers, useToolStore } from '@/store/tool';
import { toolSelectors } from '@/store/tool/selectors';
import { shinyTextStylish } from '@/styles/loading';
import { MemoryManifest } from '@/tools/memory';
import {
  LegacyCodeInterpreterIdentifier,
  SandboxIdentifier,
  isSandboxToolIdentifier,
} from '@/tools/sandbox/const';
import { SkillLoaderManifest } from '@/tools/skills';
import { TopicHistoryIdentifier } from '@/tools/topicHistory';
import { WebBrowsingManifest } from '@/tools/web-browsing';

import BuiltinPluginTitle from './BuiltinPluginTitle';

export const useStyles = createStyles(({ css, token }) => ({
  apiName: css`
    overflow: hidden;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 1;

    font-family: ${token.fontFamilyCode};
    font-size: 12px;
    text-overflow: ellipsis;
  `,

  shinyText: shinyTextStylish(token),
}));

interface ToolTitleProps {
  apiName: string;
  identifier: string;
  index: number;
  messageId: string;
  toolCallId: string;
}

const ToolTitle = memo<ToolTitleProps>(({ identifier, messageId, index, apiName, toolCallId }) => {
  const { t } = useTranslation('plugin');
  const { styles } = useStyles();

  const isLoading = useChatStore(chatSelectors.isToolApiNameShining(messageId, index, toolCallId));

  const pluginMeta = useToolStore(toolSelectors.getMetaById(identifier), isEqual);

  const plugins = useMemo(
    () => [
      {
        apiName: t(`search.apiName.${apiName}`, apiName),
        // icon: <Icon icon={Globe} size={13} />,
        id: WebBrowsingManifest.identifier,
        title: t('search.title'),
      },
      {
        apiName: t(`topicHistory.apiName.${apiName}`, apiName),
        id: TopicHistoryIdentifier,
        title: t('topicHistory.title'),
      },
      {
        apiName: t(`memory.apiName.${apiName}`, apiName),
        id: MemoryManifest.identifier,
        title: t('memory.title'),
      },
      ...[SandboxIdentifier, LegacyCodeInterpreterIdentifier].map((id) => ({
        apiName: t(`sandbox.apiName.${apiName}`, apiName),
        id,
        title: t('sandbox.title'),
      })),
      {
        apiName: t(`skillLoader.apiName.${apiName}`, apiName),
        id: SkillLoaderManifest.identifier,
        title: t('skillLoader.title'),
      },
      {
        apiName,
        id: LOBE_PROVIDER_BUILTIN_IDENTIFIER,
        title: t('moonshotBuiltinWebSearch.title', { defaultValue: 'Kimi web search' }),
      },
    ],
    [apiName, t],
  );

  // A Sandbox Hub profile shows its own name; a removed or turned-off one
  // still renders as a Sandbox.
  const builtinPluginTitle =
    plugins.find((item) => item.id === identifier) ??
    (isSandboxToolIdentifier(identifier)
      ? {
          apiName: t(`sandbox.apiName.${apiName}`, apiName),
          id: identifier,
          title: pluginMeta?.title || t('sandbox.title'),
        }
      : undefined);

  if (!!builtinPluginTitle) {
    return (
      <BuiltinPluginTitle
        {...builtinPluginTitle}
        identifier={identifier}
        index={index}
        messageId={messageId}
        toolCallId={toolCallId}
      />
    );
  }

  const pluginTitle = pluginHelpers.getPluginTitle(pluginMeta) ?? t('unknownPlugin');

  return (
    <Flexbox align={'center'} className={isLoading ? styles.shinyText : ''} gap={6} horizontal>
      <div>{pluginTitle}</div> <Icon icon={ChevronRight} />
      <span className={styles.apiName}>{apiName}</span>
    </Flexbox>
  );
});

export default ToolTitle;
