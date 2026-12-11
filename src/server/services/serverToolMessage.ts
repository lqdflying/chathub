import { LOADING_FLAT } from '@lobechat/const';
import { UIChatMessage } from '@lobechat/types';

import {
  getServerToolSuccess,
  isPendingServerToolMessage,
  isServerExecutedToolMessage,
} from '@/tools/serverToolStatus';

export const sanitizeServerToolMessageForClient = (message: UIChatMessage): UIChatMessage => {
  if (
    message.role !== 'tool' ||
    !isServerExecutedToolMessage(message) ||
    message.content === LOADING_FLAT
  ) {
    return message;
  }

  if (message.metadata?.chatImage) {
    return {
      ...message,
      content: '',
      error: undefined,
      pluginError: undefined,
      pluginState: undefined,
    };
  }

  if (isPendingServerToolMessage(message)) {
    return {
      ...message,
      content: '',
      error: undefined,
      pluginError: undefined,
      pluginState: undefined,
    };
  }

  const success = getServerToolSuccess(message);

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
