import type { LobeBuiltinTool, LobeTool } from '@lobechat/types';

import { isBuiltinToolIdentifier } from '@/tools';
import { DalleManifest } from '@/tools/dalle';
import { KnowledgeIdentifier } from '@/tools/knowledge/model';
import { normalizeBuiltinToolIds } from '@/tools/sandbox/const';

type SkillToolCatalog = {
  builtinTools: LobeBuiltinTool[];
  installedPlugins: LobeTool[];
};

// Only explicit choices in the Tools menu can activate a skill. Implicit tools
// such as the skill loader would otherwise keep a link permanently active.
export const linkableSkillTools = (
  { builtinTools, installedPlugins }: SkillToolCatalog,
  flags?: { enableKnowledgeBase?: boolean; showDalle?: boolean },
) => ({
  builtins: builtinTools.filter(
    ({ hidden, identifier }) =>
      !hidden &&
      (identifier !== KnowledgeIdentifier || flags?.enableKnowledgeBase !== false) &&
      (identifier !== DalleManifest.identifier || flags?.showDalle !== false),
  ),
  mcp: installedPlugins.filter(
    ({ customParams, identifier, manifest, runtimeType }) =>
      !isBuiltinToolIdentifier(identifier) &&
      manifest?.identifier === identifier &&
      (runtimeType === 'mcp' || !!customParams?.mcp),
  ),
});

export const enabledSkillToolIds = (
  plugins: string[],
  catalog: SkillToolCatalog,
  flags = typeof window === 'undefined'
    ? undefined
    : window.global_serverConfigStore?.getState().featureFlags,
) => {
  if (!plugins.length) return [];
  const { builtins, mcp } = linkableSkillTools(catalog, flags);
  const available = new Set([...builtins, ...mcp].map(({ identifier }) => identifier));
  return normalizeBuiltinToolIds(plugins).filter((id) => available.has(id));
};
