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

type LoadedSkill = Pick<SkillRecord, 'contentHash' | 'identifier' | 'instructions'>;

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
  const loads = new Map<UIChatMessage, InstalledSkillItem>();
  const loadedCallIds = new Set<string>();
  let loadCount = 0;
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
    if (message.plugin.apiName === SkillLoaderApiName) loadCount++;
    const result = readSkillToolResult(message.content);
    const row = { ...message, content: JSON.stringify({ status: 'unavailable' }) };
    if (result && 'error' in result) {
      row.content = JSON.stringify(result);
    } else if (result?.status === 'loaded' && message.plugin.apiName === SkillLoaderApiName) {
      const skill = available.find((item) => item.identifier === result.identifier);
      if (skill && result.contentHash === skill.contentHash) loads.set(row, skill);
    } else if (result && result.status !== 'loaded') {
      row.content = JSON.stringify({ status: result.status });
    }
    cleaned.push(row);
  }

  // Expand only the outgoing copy. A changing system message would invalidate
  // the shared prompt prefix, and persisting instructions would replay old content.
  if (loads.size) {
    const ids = [...new Set(Array.from(loads.values(), (skill) => skill.identifier))];
    const records = await resolve(ids);
    for (const [row, skill] of loads) {
      const record = records.find((item) => item.identifier === skill.identifier);
      if (record?.contentHash !== skill.contentHash) continue;
      if (row.tool_call_id) loadedCallIds.add(row.tool_call_id);
      row.content = JSON.stringify({
        identifier: skill.identifier,
        instructions: record.instructions,
        status: 'loaded',
      });
    }
  }
  return { loadCount, loadedCallIds, messages: cleaned, skills: { available } };
};

// Compare successful loads with the final messages after history trimming and tool repair.
export const summarizeSkillContext = (
  context: Awaited<ReturnType<typeof prepareSkillContext>>,
  outgoing: { role: string; tool_call_id?: string }[],
) => {
  const { loadCount, loadedCallIds, skills } = context;
  const includedCount = outgoing.filter(
    (item) => item.role === 'tool' && item.tool_call_id && loadedCallIds.has(item.tool_call_id),
  ).length;
  return {
    includedCount,
    loadCount,
    loadedCount: loadedCallIds.size,
    selectedCount: skills.available.length,
  };
};
