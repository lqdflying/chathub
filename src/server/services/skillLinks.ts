import type { LobeChatDatabase } from '@lobechat/database';

import { serverFeatureFlags } from '@/config/featureFlags';
import { PluginModel } from '@/database/models/plugin';
import { enabledSkillToolIds } from '@/services/skill/tools';
import { builtinTools, isBuiltinToolIdentifier } from '@/tools';
import { isSandboxToolIdentifier, normalizeBuiltinToolIds } from '@/tools/sandbox/const';

import { findRoleParent, findSpeaker } from './conversationSpeaker';
import { getUserSandboxManifests } from './sandbox/profiles/catalog';

export const resolveSkillToolIds = async (db: LobeChatDatabase, userId: string, ids: string[]) => {
  const tools = normalizeBuiltinToolIds(ids);
  const installedPlugins = tools.some((id) => !isBuiltinToolIdentifier(id))
    ? await new PluginModel(db, userId).query()
    : [];
  const profiles = tools.some(isSandboxToolIdentifier)
    ? await getUserSandboxManifests(db, userId)
    : [];
  return enabledSkillToolIds(
    tools,
    {
      builtinTools: [
        ...builtinTools,
        ...profiles.map((manifest) => ({
          identifier: manifest.identifier,
          manifest,
          type: 'builtin' as const,
        })),
      ],
      installedPlugins,
    },
    serverFeatureFlags(userId),
  );
};

// A browser continuation or approval can arrive after navigation. Use the
// assistant that made the call, including its membership in a group.
export const speakerSkillToolIds = async (
  db: LobeChatDatabase,
  userId: string,
  parentId?: string | null,
  topicId?: string | null,
) => {
  if (!parentId) return [];
  const parent = await findRoleParent(db, userId, parentId);
  if (!parent || parent.topicId !== (topicId ?? null)) return [];
  const speaker = await findSpeaker(db, userId, parent);
  return resolveSkillToolIds(db, userId, speaker?.plugins ?? []);
};
