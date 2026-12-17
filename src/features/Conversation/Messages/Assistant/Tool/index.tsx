import isEqual from 'fast-deep-equal';
import { CSSProperties, memo, useEffect, useState } from 'react';
import { Flexbox } from 'react-layout-kit';

import AnimatedCollapsed from '@/components/AnimatedCollapsed';
import BuiltinType from '@/features/PluginsUI/Render/BuiltinType';
import { useChatStore } from '@/store/chat';
import { chatSelectors } from '@/store/chat/selectors';
import { isConversationTool } from '@/tools/conversation';
import { DalleManifest } from '@/tools/dalle';
import {
  getServerToolSuccess,
  isPendingServerToolMessage,
  isServerExecutedToolMessage,
} from '@/tools/serverToolStatus';
import { SkillLoaderManifest } from '@/tools/skills';

import Inspectors from './Inspector';
import ToolTitle from './Inspector/ToolTitle';
import Render from './Render';
import ServerToolStatus from './Render/ServerToolStatus';

export interface InspectorProps {
  apiName: string;
  arguments?: string;
  id: string;
  identifier: string;
  index: number;
  messageId: string;
  payload: object;
  style?: CSSProperties;
  type?: string;
}

const Tool = memo<InspectorProps>(
  ({ arguments: requestArgs, apiName, messageId, id, index, identifier, style, payload, type }) => {
    const [showDetail, setShowDetail] = useState(type !== 'mcp');
    const [showPluginRender, setShowPluginRender] = useState(type === 'builtin');
    const isLoading = useChatStore(chatSelectors.isInToolsCalling(messageId, index));
    const interactive =
      identifier === SkillLoaderManifest.identifier || isConversationTool(identifier);
    const isGenerating = useChatStore((s) => interactive && s.chatLoadingIds.includes(messageId));
    const toolMessage = useChatStore(chatSelectors.getMessageByToolCallId(id), isEqual);

    useEffect(() => {
      if (type !== 'mcp') return;

      setTimeout(
        () => {
          setShowDetail(isLoading);
        },
        isLoading ? 1 : 1500,
      );
    }, [isLoading]);

    if (toolMessage && isServerExecutedToolMessage(toolMessage)) {
      if (interactive && toolMessage.plugin?.identifier === identifier && toolMessage.content) {
        if (isLoading || isGenerating) return <ServerToolStatus loading />;
        return (
          <Flexbox style={style}>
            <BuiltinType
              apiName={toolMessage.plugin.apiName}
              arguments={toolMessage.plugin.arguments}
              content={toolMessage.content}
              id={toolMessage.id}
              identifier={toolMessage.plugin.identifier}
            />
          </Flexbox>
        );
      }
      if (toolMessage.plugin?.identifier === DalleManifest.identifier) {
        return (
          <Flexbox gap={8} style={style}>
            <ToolTitle
              apiName={apiName}
              identifier={identifier}
              index={index}
              messageId={messageId}
              toolCallId={id}
            />
            <Render
              apiName={apiName}
              identifier={identifier}
              messageId={messageId}
              requestArgs={requestArgs}
              setShowPluginRender={setShowPluginRender}
              showPluginRender
              toolCallId={id}
              toolIndex={index}
            />
          </Flexbox>
        );
      }

      const status = isPendingServerToolMessage(toolMessage) ? (
        <ServerToolStatus loading />
      ) : (
        <ServerToolStatus
          cancelled={toolMessage.pluginState?.cancelled === true}
          success={getServerToolSuccess(toolMessage)}
        />
      );

      return (
        <Flexbox align={'center'} gap={8} horizontal style={style}>
          <ToolTitle
            apiName={apiName}
            identifier={identifier}
            index={index}
            messageId={messageId}
            toolCallId={id}
          />
          {status}
        </Flexbox>
      );
    }

    return (
      <Flexbox gap={8} style={style}>
        <Inspectors
          apiName={apiName}
          arguments={requestArgs}
          // mcp don't have ui render
          hidePluginUI={type === 'mcp'}
          id={id}
          identifier={identifier}
          index={index}
          messageId={messageId}
          payload={payload}
          setShowPluginRender={setShowPluginRender}
          setShowRender={setShowDetail}
          showPluginRender={showPluginRender}
          showRender={showDetail}
        />
        <AnimatedCollapsed open={showDetail}>
          <Render
            apiName={apiName}
            identifier={identifier}
            messageId={messageId}
            requestArgs={requestArgs}
            setShowPluginRender={setShowPluginRender}
            showPluginRender={showPluginRender}
            toolCallId={id}
            toolIndex={index}
          />
        </AnimatedCollapsed>
      </Flexbox>
    );
  },
);

Tool.displayName = 'AssistantTool';

export default Tool;
