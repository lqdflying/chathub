import type { SendMessageParams } from '@lobechat/types';

import {
  MAIN_PASTED_TEXT_SCOPE,
  getPastedTextStoreState,
  joinInputWithPendingPastedTexts,
  selectPastedTextItems,
} from '@/features/ChatInput/pastedText';
import { useChatStore } from '@/store/chat';
import { fileChatSelectors, useFileStore } from '@/store/file';

export const queueComposerMessage = async (
  input: Pick<SendMessageParams, 'activatedSkillIds' | 'files' | 'message'> & {
    operationId: string;
  },
) => {
  const { activeId, activeTopicId, inputMessage, queueMessage } = useChatStore.getState();
  const pastedItems = selectPastedTextItems(MAIN_PASTED_TEXT_SCOPE);
  const submittedPastes = pastedItems(getPastedTextStoreState());
  if (joinInputWithPendingPastedTexts(inputMessage, MAIN_PASTED_TEXT_SCOPE) !== input.message)
    return false;
  const accepted = await queueMessage(input);
  if (!accepted) return false;

  // Navigation clears paste chips separately, but leaves the typed text in the shared editor.
  const current = useChatStore.getState();
  const leftChat = current.activeId !== activeId || current.activeTopicId !== activeTopicId;
  const currentPastes = pastedItems(getPastedTextStoreState());
  return (
    current.inputMessage === inputMessage &&
    (currentPastes === submittedPastes || (leftChat && !currentPastes.length)) &&
    fileChatSelectors.chatUploadFileList(useFileStore.getState()) === input.files
  );
};
