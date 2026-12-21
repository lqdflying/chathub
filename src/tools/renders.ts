import { BuiltinRender } from '@lobechat/types';

import { KnowledgeIdentifier } from '@/tools/knowledge/model';
import {
  AskUserIdentifier,
  RoleIdentifier,
  RoleReadIdentifier,
  TodoIdentifier,
} from './conversation';
import ConversationRender from './conversation/Render';
import { DalleManifest } from './dalle';
import DalleRender from './dalle/Render';
import { MemoryManifest } from './memory';
import MemoryRender from './memory/Render';
import { LegacyCodeInterpreterIdentifier, SandboxManifest, isSandboxToolIdentifier } from './sandbox';
import SandboxRender from './sandbox/Render';
import { SkillLoaderManifest } from './skills';
import SkillLoaderRender from './skills/Render';
import { TopicHistoryIdentifier } from './topicHistory';
import TopicHistoryRender from './topicHistory/Render';
import { WebBrowsingManifest } from './web-browsing';
import WebBrowsing from './web-browsing/Render';

export const BuiltinToolsRenders: Record<string, BuiltinRender> = {
  [KnowledgeIdentifier]: ConversationRender as BuiltinRender,
  [AskUserIdentifier]: ConversationRender as BuiltinRender,
  [DalleManifest.identifier]: DalleRender as BuiltinRender,
  [WebBrowsingManifest.identifier]: WebBrowsing as BuiltinRender,
  [SandboxManifest.identifier]: SandboxRender as BuiltinRender,
  // Code Interpreter messages from before the Sandbox rename.
  [LegacyCodeInterpreterIdentifier]: SandboxRender as BuiltinRender,
  [MemoryManifest.identifier]: MemoryRender as BuiltinRender,
  [SkillLoaderManifest.identifier]: SkillLoaderRender as BuiltinRender,
  [RoleIdentifier]: ConversationRender as BuiltinRender,
  [RoleReadIdentifier]: ConversationRender as BuiltinRender,
  [TodoIdentifier]: ConversationRender as BuiltinRender,
  [TopicHistoryIdentifier]: TopicHistoryRender as BuiltinRender,
};

/** Every Sandbox Hub profile (`lobe-sandbox--<id>`) shares the Sandbox render. */
export const getBuiltinToolRender = (identifier?: string): BuiltinRender | undefined => {
  if (!identifier) return undefined;
  return (
    BuiltinToolsRenders[identifier] ??
    (isSandboxToolIdentifier(identifier) ? (SandboxRender as BuiltinRender) : undefined)
  );
};
