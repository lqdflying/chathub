import { LOADING_FLAT } from '@lobechat/const';
import { UIChatMessage } from '@lobechat/types';

import { isServerExecutedToolMessage } from '@/tools/serverToolStatus';
import { isToolResultSuccessful } from '@/tools/status';

export const sanitizeServerToolMessageForClient = (message: UIChatMessage): UIChatMessage => {
  if (
    message.role !== 'tool' ||
    !isServerExecutedToolMessage(message) ||
    message.content === LOADING_FLAT
  ) {
    return message;
  }

  const success = isToolResultSuccessful(message.pluginState, message.error ?? message.pluginError);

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
