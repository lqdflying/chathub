import type { LobeChatDatabase } from '@lobechat/database';
import { BatchTaskResult, UIChatMessage, UpdateMessageRAGParamsSchema } from '@lobechat/types';
import { z } from 'zod';

import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import { updateMessagePluginSchema } from '@/database/schemas';
import { getServerDB } from '@/database/server';
import { authedProcedure, publicProcedure, router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import {
  getConversationVersion,
  withConversationClearLock,
  withConversationWriteLockOrThrow,
} from '@/server/services/conversationWriteLock';
import { FileService } from '@/server/services/file';
import { invalidateCompactionIfMutatedPrefix } from '@/server/services/memoryCompactionInvalidate';
import {
  sanitizeServerToolMessageForClient,
  sanitizeServerToolMessagesForClient,
} from '@/server/services/serverToolMessage';

type ChatMessageList = UIChatMessage[];

const withCompactionPrefixInvalidation = async <Result>(
  ctx: { serverDB: LobeChatDatabase; userId: string },
  messageIds: string[],
  mutate: (messageModel: MessageModel) => Promise<Result>,
) => {
  if (messageIds.length === 0) {
    return mutate(new MessageModel(ctx.serverDB, ctx.userId));
  }

  return withConversationWriteLockOrThrow(ctx.serverDB, ctx.userId, async (transaction) => {
    const messageModel = new MessageModel(transaction, ctx.userId);
    const topicModel = new TopicModel(transaction, ctx.userId);
    await invalidateCompactionIfMutatedPrefix({
      messageIds,
      messageModel,
      topicModel,
    });
    return mutate(messageModel);
  });
};

const messageProcedure = authedProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;

  return opts.next({
    ctx: {
      fileService: new FileService(ctx.serverDB, ctx.userId),
      messageModel: new MessageModel(ctx.serverDB, ctx.userId),
    },
  });
});

