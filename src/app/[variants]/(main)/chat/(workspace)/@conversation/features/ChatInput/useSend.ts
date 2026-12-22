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
import { getChatStoreState, useChatStore } from '@/store/chat';
import { aiChatSelectors, chatSelectors, topicSelectors } from '@/store/chat/selectors';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { currentQueueTarget, isSubmittingQueuedMessage } from '@/store/chat/utils/messageQueue';
import { fileChatSelectors, useFileStore } from '@/store/file';
import { mentionSelectors, useMentionStore } from '@/store/mention';
import { useSessionStore } from '@/store/session';
import { sessionMetaSelectors } from '@/store/session/selectors';
import { getSkillSelectionKey, getSkillStoreState, skillSelectors } from '@/store/skill';
import { getUserStoreState } from '@/store/user';

import { queueComposerMessage } from './queueComposerMessage';

export interface UseSendMessageParams {
  isWelcomeQuestion?: boolean;
  onlyAddAIMessage?: boolean;
  onlyAddUserMessage?: boolean;
}

export type UseSendGroupMessageParams = UseSendMessageParams & {
  targetMemberId?: string;
};

export const useSend = () => {
  const [
    isContentEmpty,
    sendMessage,
    addAIMessage,
    stopGenerateMessage,
    cancelSendMessageInServer,
    turnBusy,
    isSendButtonDisabledByMessage,
    isSendingMessage,
    queueAvailable,
    submitting,
  ] = useChatStore((s) => [
    !s.inputMessage.trim(),
    s.sendMessage,
    s.addAIMessage,
    s.stopGenerateMessage,
    s.cancelSendMessageInServer,
    chatSelectors.isCurrentChatTurnBusy(s),
    chatSelectors.isSendButtonDisabledByMessage(s),
    aiChatSelectors.isCurrentSendMessageLoading(s),
    Boolean(currentQueueTarget(s)),
    isSubmittingQueuedMessage(s),
  ]);
  const { analytics } = useAnalytics();
  const checkGeminiChineseWarning = useGeminiChineseWarning();

  // 使用订阅以保持最新文件列表
  const reactiveFileList = useFileStore(fileChatSelectors.chatUploadFileList);
  const [isUploadingFiles, clearChatUploadFileList] = useFileStore((s) => [
    fileChatSelectors.isUploadingFiles(s),
    s.clearChatUploadFileList,
  ]);

  const pastedCount = usePastedTextStore(selectPastedTextCount(MAIN_PASTED_TEXT_SCOPE));
  const isInputEmpty = isContentEmpty && reactiveFileList.length === 0 && pastedCount === 0;

  const canNotSend =
    isInputEmpty ||
    isUploadingFiles ||
    submitting ||
    (!queueAvailable && (isSendButtonDisabledByMessage || isSendingMessage));

  const handleSend = async (params: UseSendMessageParams = {}) => {
    if (canNotSend) return;

    const store = useChatStore.getState();
    const mainInputEditor = store.mainInputEditor;

    if (!mainInputEditor) {
      console.warn('not found mainInputEditor instance');
      return;
    }

    const target = currentQueueTarget(store);
    if (
      isSubmittingQueuedMessage(store) ||
      (chatSelectors.isCurrentChatTurnBusy(store) &&
        (!target ||
          params.onlyAddAIMessage ||
          params.onlyAddUserMessage ||
          params.isWelcomeQuestion))
    )
      return;

    const inputMessage = store.inputMessage;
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
    const messageToSend = joinInputWithPendingPastedTexts(inputMessage, MAIN_PASTED_TEXT_SCOPE);
    // 发送时再取一次最新的文件列表，防止闭包拿到旧值
    const fileList = fileChatSelectors.chatUploadFileList(useFileStore.getState());

    // if there is no message and no image, then we should not send the message
    if (!messageToSend && fileList.length === 0) return;

    // Check for Chinese text warning with Gemini model
    const agentStore = getAgentStoreState();
    const currentModel = agentSelectors.currentAgentModel(agentStore);
    const shouldContinue = await checkGeminiChineseWarning({
      model: currentModel,
      prompt: messageToSend,
      scenario: 'chat',
    });

    if (!shouldContinue) return;

    if (target) {
      const accepted = await queueComposerMessage({
        activatedSkillIds,
        files: fileList,
        message: messageToSend,
        operationId: target.operationId,
      });
      if (!accepted) return;
    } else if (chatSelectors.isCurrentChatTurnBusy(useChatStore.getState())) {
      return;
    } else if (params.onlyAddAIMessage) {
      addAIMessage();
    } else {
      sendMessage({ activatedSkillIds, files: fileList, message: messageToSend, ...params });
    }

    clearChatUploadFileList();
    clearPendingPastedTexts(MAIN_PASTED_TEXT_SCOPE);
    const current = useChatStore.getState();
    if (
      target &&
      (current.activeId !== store.activeId ||
        current.activeTopicId !== store.activeTopicId ||
        current.activeThreadId !== store.activeThreadId)
    ) {
      mainInputEditor.clearContent();
      current.updateInputMessage('');
      return;
    }
    mainInputEditor.setExpand(false);
    mainInputEditor.clearContent();
    mainInputEditor.focus();
    if (target) return;

    // 获取分析数据
    const userStore = getUserStoreState();

    // 直接使用现有数据结构判断消息类型（支持 video）
    const hasImages = fileList.some((file) => file.file?.type?.startsWith('image'));
    const hasVideos = fileList.some((file) => file.file?.type?.startsWith('video'));
    const messageType =
      fileList.length === 0 ? 'text' : hasVideos ? 'video' : hasImages ? 'image' : 'file';

    analytics?.track({
      name: 'send_message',
      properties: {
        chat_id: store.activeId || 'unknown',
        current_topic: topicSelectors.currentActiveTopic(store)?.title || null,
        has_attachments: fileList.length > 0,
        history_message_count: chatSelectors.activeBaseChats(store).length,
        message: messageToSend,
        message_length: messageToSend.length,
        message_type: messageType,
        selected_model: agentSelectors.currentAgentModel(agentStore),
        session_id: store.activeId || 'inbox', // 当前活跃的会话ID
        user_id: userStore.user?.id || 'anonymous',
      },
    });
  };

  const stop = () => {
    const store = getChatStoreState();
    if (!chatSelectors.isCurrentChatTurnBusy(store)) return;

    const operationKey = messageMapKey(store.activeId, store.activeTopicId);
    const sendOperations = store.mainSendMessageOperations ?? {};
    const preSendOperations = store.preSendCompactionOperations ?? {};
    const sending = Boolean(sendOperations[operationKey]?.isLoading);
    const preSend = Boolean(preSendOperations[operationKey]);

    // The create RPC is the only in-flight work: restore the draft. A reply
    // that is already streaming, calling tools, or compacting uses Stop.
    if (sending && !preSend) {
      const remainingPreSend = { ...preSendOperations };
      delete remainingPreSend[operationKey];
      const currentSend = sendOperations[operationKey];
      const withoutCreate = {
        ...store,
        mainSendMessageOperations: {
          ...sendOperations,
          [operationKey]: currentSend ? { ...currentSend, isLoading: false } : currentSend,
        },
        preSendCompactionOperations: remainingPreSend,
      };

      if (!chatSelectors.isCurrentChatTurnBusy(withoutCreate)) {
        void cancelSendMessageInServer();
        return;
      }
    }

    void stopGenerateMessage({ threadId: store.activeThreadId ?? null });
  };

  return useMemo(
    () => ({
      disabled: canNotSend,
      generating: turnBusy,
      queueAvailable,
      send: handleSend,
      stop,
    }),
    [canNotSend, turnBusy, queueAvailable, stop, handleSend],
  );
};

