import { UIChatMessage } from '@lobechat/types';

import { DalleManifest } from '@/tools/dalle';
import { MemoryManifest } from '@/tools/memory';
import { isSandboxToolIdentifier } from '@/tools/sandbox/const';
import { SkillLoaderManifest } from '@/tools/skills';
import { WebBrowsingManifest } from '@/tools/web-browsing';

const LEGACY_SERVER_TOOL_IDENTIFIERS = new Set([
  MemoryManifest.identifier,
  SkillLoaderManifest.identifier,
  WebBrowsingManifest.identifier,
]);

export const isServerExecutedToolMessage = (message: UIChatMessage) => {
  const identifier = message.plugin?.identifier;
  if (identifier === DalleManifest.identifier) return false;
  if (message.metadata?.serverExecuted === true) return true;
  if (!identifier) return false;

  const pluginState = message.pluginState as { chathubMcpResultRecovery?: unknown } | undefined;
  if (pluginState?.chathubMcpResultRecovery) return true;

  return LEGACY_SERVER_TOOL_IDENTIFIERS.has(identifier) || isSandboxToolIdentifier(identifier);
};

export const isPendingServerToolMessage = (message: UIChatMessage) =>
  isServerExecutedToolMessage(message) &&
  message.content === '' &&
  !message.error &&
  !message.pluginError &&
  !message.pluginState;
