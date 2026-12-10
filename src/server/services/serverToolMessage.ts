import { LOADING_FLAT } from '@lobechat/const';
import { UIChatMessage } from '@lobechat/types';

import { isPendingServerToolMessage, isServerExecutedToolMessage } from '@/tools/serverToolStatus';
import { isToolResultSuccessful } from '@/tools/status';

export const sanitizeServerToolMessageForClient = (message: UIChatMessage): UIChatMessage => {
  if (
    message.role !== 'tool' ||
    !isServerExecutedToolMessage(message) ||
    message.content === LOADING_FLAT ||
    isPendingServerToolMessage(message)
  ) {
    return message;
  }

  const success =
    message.metadata?.serverToolSuccess === false
      ? false
      : message.pluginState
        ? isToolResultSuccessful(message.pluginState, message.error ?? message.pluginError)
        : message.metadata?.serverToolSuccess === true;

  return {
    ...message,
    content: '',
    error: undefined,
    pluginError: undefined,
    pluginState: { success },
  };
};

export const sanitizeServerToolMessagesForClient = (messages: UIChatMessage[]) =>
  messages.map(sanitizeServerToolMessageForClient);
