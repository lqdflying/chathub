import { LOADING_FLAT } from '@lobechat/const';
import { UIChatMessage } from '@lobechat/types';

import { readSkillToolResult } from '@/services/skill/proposal';
import {
  getServerToolSuccess,
  isPendingServerToolMessage,
  isServerExecutedToolMessage,
} from '@/tools/serverToolStatus';
import { SkillLoaderManifest } from '@/tools/skills';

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
  const skillResult =
    message.plugin?.identifier === SkillLoaderManifest.identifier
      ? readSkillToolResult(message.content)
      : undefined;

  return {
    ...message,
    content: skillResult ? JSON.stringify(skillResult) : '',
    error: undefined,
    pluginError: undefined,
    pluginState: { success },
  };
};

export const sanitizeServerToolMessagesForClient = (messages: UIChatMessage[]) =>
  messages.map(sanitizeServerToolMessageForClient);
