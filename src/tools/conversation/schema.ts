import { sha256 } from 'js-sha256';
import { z } from 'zod';

import { KnowledgeIdentifier } from '@/tools/knowledge/model';
import { AskUserIdentifier, RoleIdentifier, RoleReadIdentifier, TodoIdentifier } from './index';

const text = (limit: number) => z.string().trim().min(1).max(limit);
export const todoArgs = z
  .object({
    todos: z
      .array(
        z
          .object({
            status: z.enum(['pending', 'in_progress', 'completed']),
            task: text(500),
          })
          .strict(),
      )
      .min(1)
      .max(30)
      .refine((rows) => rows.filter((row) => row.status === 'in_progress').length <= 1),
  })
  .strict();

export const roleArgs = z.object({ instructions: text(64 * 1024) }).strict();
export const roleReadArgs = z.object({}).strict().optional();
const question = z
  .object({
    multiple: z.boolean().optional(),
    options: z.array(text(300)).max(10).optional(),
    question: text(1000),
    recommended: text(300).optional(),
  })
  .strict()
  .refine(
    ({ options = [], recommended }) =>
      new Set(options).size === options.length && (!recommended || options.includes(recommended)),
  );
export const askArgs = z.object({ questions: z.array(question).min(1).max(6) }).strict();
export type Question = z.infer<typeof question>;
export const answer = z
  .object({
    choices: z.array(text(300)).max(10),
    text: text(4000).optional(),
  })
  .strict();
export type Answer = z.infer<typeof answer>;

export const decisionInput = z
  .object({
    decision: z.discriminatedUnion('action', [
      z.object({ action: z.literal('submit'), answers: z.array(answer).min(1).max(6) }).strict(),
      z.object({ action: z.literal('skip') }).strict(),
      z.object({ action: z.literal('approve') }).strict(),
      z.object({ action: z.literal('reject') }).strict(),
    ]),
    messageId: z.string().min(1),
    proposalHash: z.string().length(64),
  })
  .strict();
export type DecisionInput = z.infer<typeof decisionInput>;

export const roleHash = (parentId: string, agentId: string, before: string, after: string) =>
  sha256(JSON.stringify([parentId, agentId, before, after]));
export const questionHash = (parentId: string, questions: Question[]) =>
  sha256(JSON.stringify([parentId, questions]));

export const pending = z.object({
  proposalHash: z.string().length(64),
  status: z.literal('pending'),
});
const failure = z.object({ error: text(256) });
const roleReadResult = z.union([z.object({ status: z.literal('roleRead') }), failure]);
const roleResult = z.union([
  pending,
  z.object({ status: z.enum(['approved', 'rejected']) }),
  failure,
]);
const knowledgeResult = z.union([
  pending,
  z.object({ pageId: text(128).optional(), status: z.enum(['approved', 'rejected']) }),
  failure,
]);
const askResult = z.union([
  pending,
  z.object({ status: z.literal('skipped') }),
  z.object({ answers: z.array(answer).min(1).max(6), status: z.literal('answered') }),
  failure,
]);
const todoResult = z.union([todoArgs, failure]);

export const readConversationResult = (id: string, content: unknown) => {
  try {
    const data = typeof content === 'string' ? JSON.parse(content) : content;
    if (id === TodoIdentifier) return todoResult.parse(data);
    if (id === AskUserIdentifier) return askResult.parse(data);
    if (id === RoleIdentifier) return roleResult.parse(data);
    if (id === KnowledgeIdentifier) return knowledgeResult.parse(data);
    if (id === RoleReadIdentifier) return roleReadResult.parse(data);
  } catch {
    return undefined;
  }
};

export const readRoleDecision = (content: unknown) => {
  const result = readConversationResult(RoleIdentifier, content);
  if (
    result &&
    'status' in result &&
    (result.status === 'approved' || result.status === 'rejected')
  )
    return result.status;
};

export const isWaitingForUser = (identifier: string, content: string) => {
  if (
    identifier !== KnowledgeIdentifier &&
    identifier !== AskUserIdentifier &&
    identifier !== RoleIdentifier
  )
    return false;
  const result = readConversationResult(identifier, content);
  return !!result && 'status' in result && result.status === 'pending';
};
