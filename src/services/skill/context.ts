import type {
  InstalledSkillItem,
  OpenAIChatMessage,
  SkillRecord,
  UIChatMessage,
} from '@lobechat/types';

import { currentToolParent } from '@/store/chat/utils/toolTurn';
import { RoleIdentifier, RoleReadApi, RoleReadIdentifier } from '@/tools/conversation';
import { readConversationResult, readRoleDecision } from '@/tools/conversation/schema';
import { KnowledgeIdentifier } from '@/tools/knowledge/model';
import {
  SkillCreateApiName,
  SkillLoaderApiName,
  SkillLoaderManifest,
  SkillUpdateApiName,
} from '@/tools/skills';
import { safeParseJSON } from '@/utils/safeParseJSON';

import { readSkillToolResult } from './proposal';

export const latestUserSkillIds = (messages: UIChatMessage[]) =>
  messages.findLast((message) => message.role === 'user')?.metadata?.skills?.activated ?? [];

export const selectedSkillMetadata = (
  ids: string[] | undefined,
  installed: InstalledSkillItem[],
  enabledToolIds: string[] = [],
) => {
  // Saved topics already restrict unlinked rows to the user's selection.
  const selected = ids && new Set(ids);
  const enabled = new Set(enabledToolIds);
  // The account catalog has one row per skill, in stable order. A link
  // suspends the saved manual choice until the user removes the last link.
  return installed.filter(({ identifier, linkedToolIds }) =>
    linkedToolIds?.length
      ? linkedToolIds.some((id) => enabled.has(id))
      : !selected || selected.has(identifier),
  );
};

type LoadedSkill = Pick<SkillRecord, 'contentHash' | 'identifier' | 'instructions'>;

const skillCallKey = (parentId?: string, callId?: string) => JSON.stringify([parentId, callId]);

const isSkill = (tool: { identifier?: string }) =>
  tool.identifier === SkillLoaderManifest.identifier;

const isCurrentRoleRead = (
  messages: UIChatMessage[],
  result: UIChatMessage,
  groupMemberId?: string | null,
) => {
  if (result.plugin?.apiName !== RoleReadApi || !result.tool_call_id) return false;
  const parent = currentToolParent(messages, result);
  if (!parent || (parent.groupId ? parent.agentId !== groupMemberId : !!groupMemberId))
    return false;
  return parent.tools?.some(
    (tool) =>
      tool.id === result.tool_call_id &&
      tool.identifier === RoleReadIdentifier &&
      tool.apiName === RoleReadApi,
  );
};

const decisionField = (value: unknown, limit = 128) =>
  typeof value === 'string' ? value.slice(0, limit) : undefined;

// Only the server knows the page ID assigned to a successful create. Older
// decisions can still identify their target from the original proposal.
const knowledgeHistory = (
  plugin: NonNullable<UIChatMessage['plugin']>,
  content: string,
  current: boolean,
) => {
  const result = readConversationResult(KnowledgeIdentifier, content);
  if (!result) return current ? content : '{}';
  if (!('status' in result) || (result.status !== 'approved' && result.status !== 'rejected'))
    return JSON.stringify(result);

  const args = safeParseJSON<Record<string, unknown>>(plugin.arguments);
  return JSON.stringify({
    apiName: decisionField(plugin.apiName),
    fileId: decisionField(args?.fileId),
    notebook: decisionField(args?.notebook),
    pageId: ('pageId' in result && result.pageId) || decisionField(args?.pageId),
    status: result.status,
    title: decisionField(args?.title, 512),
  });
};

