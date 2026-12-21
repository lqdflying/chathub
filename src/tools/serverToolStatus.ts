import { UIChatMessage } from '@lobechat/types';

import { conversationToolIds, isConversationTool } from '@/tools/conversation';
import { DalleManifest } from '@/tools/dalle';
import { KnowledgeIdentifier } from '@/tools/knowledge/model';
import { MemoryManifest } from '@/tools/memory';
import { isSandboxToolIdentifier } from '@/tools/sandbox/const';
import { SkillLoaderManifest } from '@/tools/skills';
import { TopicHistoryIdentifier } from '@/tools/topicHistory';
import { WebBrowsingManifest } from '@/tools/web-browsing';

import { isToolResultSuccessful } from './status';

const LEGACY_SERVER_TOOL_IDENTIFIERS = new Set([
  ...conversationToolIds,
  KnowledgeIdentifier,
  MemoryManifest.identifier,
  SkillLoaderManifest.identifier,
  TopicHistoryIdentifier,
  WebBrowsingManifest.identifier,
]);

export const isServerExecutedToolMessage = (message: {
  metadata?: unknown;
  plugin?: { identifier?: string | null } | null;
  pluginState?: unknown;
}) => {
  const identifier = message.plugin?.identifier;
  if ((message.metadata as { serverExecuted?: boolean } | null)?.serverExecuted === true) return true;
  if (identifier === DalleManifest.identifier) return false;
  if (!identifier) return false;

  const pluginState = message.pluginState as { chathubMcpResultRecovery?: unknown } | undefined;
  if (pluginState?.chathubMcpResultRecovery) return true;

  return LEGACY_SERVER_TOOL_IDENTIFIERS.has(identifier) || isSandboxToolIdentifier(identifier);
};

export const isPendingServerToolMessage = (message: UIChatMessage) => {
  const recovery = (
    message.pluginState as { chathubMcpResultRecovery?: { status?: unknown } } | undefined
  )?.chathubMcpResultRecovery;

  return (
    isServerExecutedToolMessage(message) &&
    message.content === '' &&
    !message.error &&
    !message.pluginError &&
    (!message.pluginState || recovery?.status === 'pending')
  );
};

const isLegacyContentStatusTool = (identifier: string) =>
  isConversationTool(identifier) ||
  identifier === MemoryManifest.identifier ||
  identifier === SkillLoaderManifest.identifier ||
  identifier === TopicHistoryIdentifier ||
  isSandboxToolIdentifier(identifier);

export const getServerToolSuccess = (message: UIChatMessage) => {
  if (message.error || message.pluginError) return false;
  if (message.metadata?.serverToolSuccess === false) return false;
  if (message.pluginState) return isToolResultSuccessful(message.pluginState);
  if (message.metadata?.serverToolSuccess === true) return true;

  const identifier = message.plugin?.identifier;
  if (!identifier || !isLegacyContentStatusTool(identifier) || !message.content.trim())
    return false;

  try {
    const content = JSON.parse(message.content);
    if (content?.success === false || typeof content?.error === 'string') return false;
  } catch {
    // Non-JSON output from these tools is still a completed result.
  }

  return true;
};
