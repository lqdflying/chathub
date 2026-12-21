// @vitest-environment node
import { LOADING_FLAT } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';
import { getTestDB } from '@lobechat/database/test-utils';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';

import { ConversationGenerationModel } from '@/database/models/conversationGeneration';
import {
  agents,
  agentsToSessions,
  files,
  globalFiles,
  knowledgePages,
  messagePlugins,
  messages,
  sessions,
  topics,
  users,
} from '@/database/schemas';
import { decideConversationTool, previewKnowledge } from '@/server/services/conversationTools';
import { pageDetail, writePage } from '@/server/services/knowledge/pages';
import { KnowledgeIdentifier, attachmentRoot } from '@/tools/knowledge/model';
import { SandboxIdentifier } from '@/tools/sandbox/const';

import { executeConversationGeneration } from './execute';

const chat = vi.hoisted(() => vi.fn());
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeWithUserPayload: () => ({ chat }),
}));
vi.mock('./credentials', () => ({
  loadConversationRuntimeState: async () => ({}),
  resolveConversationRuntimePayload: async () => ({ runtimeProvider: 'openai' }),
}));
vi.mock('./payload', () => ({
  buildConversationChatPayload: async () => ({ payload: { messages: [] } }),
}));
vi.mock('@/server/services/file', () => ({
  FileService: class {
    async uploadBytes(key: string) {
      return { key };
    }
    async getUIFileUrl(key: string) {
      return key;
    }
    async getFullFileUrl(key: string) {
      return key;
    }
  },
}));
vi.mock('@/server/services/sandbox/profiles/catalog', () => ({
  resolveSandboxProfileForUser: async () => ({ ok: true, profile: { id: 'general' }, server: {} }),
}));
vi.mock('@/server/services/sandbox/registry', () => ({
  getSandboxProvider: () => ({
    withWorkspace: async (_: unknown, task: Function) =>
      task({
        markSynced: vi.fn(),
        readFile: async () => new TextEncoder().encode(randomUUID()),
        syncInputs: vi.fn(),
        workdir: '/tmp/workspace',
      }),
  }),
}));

const toolResponse = (name: string, args: object) => {
  const call = {
    function: { arguments: JSON.stringify(args), name },
    id: randomUUID(),
    index: 0,
    type: 'function',
  };
  return new Response('event: tool_calls\ndata: ' + JSON.stringify([call]) + '\n\n');
};

it.skipIf(!process.env.DATABASE_TEST_URL)(
  'attaches the file ID returned by a worker export after approval',
  async () => {
    const db = (await getTestDB()) as LobeChatDatabase;
    const userId = randomUUID(),
      agentId = randomUUID(),
      sessionId = randomUUID(),
      topicId = randomUUID();
    const plugins = [SandboxIdentifier, KnowledgeIdentifier];
    await db.insert(users).values({ id: userId });
    try {
      await db.insert(sessions).values({ id: sessionId, userId });
      await db.insert(agents).values({ id: agentId, userId, plugins });
      await db.insert(agentsToSessions).values({ agentId, sessionId, userId });
      await db.insert(topics).values({ id: topicId, userId, sessionId, title: 'Attachments' });
      const page = await db.transaction((tx) =>
        writePage(tx, userId, {
          markdown: 'Preserve this text',
          title: 'Attachments',
          notebook: agentId,
          parentId: null,
          deleted: false,
        }),
      );
      const [user, assistant] = await db
        .insert(messages)
        .values([
          { userId, sessionId, topicId, role: 'user', content: 'Attach the export' },
          { userId, sessionId, topicId, role: 'assistant', content: LOADING_FLAT },
        ])
        .returning({ id: messages.id });
      const model = new ConversationGenerationModel(db, userId);
      const op = await model.create({
        assistantMessageId: assistant.id,
        config: { model: 'local', plugins, provider: 'openai' },
        kind: 'chat',
        lane: topicId,
        sessionId,
        topicId,
        userMessageId: user.id,
      });
      const storedToolResult = async (name: string) => {
        const [row] = await db
          .select({ id: messages.id, content: messages.content, type: messagePlugins.type })
          .from(messages)
          .innerJoin(messagePlugins, eq(messages.id, messagePlugins.id))
          .where(and(eq(messages.topicId, topicId), eq(messagePlugins.apiName, name)));
        return { ...row, result: JSON.parse(row.content!) };
      };

      // A seeded plugin row would bypass the worker's classification of streamed tool calls.
      chat
        .mockResolvedValueOnce(
          toolResponse('lobe-sandbox____exportFile____builtin', { paths: ['note.txt'] }),
        )
        .mockResolvedValueOnce(
          toolResponse('lobe-knowledge-base____kb_read____builtin', { id: page.id }),
        )
        .mockImplementationOnce(async () => {
          const { id: pageId, revision } = (await storedToolResult('kb_read')).result.data;
          const { fileId } = (await storedToolResult('exportFile')).result.files[0];
          return toolResponse('lobe-knowledge-base____kb_attach____builtin', {
            fileId,
            pageId,
            revision,
          });
        })
        .mockResolvedValueOnce(new Response('event: text\ndata: "No proposal"\n\n'));
      await executeConversationGeneration({ db, operationId: op.id, userId });
      const exported = await storedToolResult('exportFile');
      expect(exported.result.success).toBe(true);
      const { fileId } = exported.result.files[0];
      const proposal = await storedToolResult('kb_attach');
      expect(proposal.result).toMatchObject({ status: 'pending' });
      expect(exported.type).toBe('builtin');
      expect(chat).toHaveBeenCalledTimes(3);
      const { proposalHash } = proposal.result;
      const preview = await previewKnowledge(db, userId, proposal.id, proposalHash);
      expect(preview.after).toContain(attachmentRoot + fileId);
      expect((await pageDetail(db, userId, page.id)).files).toEqual([]);
      await decideConversationTool(db, userId, {
        messageId: proposal.id,
        proposalHash,
        decision: { action: 'approve' },
      });
      const saved = await pageDetail(db, userId, page.id);
      expect(saved.files.map((file) => file.id)).toEqual([fileId]);
      expect(saved.page.markdown).toEqual(
        page.markdown + '\n\n[note.txt](' + attachmentRoot + fileId + ')',
      );
      expect(saved.page.revision).toBe(2);
    } finally {
      await db.delete(knowledgePages).where(eq(knowledgePages.userId, userId));
      await db.delete(files).where(eq(files.userId, userId));
      await db.delete(globalFiles).where(eq(globalFiles.creator, userId));
      await db.delete(users).where(eq(users.id, userId));
    }
  },
);