// Retain decision pairs for later questions without replaying drafts or old instructions.
export const prepareSkillContext = async (
  messages: UIChatMessage[],
  available: InstalledSkillItem[],
  resolve: (ids: string[]) => Promise<LoadedSkill[]>,
  groupMemberId?: string | null,
  readRole?: (parentId: string) => Promise<string | undefined>,
) => {
  const lastUser = messages.findLastIndex((item) => item.role === 'user');
  const byId = new Map(available.map((item) => [item.identifier, item]));
  let roleDecision:
    | { messageId: string; parentId?: string; status: 'approved' | 'rejected' }
    | undefined;
  const loads = new Map<
    UIChatMessage,
    { result: Record<string, unknown>; skill: InstalledSkillItem }
  >();
  const bodyCalls = new Map<string, string>();
  const repeated = new Map<
    string,
    { identifier: string; instructions: string; result: Record<string, unknown> }
  >();
  let loadCount = 0;
  const cleaned: UIChatMessage[] = [];
  let roleRead: UIChatMessage | undefined;
  const decisions = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'tool' || !message.plugin || !isSkill(message.plugin)) continue;
    if (![SkillCreateApiName, SkillUpdateApiName].includes(message.plugin.apiName)) continue;
    const result = readSkillToolResult(message.content);
    if (
      result &&
      'status' in result &&
      (result.status === 'approved' || result.status === 'rejected') &&
      message.tool_call_id
    ) {
      decisions.add(skillCallKey(message.parentId, message.tool_call_id));
    }
  }

  for (const [index, original] of messages.entries()) {
    // Role drafts can contain instructions the user rejected. Only replay the decision.
    let message = original;
    if (
      original.role === 'assistant' &&
      original.tools?.some(
        (t) => t.identifier === RoleIdentifier || t.identifier === KnowledgeIdentifier,
      )
    )
      message = {
        ...original,
        tools: original.tools.map((t) =>
          t.identifier === RoleIdentifier || t.identifier === KnowledgeIdentifier
            ? { ...t, arguments: '{}' }
            : t,
        ),
      };
    if (original.role === 'tool' && original.plugin?.identifier === KnowledgeIdentifier) {
      message = {
        ...original,
        content: knowledgeHistory(original.plugin, original.content, index > lastUser),
        plugin: { ...original.plugin, arguments: '{}' },
      };
    }
    if (original.role === 'tool' && original.plugin?.identifier === RoleReadIdentifier) {
      const result = readConversationResult(RoleReadIdentifier, original.content);
      message = { ...original, content: JSON.stringify(result ?? { status: 'unavailable' }) };
      if (
        index > lastUser &&
        result &&
        'status' in result &&
        result.status === 'roleRead' &&
        isCurrentRoleRead(messages, original, groupMemberId)
      )
        roleRead = message;
      cleaned.push(message);
      continue;
    }
    if (original.role === 'tool' && original.plugin?.identifier === RoleIdentifier) {
      message = { ...original, plugin: { ...original.plugin, arguments: '{}' } };
      const status = readRoleDecision(original.content);
      if (status === 'approved') {
        message.content = JSON.stringify({
          confirmation:
            'ChatHub saved and applied the approved role instructions. The arguments are hidden in history. This update is complete.',
          status,
        });
      }
      // Group members can make independent proposals in the same turn.
      if (
        status &&
        index > lastUser &&
        (!groupMemberId ||
          messages.some((row) => row.id === original.parentId && row.agentId === groupMemberId))
      ) {
        roleDecision = { messageId: original.id, parentId: original.parentId, status };
      }
    }
    const current = lastUser >= 0 && index > lastUser;
    if (message.role === 'assistant' && message.tools?.some(isSkill)) {
      const tools = message.tools.flatMap((tool) => {
        if (!isSkill(tool)) return [tool];
        if (!current && !decisions.has(skillCallKey(message.id, tool.id))) return [];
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
    if (!current && !decisions.has(skillCallKey(message.parentId, message.tool_call_id))) continue;
    const apiName = message.plugin.apiName;
    const result = readSkillToolResult(message.content);
    const output: Record<string, unknown> = { status: 'unavailable' };
    const row = { ...message, plugin: { ...message.plugin, arguments: '{}' } };
    if (apiName === SkillLoaderApiName) loadCount++;
    if (result && 'error' in result) {
      output.error = result.error;
    } else if (result?.status === 'loaded' && apiName === SkillLoaderApiName && current) {
      const skill = byId.get(result.identifier);
      if (skill && result.contentHash === skill.contentHash) {
        loads.set(row, { result: { identifier: skill.identifier, status: 'loaded' }, skill });
      }
    } else if (result && result.status !== 'loaded') {
      output.status = result.status;
      if (result.status !== 'pending') {
        const skill = byId.get(result.identifier);
        if (skill) output.identifier = skill.identifier;
        if (result.status === 'approved' && apiName === SkillUpdateApiName) {
          output.descriptionChanged = result.descriptionChanged;
          output.instructionsChanged = result.instructionsChanged;
          if (current && skill && result.contentHash === skill.contentHash) {
            loadCount++;
            loads.set(row, { result: output, skill });
          }
        }
      }
    }
    row.content = JSON.stringify(output);
    cleaned.push(row);
  }

  // Limit the read to the requesting speaker's next model call. Never replay a
  // previous snapshot as the current role or copy it into stored chat history.
  if (roleRead?.parentId && readRole) {
    const instructions = await readRole(roleRead.parentId);
    roleRead.content = JSON.stringify(
      instructions === undefined
        ? { error: 'The assistant is unavailable.' }
        : { instructions, status: 'roleRead' },
    );
  }

  // Expand only the outgoing copy. A changing system message would invalidate
  // the shared prompt prefix, and persisting instructions would replay old content.
  if (loads.size) {
    const ids = [...new Set(Array.from(loads.values(), ({ skill }) => skill.identifier))];
    const records = new Map((await resolve(ids)).map((item) => [item.identifier, item]));
    for (const [row, { skill, result }] of loads) {
      const record = records.get(skill.identifier);
      if (record?.contentHash !== skill.contentHash) continue;
      const callId = row.tool_call_id;
      if (!callId) continue;
      // Keep the first full result byte-stable when a model asks again after approval.
      if (bodyCalls.has(skill.identifier)) {
        repeated.set(callId, {
          identifier: skill.identifier,
          instructions: record.instructions,
          result,
        });
        row.content = JSON.stringify({ ...result, alreadyLoaded: true });
        continue;
      }
      bodyCalls.set(skill.identifier, callId);
      row.content = JSON.stringify({
        ...result,
        instructions: record.instructions,
      });
    }
  }
  return { bodyCalls, loadCount, messages: cleaned, repeated, roleDecision, skills: { available } };
};

// The history window or tool repair can drop the original call. In that case
// the first surviving repeat needs to carry the instructions instead.
const restoreTrimmedSkillResults = (
  { bodyCalls, repeated }: Awaited<ReturnType<typeof prepareSkillContext>>,
  outgoing: OpenAIChatMessage[],
) => {
  if (!repeated.size) return false;
  let restored = false;
  const retained = new Set(
    outgoing.filter((row) => row.role === 'tool').map((row) => row.tool_call_id),
  );
  for (const row of outgoing) {
    if (row.role !== 'tool' || !row.tool_call_id) continue;
    const repeat = repeated.get(row.tool_call_id);
    if (!repeat) continue;
    const { identifier } = repeat;
    if (retained.has(bodyCalls.get(identifier))) continue;
    row.content = JSON.stringify({ ...repeat.result, instructions: repeat.instructions });
    bodyCalls.set(identifier, row.tool_call_id);
    restored = true;
  }
  return restored;
};

export const finalizeSkillResults = async (
  context: Awaited<ReturnType<typeof prepareSkillContext>>,
  outgoing: OpenAIChatMessage[],
  trim?: (messages: OpenAIChatMessage[]) => Promise<OpenAIChatMessage[]>,
) => {
  let messages = trim ? await trim(outgoing) : outgoing;
  // Restoring a body increases the token count. Recheck the provider budget
  // each time its trim removes the result carrying that body.
  while (restoreTrimmedSkillResults(context, messages) && trim) {
    messages = await trim(messages);
  }
  return messages;
};

// Compare successful loads with the final messages after history trimming and tool repair.
export const summarizeSkillContext = (
  context: Awaited<ReturnType<typeof prepareSkillContext>>,
  outgoing: { role: string; tool_call_id?: string }[],
) => {
  const { bodyCalls, loadCount, repeated, skills } = context;
  const loadedCallIds = new Set(bodyCalls.values());
  const includedCount = outgoing.filter(
    (item) => item.role === 'tool' && item.tool_call_id && loadedCallIds.has(item.tool_call_id),
  ).length;
  return {
    includedCount,
    loadCount,
    loadedCount: loadedCallIds.size,
    ...(repeated.size && { duplicateCount: repeated.size }),
    selectedCount: skills.available.length,
  };
};
