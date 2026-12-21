import { lambdaClient } from '@/libs/trpc/client';
import type { DecisionInput } from '@/tools/conversation/schema';

export const conversationToolsService = {
  decide: (input: DecisionInput) => lambdaClient.conversationTools.decide.mutate(input),
  prepare: (input: { apiName: string; args: unknown; identifier: string; parentId: string }) =>
    lambdaClient.conversationTools.prepare.mutate(input),
  previewKnowledge: (messageId: string, proposalHash: string) =>
    lambdaClient.conversationTools.previewKnowledge.query({ messageId, proposalHash }),
  previewRole: (messageId: string, proposalHash: string) =>
    lambdaClient.conversationTools.previewRole.query({ messageId, proposalHash }),
  readRole: (parentId: string) => lambdaClient.conversationTools.readRole.query({ parentId }),
};
