import { LOADING_FLAT } from '@lobechat/const';
import { UIChatMessage } from '@lobechat/types';

import { createCompactionToolDigest } from '@/helpers/compactionToolDigest';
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

  const sanitized = {
    ...message,
    compactionToolDigest: createCompactionToolDigest(message.id, message.content),
    content: '',
    error: undefined,
    pluginError: undefined,
    pluginState: undefined,
  };
  if (message.metadata?.chatImage || isPendingServerToolMessage(message)) return sanitized;

  const success = getServerToolSuccess(message);
  const skillResult =
    message.plugin?.identifier === SkillLoaderManifest.identifier
      ? readSkillToolResult(message.content)
      : undefined;

  return {
    ...sanitized,
    content: skillResult ? JSON.stringify(skillResult) : '',
    pluginState: { success },
  };
};

export const sanitizeServerToolMessagesForClient = (messages: UIChatMessage[]) =>
  messages.map(sanitizeServerToolMessageForClient);
