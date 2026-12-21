import { type KnowledgeReference } from '@/helpers/knowledgeReference';
import { lambdaClient } from '@/libs/trpc/client';

export const knowledgeReferences = {
  estimate: (notebooks: string[], refs: KnowledgeReference[]) =>
    lambdaClient.notebook.estimateReferences.query({ notebooks, refs }),
  load: (messageId: string, refs: KnowledgeReference[], speakerId?: string) =>
    lambdaClient.notebook.references.query({ messageId, refs, speakerId }),
};
