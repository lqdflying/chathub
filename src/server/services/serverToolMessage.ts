import { LOADING_FLAT } from '@lobechat/const';
import { UIChatMessage } from '@lobechat/types';

import { createHiddenToolDigest } from '@/server/services/compactionFingerprint';
import { readSkillToolResult } from '@/services/skill/proposal';
import { isConversationTool } from '@/tools/conversation';
import { readConversationResult } from '@/tools/conversation/schema';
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
    compactionToolDigest: createHiddenToolDigest(message),
    content: '',
    error: undefined,
    pluginError: undefined,
    pluginState: undefined,
  };
  if (message.metadata?.chatImage || isPendingServerToolMessage(message)) return sanitized;
  if (message.pluginState?.chathubMcpResultRecovery?.status === 'cancelled') {
    return { ...sanitized, pluginState: { cancelled: true, success: false } };
  }

  const success = getServerToolSuccess(message);
  const identifier = message.plugin?.identifier;
  const visibleResult =
    identifier && isConversationTool(identifier)
      ? readConversationResult(identifier, message.content)
      : identifier === SkillLoaderManifest.identifier
        ? readSkillToolResult(message.content)
        : undefined;

  return {
    ...sanitized,
    content: visibleResult ? JSON.stringify(visibleResult) : '',
    pluginState: { success },
  };
};

export const sanitizeServerToolMessagesForClient = (messages: UIChatMessage[]) =>
  messages.map(sanitizeServerToolMessageForClient);
