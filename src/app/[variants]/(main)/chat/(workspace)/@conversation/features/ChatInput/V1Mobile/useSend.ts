import { SendMessageParams } from '@lobechat/types';
import { useAnalytics } from '@lobehub/analytics/react';
import { useCallback, useMemo } from 'react';

import {
  MAIN_PASTED_TEXT_SCOPE,
  clearPendingPastedTexts,
  joinInputWithPendingPastedTexts,
  selectPastedTextCount,
  usePastedTextStore,
} from '@/features/ChatInput/pastedText';
import { useGeminiChineseWarning } from '@/hooks/useGeminiChineseWarning';
import { getAgentStoreState } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { chatSelectors, topicSelectors } from '@/store/chat/selectors';
import { currentQueueTarget, isSubmittingQueuedMessage } from '@/store/chat/utils/messageQueue';
import { fileChatSelectors, useFileStore } from '@/store/file';
import { getSkillSelectionKey, getSkillStoreState, skillSelectors } from '@/store/skill';
import { getUserStoreState } from '@/store/user';

import { queueComposerMessage } from '../queueComposerMessage';

export type UseSendMessageParams = Pick<
  SendMessageParams,
  'onlyAddUserMessage' | 'isWelcomeQuestion'
>;

export const useSendMessage = () => {
  const [sendMessage, sendGroupMessage, updateInputMessage] = useChatStore((s) => [
    s.sendMessage,
    s.sendGroupMessage,
    s.updateInputMessage,
  ]);
  const { analytics } = useAnalytics();
  const checkGeminiChineseWarning = useGeminiChineseWarning();

  const clearChatUploadFileList = useFileStore((s) => s.clearChatUploadFileList);

  const isUploadingFiles = useFileStore(fileChatSelectors.isUploadingFiles);
  const isSendButtonDisabledByMessage = useChatStore(chatSelectors.isSendButtonDisabledByMessage);

  const queueAvailable = useChatStore((s) => Boolean(currentQueueTarget(s)));
  const submitting = useChatStore(isSubmittingQueuedMessage);
  const hasText = useChatStore((s) => !!s.inputMessage.trim());
  const hasFiles = useFileStore((s) => fileChatSelectors.chatUploadFileList(s).length > 0);
  const pastedCount = usePastedTextStore(selectPastedTextCount(MAIN_PASTED_TEXT_SCOPE));
  const canSend =
    !isUploadingFiles &&
    !submitting &&
    (queueAvailable ? hasText || hasFiles || pastedCount > 0 : !isSendButtonDisabledByMessage);

  const send = useCallback(
    async (params: UseSendMessageParams = {}) => {
      const store = useChatStore.getState();
      const target = currentQueueTarget(store);
      if (
        isSubmittingQueuedMessage(store) ||
        (chatSelectors.isCurrentChatTurnBusy(store) &&
          (!target || params.onlyAddUserMessage || params.isWelcomeQuestion))
      )
        return;

      // if uploading file or send button is disabled by message, then we should not send the message
      const isUploadingFiles = fileChatSelectors.isUploadingFiles(useFileStore.getState());
      const isSendButtonDisabledByMessage = chatSelectors.isSendButtonDisabledByMessage(
        useChatStore.getState(),
      );

      const canSend = !isUploadingFiles && (target || !isSendButtonDisabledByMessage);
      if (!canSend) return;

      const inputMessage = joinInputWithPendingPastedTexts(
        store.inputMessage,
        MAIN_PASTED_TEXT_SCOPE,
      );
      const selectionKey = getSkillSelectionKey({
        sessionId: store.activeId,
        threadId: store.activeThreadId,
        topicId: store.activeTopicId,
      });
      const skillState = getSkillStoreState();
      const installedSkillIds = new Set(
        skillState.installedSkills.map(({ identifier }) => identifier),
      );
      const activatedSkillIds = skillSelectors
        .selectedSkillIds(
          selectionKey,
          store.topicMaps?.[store.activeId]?.find((topic) => topic.id === store.activeTopicId)
            ?.metadata?.skillIds,
        )(skillState)
        .filter((id) => installedSkillIds.has(id));

      const fileList = fileChatSelectors.chatUploadFileList(useFileStore.getState());
      // if there is no message and no image, then we should not send the message
      if (!inputMessage && fileList.length === 0) return;

      // Check for Chinese text warning with Gemini model
      const agentStore = getAgentStoreState();
      const currentModel = agentSelectors.currentAgentModel(agentStore);
      const shouldContinue = await checkGeminiChineseWarning({
        model: currentModel,
        prompt: inputMessage,
        scenario: 'chat',
      });

      if (!shouldContinue) return;

      if (target) {
        const accepted = await queueComposerMessage({
          activatedSkillIds,
          files: fileList,
          message: inputMessage,
          operationId: target.operationId,
        });
        if (!accepted) return;
      } else if (chatSelectors.isCurrentChatTurnBusy(useChatStore.getState())) {
        return;
      } else if (store.activeSessionType === 'group') {
        if (!store.activeId) return;

        sendGroupMessage({
          files: fileList,
          groupId: store.activeId,
          message: inputMessage,
          metadata: activatedSkillIds.length
            ? { skills: { activated: activatedSkillIds } }
            : undefined,
          onlyAddUserMessage: params.onlyAddUserMessage,
        });
      } else {
        sendMessage({
          activatedSkillIds,
          files: fileList,
          message: inputMessage,
          ...params,
        });
      }

      updateInputMessage('');
      clearChatUploadFileList();
      clearPendingPastedTexts(MAIN_PASTED_TEXT_SCOPE);
      if (target) return;

      // 获取分析数据
      const userStore = getUserStoreState();

      // 直接使用现有数据结构判断消息类型
      const hasImages = fileList.some((file) => file.file?.type?.startsWith('image'));
      const messageType = fileList.length === 0 ? 'text' : hasImages ? 'image' : 'file';

      analytics?.track({
        name: store.activeSessionType === 'group' ? 'send_group_message' : 'send_message',
        properties: {
          chat_id: store.activeId || 'unknown',
          current_topic: topicSelectors.currentActiveTopic(store)?.title || null,
          has_attachments: fileList.length > 0,
          history_message_count: chatSelectors.activeBaseChats(store).length,
          message: inputMessage,
          message_length: inputMessage.length,
          message_type: messageType,
          selected_model: agentSelectors.currentAgentModel(agentStore),
          session_id: store.activeId || 'inbox', // 当前活跃的会话ID
          user_id: userStore.user?.id || 'anonymous',
        },
      });
      // const hasSystemRole = agentSelectors.hasSystemRole(useAgentStore.getState());
      // const agentSetting = useAgentStore.getState().agentSettingInstance;

      // // if there is a system role, then we need to use agent setting instance to autocomplete agent meta
      // if (hasSystemRole && !!agentSetting) {
      //   agentSetting.autocompleteAllMeta();
      // }
    },
    [
      analytics,
      checkGeminiChineseWarning,
      clearChatUploadFileList,
      sendGroupMessage,
      sendMessage,
      updateInputMessage,
    ],
  );

  return useMemo(() => ({ canSend, queueAvailable, send }), [canSend, queueAvailable, send]);
};
