'use client';

import { Skeleton } from 'antd';
import { useTheme } from 'antd-style';
import { TextAreaRef } from 'antd/es/input/TextArea';
import { memo, useRef, useState } from 'react';
import { Flexbox } from 'react-layout-kit';

import DragUpload from '@/components/DragUpload';
import { ActionKeys } from '@/features/ChatInput/ActionBar/config';
import { MOBILE_CHAT_LEFT_ACTIONS } from '@/features/ChatInput/ActionBar/presets';
import MessageQueue from '@/features/ChatInput/MessageQueue';
import { useClearPastedTextsOnChatChange } from '@/features/ChatInput/pastedText';
import PastedTextList from '@/features/ChatInput/pastedText/PastedTextList';
import { useInitAgentConfig } from '@/hooks/useInitAgentConfig';
import { useChatStore } from '@/store/chat';
import { aiChatSelectors, chatSelectors } from '@/store/chat/selectors';
import { useFileStore } from '@/store/file';

import ActionBar from './ActionBar';
import Files from './Files';
import InputArea from './InputArea';
import SendButton from './Send';
import { useSendMessage } from './useSend';

const defaultRightActions: ActionKeys[] = ['saveTopic', 'clear'];

const MobileChatInput = memo(() => {
  const theme = useTheme();
  const ref = useRef<TextAreaRef>(null);
  const [expand, setExpand] = useState<boolean>(false);
  const { send: sendMessage, canSend, queueAvailable } = useSendMessage();
  const { isLoading } = useInitAgentConfig();
  useClearPastedTextsOnChatChange();

  const [loading, value, onInput, onStop] = useChatStore((s) => [
    // pre-send compaction is stoppable too, so surface it as loading
    s.activeSessionType === 'group'
      ? chatSelectors.isAIGenerating(s) || aiChatSelectors.isCurrentPreSendCompacting(s)
      : chatSelectors.isCurrentChatTurnBusy(s),
    s.inputMessage,
    s.updateInputMessage,
    s.stopGenerateMessage,
  ]);
  const uploadChatFiles = useFileStore((s) => s.uploadChatFiles);

  return (
    <>
      {/* kept out of topAddons: they render twice when expanded, so each paste would upload twice */}
      <DragUpload onUploadFiles={uploadChatFiles} />
      <InputArea
        expand={expand}
        onInput={onInput}
        onSend={() => {
          setExpand(false);

          sendMessage();
        }}
        pastedAddons={
          <>
            <MessageQueue />
            <PastedTextList />
          </>
        }
        ref={ref}
        setExpand={setExpand}
        style={{
          background: theme.colorBgContainer,
          top: expand ? 0 : undefined,
          width: '100%',
          zIndex: 101,
        }}
        textAreaRightAddons={
          <SendButton
            disabled={!canSend}
            loading={loading}
            onSend={() => sendMessage()}
            onStop={() => onStop({ threadId: useChatStore.getState().activeThreadId ?? null })}
            queueAvailable={queueAvailable}
          />
        }
        topAddons={
          isLoading ? (
            <Flexbox paddingInline={8}>
              <Skeleton.Button active block size={'small'} />
            </Flexbox>
          ) : (
            <>
              <Files />
              <ActionBar
                leftActions={MOBILE_CHAT_LEFT_ACTIONS}
                padding={'0 8px'}
                rightActions={defaultRightActions}
              />
            </>
          )
        }
        value={value}
      />
    </>
  );
});

MobileChatInput.displayName = 'MobileChatInput';

export default MobileChatInput;
