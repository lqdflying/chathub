import type { SendMessageParams } from '@lobechat/types';

import {
  MAIN_PASTED_TEXT_SCOPE,
  joinInputWithPendingPastedTexts,
} from '@/features/ChatInput/pastedText';
import { useChatStore } from '@/store/chat';
import { fileChatSelectors, useFileStore } from '@/store/file';

export const queueComposerMessage = async (
  input: Pick<SendMessageParams, 'activatedSkillIds' | 'files' | 'message'> & {
    operationId: string;
  },
) => {
  const accepted = await useChatStore.getState().queueMessage(input);
  if (!accepted) return false;

  // Never erase text, paste chips or uploads added while the server acknowledged the draft.
  const current = useChatStore.getState();
  return (
    joinInputWithPendingPastedTexts(current.inputMessage, MAIN_PASTED_TEXT_SCOPE) ===
      input.message && fileChatSelectors.chatUploadFileList(useFileStore.getState()) === input.files
  );
};
