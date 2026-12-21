import { z } from 'zod';

import { authedProcedure, router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import {
  decideConversationTool,
  loadSavedAssistantRole,
  prepareConversationTool,
  previewAssistantRole,
  previewKnowledge,
} from '@/server/services/conversationTools';
import { decisionInput } from '@/tools/conversation/schema';

const procedure = authedProcedure.use(serverDatabase);

export const conversationToolsRouter = router({
  decide: procedure
    .input(decisionInput)
    .mutation(({ ctx, input }) => decideConversationTool(ctx.serverDB, ctx.userId, input)),
  prepare: procedure
    .input(
      z.object({
        apiName: z.string(),
        args: z.unknown(),
        identifier: z.string(),
        parentId: z.string().min(1),
      }),
    )
    .mutation(({ ctx, input }) => prepareConversationTool(ctx.serverDB, ctx.userId, input)),
  previewKnowledge: procedure
    .input(decisionInput.pick({ messageId: true, proposalHash: true }))
    .query(({ ctx, input }) =>
      previewKnowledge(ctx.serverDB, ctx.userId, input.messageId, input.proposalHash),
    ),
  previewRole: procedure
    .input(decisionInput.pick({ messageId: true, proposalHash: true }))
    .query(({ ctx, input }) =>
      previewAssistantRole(ctx.serverDB, ctx.userId, input.messageId, input.proposalHash),
    ),
  readRole: procedure
    .input(z.object({ parentId: z.string().min(1) }).strict())
    .query(({ ctx, input }) => loadSavedAssistantRole(ctx.serverDB, ctx.userId, input.parentId)),
});
