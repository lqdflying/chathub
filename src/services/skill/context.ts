import type { InstalledSkillItem, SkillRecord, UIChatMessage } from '@lobechat/types';
import { MAX_ACTIVE_SKILLS } from '@lobechat/types';

import { SkillLoaderApiName, SkillLoaderManifest } from '@/tools/skills';

import { readSkillToolResult } from './proposal';

export const latestUserSkillIds = (messages: UIChatMessage[]) =>
  messages.findLast((message) => message.role === 'user')?.metadata?.skills?.activated ?? [];

export const selectedSkillMetadata = (ids: string[], installed: InstalledSkillItem[]) => {
  const byId = new Map(installed.map((item) => [item.identifier, item]));
  return [...new Set(ids)].flatMap((id) => byId.get(id) ?? []).slice(0, MAX_ACTIVE_SKILLS);
};

type LoadedSkill = Pick<SkillRecord, 'description' | 'identifier' | 'instructions' | 'name'>;

const isSkill = (tool: { identifier?: string }) =>
  tool.identifier === SkillLoaderManifest.identifier;

// Older calls can contain drafts and previously checked names. Keep only the
// current turn's calls and resolve the body from a matching installed version.
export const prepareSkillContext = async (
  messages: UIChatMessage[],
  available: InstalledSkillItem[],
  resolve: (ids: string[]) => Promise<LoadedSkill[]>,
) => {
  const lastUser = messages.findLastIndex((item) => item.role === 'user');
  const loaded = new Set<string>();
  const cleaned: UIChatMessage[] = [];
  for (const [index, message] of messages.entries()) {
    const current = lastUser >= 0 && index > lastUser;
    if (message.role === 'assistant' && message.tools?.some(isSkill)) {
      const tools = message.tools.flatMap((tool) => {
        if (!isSkill(tool)) return [tool];
        if (!current) return [];
        return [
          { ...tool, arguments: tool.apiName === SkillLoaderApiName ? tool.arguments : '{}' },
        ];
      });
      if (tools.length || message.content)
        cleaned.push({ ...message, tools: tools.length ? tools : undefined });
      continue;
    }
    if (message.role !== 'tool' || !message.plugin || !isSkill(message.plugin)) {
      cleaned.push(message);
      continue;
    }
    if (!current) continue;
    const result = readSkillToolResult(message.content);
    let content: { error?: string; identifier?: string; status: string } = {
      status: 'unavailable',
    };
    if (result && 'error' in result) content.error = result.error;
    else if (result?.status === 'loaded' && message.plugin.apiName === SkillLoaderApiName) {
      const skill = available.find((item) => item.identifier === result.identifier);
      if (skill && result.contentHash === skill.contentHash) {
        loaded.add(skill.identifier);
        content = { identifier: skill.identifier, status: 'loaded' };
      }
    } else if (result && result.status !== 'loaded') content.status = result.status;
    cleaned.push({ ...message, content: JSON.stringify(content) });
  }
  const activated = loaded.size ? await resolve([...loaded]) : [];
  return { messages: cleaned, skills: { activated, available } };
};
