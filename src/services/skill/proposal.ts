import { isSkillName } from '@lobechat/types';
import { sha256 } from 'js-sha256';
import { z } from 'zod';

import { isWaitingForUser } from '@/tools/conversation/schema';
import { SkillLoaderManifest } from '@/tools/skills';

import { MAX_SKILL_BYTES } from './parser';

export const skillArguments = z
  .object({
    description: z.string().trim().min(1).max(1024).optional(),
    instructions: z.string().trim().min(1).max(MAX_SKILL_BYTES).optional(),
    name: z.string().refine(isSkillName),
  })
  .strict();

const pendingProposal = z.object({
  baseHash: z.string().optional(),
  identifier: z.string().refine(isSkillName),
  proposalHash: z.string().length(64),
  status: z.literal('pending'),
});
export type SkillProposal = z.infer<typeof pendingProposal>;

// Describe the only fields allowed through the chat history and client boundaries.
const skillToolResult = z.union([
  pendingProposal,
  z.object({
    contentHash: z.string(),
    identifier: z.string().refine(isSkillName),
    name: z.string().optional(),
    status: z.literal('loaded'),
  }),
  z.object({
    contentHash: z.string().optional(),
    descriptionChanged: z.boolean().optional(),
    identifier: z.string().refine(isSkillName),
    instructionsChanged: z.boolean().optional(),
    status: z.enum(['approved', 'rejected']),
  }),
  z.object({ error: z.string().max(256) }),
]);

export const readSkillToolResult = (content: string) => {
  try {
    return skillToolResult.parse(JSON.parse(content));
  } catch {
    return undefined;
  }
};

export const hasPendingToolInput = (
  messages: Array<{
    content?: string;
    parentId?: string | null;
    plugin?: { identifier?: string };
    role?: string;
  }>,
  assistantId?: string,
) =>
  messages.some((message) => {
    if (message.role !== 'tool' || (assistantId && message.parentId !== assistantId)) return false;
    const identifier = message.plugin?.identifier;
    if (identifier !== SkillLoaderManifest.identifier)
      return isWaitingForUser(identifier ?? '', message.content ?? '');
    const result = readSkillToolResult(message.content ?? '');
    return !!result && 'status' in result && result.status === 'pending';
  });

// Bind the decision to the exact arguments displayed, even if the tool was retried.
export const skillProposalHash = (args: z.infer<typeof skillArguments>, baseHash?: string) =>
  sha256(JSON.stringify([args.name, args.description, args.instructions, baseHash]));