export const useSendGroupMessage = () => {
  const [
    isContentEmpty,
    sendGroupMessage,
    updateInputMessage,
    stopGenerateMessage,
    isSendButtonDisabledByMessage,
    isCreatingMessage,
  ] = useChatStore((s) => [
    !s.inputMessage,
    s.sendGroupMessage,
    s.updateInputMessage,
    s.stopGenerateMessage,
    chatSelectors.isSendButtonDisabledByMessage(s),
    chatSelectors.isCreatingMessage(s),
  ]);

  const isSupervisorThinking = useChatStore((s) =>
    chatSelectors.isSupervisorLoading(s.activeId)(s),
  );
  const { analytics } = useAnalytics();
  const checkGeminiChineseWarning = useGeminiChineseWarning();

  const fileList = fileChatSelectors.chatUploadFileList(useFileStore.getState());
  const [isUploadingFiles, clearChatUploadFileList] = useFileStore((s) => [
    fileChatSelectors.isUploadingFiles(s),
    s.clearChatUploadFileList,
  ]);

  const pastedCount = usePastedTextStore(selectPastedTextCount(MAIN_PASTED_TEXT_SCOPE));
  const isInputEmpty = isContentEmpty && fileList.length === 0 && pastedCount === 0;

  const canNotSend =
    isInputEmpty ||
    isUploadingFiles ||
    isSendButtonDisabledByMessage ||
    isCreatingMessage ||
    isSupervisorThinking;

  const handleSend = useCallback(
    async (params: UseSendGroupMessageParams = {}) => {
      if (canNotSend) return;

      const store = useChatStore.getState();
      if (!store.activeId) return;

      const mainInputEditor = store.mainInputEditor;
      if (!mainInputEditor) {
        console.warn('not found mainInputEditor instance');
        return;
      }

      if (
        chatSelectors.isSupervisorLoading(store.activeId)(store) ||
        chatSelectors.isCreatingMessage(store)
      )
        return;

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

      // if there is no message and no files, then we should not send the message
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

      // Append mentioned users as plain text like "@userName"
      const mentionState = useMentionStore.getState();
      const mentioned = mentionSelectors.mentionedUsers(mentionState);
      const sessionState = useSessionStore.getState();
      const mentionText =
        mentioned.length > 0
          ? ` ${mentioned
              .map((id) => sessionMetaSelectors.getAgentMetaByAgentId(id)(sessionState).title || id)
              .map((name) => `@${name}`)
              .join(' ')}`
          : '';
      const messageWithMentions = `${inputMessage}${mentionText}`.trim();

      sendGroupMessage({
        files: fileList,
        groupId: store.activeId,
        message: messageWithMentions,
        metadata: activatedSkillIds.length
          ? { skills: { activated: activatedSkillIds } }
          : undefined,
        targetMemberId: params.targetMemberId,
        ...params,
      });

      clearChatUploadFileList();
      clearPendingPastedTexts(MAIN_PASTED_TEXT_SCOPE);
      mainInputEditor.setExpand(false);
      mainInputEditor.clearContent();
      mainInputEditor.focus();
      updateInputMessage('');
      // clear mentioned users after sending
      mentionState.clearMentionedUsers();

      // 获取分析数据
      const userStore = getUserStoreState();
      const hasImages = fileList.some((file) => file.file?.type?.startsWith('image'));
      const messageType = fileList.length === 0 ? 'text' : hasImages ? 'image' : 'file';

      analytics?.track({
        name: 'send_group_message',
        properties: {
          chat_id: store.activeId || 'unknown',
          current_topic: topicSelectors.currentActiveTopic(store)?.title || null,
          has_attachments: fileList.length > 0,
          history_message_count: chatSelectors.activeBaseChats(store).length,
          message: messageWithMentions,
          message_length: messageWithMentions.length,
          message_type: messageType,
          selected_model: agentSelectors.currentAgentModel(agentStore),
          session_id: store.activeId || 'inbox', // 当前活跃的会话ID
          user_id: userStore.user?.id || 'anonymous',
        },
      });
    },
    [
      canNotSend,
      fileList,
      clearChatUploadFileList,
      updateInputMessage,
      analytics,
      checkGeminiChineseWarning,
    ],
  );

  const stop = useCallback(() => {
    const store = getChatStoreState();
    const isAgentGenerating = chatSelectors.isAIGenerating(store);
    const isCreating = chatSelectors.isCreatingMessage(store);
    const isSupervisorLoading = chatSelectors.isSupervisorLoading(store.activeId)(store);

    if (isAgentGenerating) {
      void stopGenerateMessage();
      return;
    }

    if (isSupervisorLoading) {
      store.stopDurableConversationGeneration({ kind: 'group_supervisor' });
      store.internal_cancelSupervisorDecision(store.activeId);
      return;
    }

    if (isCreating) {
      // For group messages, we don't have a separate cancel method like in single chat
      // The isCreatingMessage state will be reset when the operation completes
      // We can potentially add a cancel group message functionality in the future
      console.warn('Group message creation in progress, cannot cancel');
    }
  }, [stopGenerateMessage]);

  return useMemo(
    () => ({
      disabled: canNotSend,
      generating: isSupervisorThinking || isCreatingMessage,
      send: handleSend,
      stop,
      updateInputMessage,
    }),
    [canNotSend, isSupervisorThinking, isCreatingMessage, handleSend, stop, updateInputMessage],
  );
};