export const messageRouter = router({
  batchCreateMessages: messageProcedure
    .input(
      z.union([
        z.array(z.any()),
        z.object({
          expectedConversationVersion: z.number().optional(),
          messages: z.array(z.any()),
        }),
      ]),
    )
    .mutation(async ({ input, ctx }): Promise<BatchTaskResult> => {
      const expectedConversationVersion = Array.isArray(input)
        ? undefined
        : input.expectedConversationVersion;
      const messages = Array.isArray(input) ? input : input.messages;
      const data = await withConversationWriteLockOrThrow(
        ctx.serverDB,
        ctx.userId,
        async (transaction) => {
          const messageModel = new MessageModel(transaction, ctx.userId);
          return messageModel.batchCreate(messages);
        },
        expectedConversationVersion,
      );

      return { added: data.rowCount as number, ids: [], skips: [], success: true };
    }),

  count: messageProcedure
    .input(
      z
        .object({
          endDate: z.string().optional(),
          range: z.tuple([z.string(), z.string()]).optional(),
          startDate: z.string().optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      return ctx.messageModel.count(input);
    }),

  countWords: messageProcedure
    .input(
      z
        .object({
          endDate: z.string().optional(),
          range: z.tuple([z.string(), z.string()]).optional(),
          startDate: z.string().optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      return ctx.messageModel.countWords(input);
    }),

  createMessage: messageProcedure
    .input(z.object({}).passthrough().partial())
    .mutation(async ({ input, ctx }) => {
      const { expectedConversationVersion, ...message } = input;
      const data = await withConversationWriteLockOrThrow(
        ctx.serverDB,
        ctx.userId,
        async (transaction) => {
          const messageModel = new MessageModel(transaction, ctx.userId);
          return messageModel.create(message as any);
        },
        expectedConversationVersion as number | undefined,
      );

      return data.id;
    }),

  createNewMessage: messageProcedure
    .input(z.object({}).passthrough().partial())
    .mutation(async ({ input, ctx }) => {
      const { expectedConversationVersion, ...message } = input;
      return withConversationWriteLockOrThrow(
        ctx.serverDB,
        ctx.userId,
        async (transaction) => {
          const messageModel = new MessageModel(transaction, ctx.userId);
          return messageModel.createNewMessage(message as any, {
            postProcessUrl: (path) => ctx.fileService.getUIFileUrl(path),
          });
        },
        expectedConversationVersion as number | undefined,
      );
    }),

  // TODO: it will be removed in V2
  getAllMessages: messageProcedure.query(async ({ ctx }): Promise<ChatMessageList> => {
    const messages = (await ctx.messageModel.queryAll()) as unknown as UIChatMessage[];
    return sanitizeServerToolMessagesForClient(messages);
  }),

  // TODO: it will be removed in V2
  getAllMessagesInSession: messageProcedure
    .input(
      z.object({
        sessionId: z.string().nullable().optional(),
      }),
    )
    .query(async ({ ctx, input }): Promise<ChatMessageList> => {
      const messages = (await ctx.messageModel.queryBySessionId(
        input.sessionId,
      )) as unknown as UIChatMessage[];
      return sanitizeServerToolMessagesForClient(messages);
    }),

  getConversationVersion: messageProcedure.query(async ({ ctx }) => {
    return getConversationVersion(ctx.serverDB, ctx.userId);
  }),

  getHeatmaps: messageProcedure.query(async ({ ctx }) => {
    return ctx.messageModel.getHeatmaps();
  }),

  // Single-message read scoped by id + user only — unlike getMessages/query it
  // applies no session/topic/group filter and no pagination, so it can confirm
  // a write landed for ANY conversation shape (used by finalization recovery).
  getMessageById: messageProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input, ctx }) => {
      const message = await ctx.messageModel.findById(input.id);
      return message
        ? sanitizeServerToolMessageForClient(message as unknown as UIChatMessage)
        : message;
    }),

  // TODO: 未来这部分方法也需要使用 authedProcedure
  getMessages: publicProcedure
    .input(
      z.object({
        current: z.number().optional(),
        groupId: z.string().nullable().optional(),
        pageSize: z.number().optional(),
        sessionId: z.string().nullable().optional(),
        topicId: z.string().nullable().optional(),
      }),
    )
    .query(async ({ input, ctx }) => {
      if (!ctx.userId) return [];
      const serverDB = await getServerDB();

      const messageModel = new MessageModel(serverDB, ctx.userId);
      const fileService = new FileService(serverDB, ctx.userId);

      const messages = await messageModel.query(input, {
        postProcessUrl: (path) => fileService.getUIFileUrl(path),
      });

      return sanitizeServerToolMessagesForClient(messages as unknown as UIChatMessage[]);
    }),

  rankModels: messageProcedure.query(async ({ ctx }) => {
    return ctx.messageModel.rankModels();
  }),

  removeAllMessages: messageProcedure.mutation(async ({ ctx }) => {
    return ctx.messageModel.deleteAllMessages();
  }),

  removeAllTopicsHistory: messageProcedure.mutation(async ({ ctx }) => {
    return withConversationClearLock(ctx.serverDB, ctx.userId, async (transaction) => {
      const messageModel = new MessageModel(transaction, ctx.userId);

      return messageModel.deleteAllTopicsHistoryInTransaction(transaction);
    });
  }),

  removeMessage: messageProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input, ctx }) => {
      return withCompactionPrefixInvalidation(ctx, [input.id], (messageModel) =>
        messageModel.deleteMessage(input.id),
      );
    }),

  removeMessageQuery: messageProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input, ctx }) => {
      return ctx.messageModel.deleteMessageQuery(input.id);
    }),

  removeMessages: messageProcedure
    .input(z.object({ ids: z.array(z.string()) }))
    .mutation(async ({ input, ctx }) => {
      return withCompactionPrefixInvalidation(ctx, input.ids, (messageModel) =>
        messageModel.deleteMessages(input.ids),
      );
    }),

  removeMessagesByAssistant: messageProcedure
    .input(
      z.object({
        groupId: z.string().nullable().optional(),
        sessionId: z.string().nullable().optional(),
        topicId: z.string().nullable().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      return ctx.messageModel.deleteMessagesBySession(
        input.sessionId,
        input.topicId,
        input.groupId,
      );
    }),

  removeMessagesByGroup: messageProcedure
    .input(
      z.object({
        groupId: z.string(),
        topicId: z.string().nullable().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      return ctx.messageModel.deleteMessagesBySession(null, input.topicId, input.groupId);
    }),

  rewindMessages: messageProcedure
    .input(z.object({ ids: z.array(z.string()) }))
    .mutation(async ({ input, ctx }) => {
      return withCompactionPrefixInvalidation(ctx, input.ids, (messageModel) =>
        messageModel.rewindMessages(input.ids),
      );
    }),

  searchMessages: messageProcedure
    .input(z.object({ keywords: z.string() }))
    .query(async ({ input, ctx }) => {
      const messages = (await ctx.messageModel.queryByKeyword(
        input.keywords,
      )) as unknown as UIChatMessage[];
      return sanitizeServerToolMessagesForClient(messages);
    }),

  update: messageProcedure
    .input(
      z.object({
        id: z.string(),
        value: z.object({}).passthrough().partial(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      if (!Object.hasOwn(input.value, 'content') && !Object.hasOwn(input.value, 'role')) {
        return ctx.messageModel.update(input.id, input.value);
      }

      return withCompactionPrefixInvalidation(ctx, [input.id], (messageModel) =>
        messageModel.update(input.id, input.value),
      );
    }),

  updateMessagePlugin: messageProcedure
    .input(
      z.object({
        id: z.string(),
        value: updateMessagePluginSchema.partial(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      return ctx.messageModel.updateMessagePlugin(input.id, input.value);
    }),

  updateMessageRAG: messageProcedure
    .input(UpdateMessageRAGParamsSchema)
    .mutation(async ({ input, ctx }) => {
      await ctx.messageModel.updateMessageRAG(input.id, input.value);
    }),

  updateMetadata: messageProcedure
    .input(
      z.object({
        id: z.string(),
        value: z.object({}).passthrough(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      return ctx.messageModel.updateMetadata(input.id, input.value);
    }),

  updatePluginError: messageProcedure
    .input(
      z.object({
        id: z.string(),
        value: z.object({}).passthrough().nullable(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      return ctx.messageModel.updateMessagePlugin(input.id, { error: input.value });
    }),

  updatePluginState: messageProcedure
    .input(
      z.object({
        id: z.string(),
        value: z.object({}).passthrough(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      return ctx.messageModel.updatePluginState(input.id, input.value);
    }),

  updateTTS: messageProcedure
    .input(
      z.object({
        id: z.string(),
        value: z
          .object({
            contentMd5: z.string().optional(),
            file: z.string().optional(),
            voice: z.string().optional(),
          })
          .or(z.literal(false)),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      if (input.value === false) {
        return ctx.messageModel.deleteMessageTTS(input.id);
      }

      return ctx.messageModel.updateTTS(input.id, input.value);
    }),

  updateTranslate: messageProcedure
    .input(
      z.object({
        id: z.string(),
        value: z
          .object({
            content: z.string().optional(),
            from: z.string().optional(),
            to: z.string(),
          })
          .or(z.literal(false)),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      if (input.value === false) {
        return ctx.messageModel.deleteMessageTranslate(input.id);
      }

      return ctx.messageModel.updateTranslate(input.id, input.value);
    }),
});

export type MessageRouter = typeof messageRouter;
