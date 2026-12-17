import { UIChatMessage } from '@lobechat/types';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { INBOX_SESSION_ID } from '@/const/session';
import { DEFAULT_AGENT_CONFIG } from '@/const/settings';
import { chatService } from '@/services/chat';
import * as conversationGeneration from '@/services/conversationGeneration';
import { conversationToolsService } from '@/services/conversationTools';
import { messageService } from '@/services/message';
import { sessionService } from '@/services/session';
import { skillService } from '@/services/skill';
import { captureAccountMutationSnapshot } from '@/store/accountMutation';
import { useAgentStore } from '@/store/agent';
import { chatSelectors } from '@/store/chat/selectors';
import { useChatStore } from '@/store/chat/store';
import { deferredBrowserGenerationLaneKey } from '@/store/chat/utils/deferredBrowserGeneration';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { useSessionStore } from '@/store/session';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';

import { decideConversationTool, decideSkillProposal } from './action';
import { beginTopicHistoryRead, prepareTopicHistoryContinuation } from './topicHistoryResults';

vi.mock('@/components/AntdStaticMethods', () => ({
  notification: { warning: vi.fn() },
}));

vi.mock('@/helpers/durableConversationGeneration', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/helpers/durableConversationGeneration')>()),
  // Off-session continue requires the durable client path to pass the
  // !isCurrentConversation early return in internal_coreProcessMessage.
  isClientDurableConversationGenerationEnabled: vi.fn(() => true),
}));

const initialChatState = useChatStore.getInitialState();

describe('cross-session deferred tool continuation agent binding', () => {
  beforeEach(() => {
    useChatStore.setState(initialChatState, true);
    useUserStore.setState({ ownershipInvalidationGeneration: 0 } as any, false);
    useAgentStore.setState(
      {
        activeId: 'session-b',
        agentMap: {
          'session-a': {
            chatConfig: {
              enableCompressHistory: true,
              enableHistoryCount: true,
              enableUserMemoryArchive: true,
              searchMode: 'off',
            },
            model: 'kimi-k2.7-code',
            params: {},
            plugins: [],
            provider: 'moonshot',
            systemRole: 'session A role',
          },
          'session-b': {
            chatConfig: {
              enableCompressHistory: true,
              enableHistoryCount: true,
              enableUserMemoryArchive: true,
              searchMode: 'off',
            },
            model: 'mimo-v2.5-pro',
            params: {},
            plugins: [],
            provider: 'mimo',
            systemRole: 'session B role',
          },
        },
        defaultAgentConfig: { model: 'fallback', params: {}, provider: 'openai' },
      } as any,
      false,
    );
    useSessionStore.setState(
      {
        sessions: [
          { id: 'session-a', type: 'agent' },
          { id: 'session-b', type: 'agent' },
        ],
      } as any,
      false,
    );
    vi.spyOn(messageService, 'getConversationVersion').mockResolvedValue(undefined);
    vi.spyOn(messageService, 'createMessage').mockResolvedValue('assistant-created' as any);
    vi.spyOn(chatSelectors, 'getTraceIdByMessageId').mockReturnValue(vi.fn());
    vi.spyOn(conversationGeneration, 'tryEnqueueConversationGeneration').mockResolvedValue({
      deferred: true,
      reason: 'unsupported_tool',
      toolName: 'kagi',
    } as any);
  });

  it('refreshes the inbox role before enqueueing a continuation after navigation', async () => {
    const previous = useAgentStore.getState();
    const scope = vi.spyOn(authSelectors, 'currentUserScope').mockReturnValue('local');
    const config = vi
      .spyOn(sessionService, 'getSessionConfig')
      .mockResolvedValueOnce({ ...DEFAULT_AGENT_CONFIG, systemRole: 'Old inbox role' })
      .mockResolvedValue({ ...DEFAULT_AGENT_CONFIG, systemRole: 'Approved inbox role' });
    const sessions = vi.spyOn(useSessionStore.getState(), 'refreshSessions').mockResolvedValue();
    const decide = vi.spyOn(conversationToolsService, 'decide').mockResolvedValue({
      shouldContinue: true,
      status: 'approved',
    });
    const enqueue = vi.mocked(conversationGeneration.tryEnqueueConversationGeneration);
    enqueue.mockClear().mockResolvedValueOnce({
      id: 'op-inbox',
      kind: 'continue',
      lane: 'lane-inbox',
      revision: 1,
    } as any);
    const { unmount } = renderHook(() =>
      useAgentStore.getState().useInitInboxAgentStore(true, 'local'),
    );
    try {
      await waitFor(() =>
        expect(useAgentStore.getState().agentMap[INBOX_SESSION_ID]?.systemRole).toBe(
          'Old inbox role',
        ),
      );
      useChatStore.setState({
        activeId: INBOX_SESSION_ID,
        activeTopicId: 'topic-inbox',
        attachConversationGeneration: vi.fn(),
        messagesMap: {
          [messageMapKey(INBOX_SESSION_ID, 'topic-inbox')]: [
            { content: '', id: 'parent', role: 'assistant' },
            {
              content: '{"status":"pending"}',
              id: 'role',
              parentId: 'parent',
              plugin: { apiName: 'update_assistant_role', identifier: 'lobe-assistant-role' },
              role: 'tool',
            },
          ] as UIChatMessage[],
        },
      });
      const approval = decideConversationTool(useChatStore.getState, {
        decision: { action: 'approve' },
        messageId: 'role',
        proposalHash: 'a'.repeat(64),
      });
      useChatStore.setState({ activeId: 'session-b', activeTopicId: 'topic-b' });
      await approval;
      await vi.waitFor(() => expect(enqueue).toHaveBeenCalledOnce());
      expect(enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          config: expect.objectContaining({ systemRole: 'Approved inbox role' }),
          parentMessageId: 'role',
          topicId: 'topic-inbox',
        }),
      );
      expect(config).toHaveBeenLastCalledWith(INBOX_SESSION_ID);
    } finally {
      unmount();
      scope.mockRestore();
      config.mockRestore();
      sessions.mockRestore();
      decide.mockRestore();
      enqueue.mockClear();
      useAgentStore.setState(previous, true);
    }
  });

  it('enqueues exactly one durable continuation for a decision made before leaving the topic', async () => {
    const enqueue = vi.mocked(conversationGeneration.tryEnqueueConversationGeneration);
    enqueue.mockClear().mockResolvedValueOnce({
      assistantMessageId: 'follow-up',
      id: 'operation',
      kind: 'continue',
      lane: 'lane',
      laneGeneration: 2,
      revision: 1,
    } as any);
    const attach = vi.fn();
    vi.spyOn(skillService, 'decideSkillProposal').mockResolvedValue({
      identifier: 'reviewer',
      shouldContinue: true,
      status: 'rejected',
    });
    useChatStore.setState({
      activeId: 'session-a',
      activeTopicId: 'topic-a',
      attachConversationGeneration: attach,
      messagesMap: {
        [messageMapKey('session-a', 'topic-a')]: [
          { id: 'request', role: 'user', content: 'Change my skill' },
          { id: 'parent', role: 'assistant', content: '' },
          {
            id: 'proposal',
            parentId: 'parent',
            role: 'tool',
            content: '{"status":"pending"}',
            plugin: { apiName: 'update_skill', identifier: 'lobe-skill-loader' },
          },
        ] as UIChatMessage[],
      },
    });
    const decision = decideSkillProposal(useChatStore.getState, 'proposal', 'hash', false);
    useChatStore.setState({ activeId: 'session-b', activeTopicId: 'topic-b' });
    await decision;
    await vi.waitFor(() => expect(attach).toHaveBeenCalledTimes(1));
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ model: 'kimi-k2.7-code', provider: 'moonshot' }),
        idempotencyKey: 'continue:proposal',
        kind: 'continue',
        parentMessageId: 'proposal',
        sessionId: 'session-a',
        topicId: 'topic-a',
      }),
    );
    enqueue.mockClear();
  });

  it.each(['event', 'reconciliation'])(
    'keeps queued Topic History through interruption until success by %s',
    async (completion) => {
      const sessionId = 'session-a';
      const topicId = 'topic-a';
      const key = messageMapKey(sessionId, topicId);
      const tool = {
        content: '',
        id: 'history',
        parentId: 'parent',
        plugin: { identifier: 'lobe-topic-history' },
        role: 'tool',
      } as UIChatMessage;
      useChatStore.setState({
        activeId: sessionId,
        activeTopicId: topicId,
        messagesMap: { [key]: [tool] },
        refreshMessages: vi.fn(),
        refreshTopic: vi.fn(),
      });
      const account = captureAccountMutationSnapshot(useUserStore.getState())!;
      beginTopicHistoryRead(useChatStore, account, { message: tool, sessionId, topicId })!('body');
      const pending = () =>
        prepareTopicHistoryContinuation(useChatStore, [tool], key, 'parent')?.messages[0].content;
      const enqueue = async (id: string) => {
        vi.mocked(conversationGeneration.tryEnqueueConversationGeneration).mockResolvedValueOnce({
          assistantMessageId: 'reply',
          id,
          kind: 'continue',
          lane: 'lane',
          revision: 1,
          status: 'queued',
        } as any);
        await useChatStore.getState().triggerAIMessage({ parentId: tool.id });
        expect(pending()).toBe('body');
      };
      const finish = (operationId: string, status: string) =>
        useChatStore.getState().applyConversationGenerationEvent({
          createdAt: new Date().toISOString(),
          id: 1,
          operationId,
          payload: { status },
          revision: 2,
          type: 'done',
          userId: 'user-1',
        });

      await enqueue('first');
      expect(finish('first', 'interrupted').applied).toBe(true);
      expect(pending()).toBe('body');
      await enqueue('retry');
      if (completion === 'event') {
        expect(finish('retry', 'succeeded').applied).toBe(true);
      } else {
        vi.spyOn(
          conversationGeneration.conversationGenerationService,
          'getOperation',
        ).mockResolvedValueOnce({ id: 'retry', status: 'succeeded' } as any);
        await useChatStore.getState().reconcileConversationGeneration('retry');
      }
      expect(pending()).toBeUndefined();
      expect(tool.content).toBe('');
    },
  );

  it('pairs session A messages with session A model/provider after leave to session B', async () => {
    const parentToolId = 'tool-parent-a';
    const userId = 'user-a';
    const assistantPlaceholderId = 'assistant-a';
    const conversationKey = deferredBrowserGenerationLaneKey('session-a', 'topic-a', null);
    const streamSpy = vi.spyOn(chatService, 'createAssistantMessageStream').mockResolvedValue();
    const enqueueSpy = vi.mocked(conversationGeneration.tryEnqueueConversationGeneration);

    useChatStore.setState({
      activeId: 'session-b',
      activeTopicId: 'topic-b',
      conversationClearGeneration: 0,
      conversationNavigationGeneration: 1,
      conversationScopedClearGenerations: {
        [conversationKey]: 0,
      },
      deferredBrowserGenerationLanes: {
        [conversationKey]: {
          assistantMessageId: assistantPlaceholderId,
          reason: 'unsupported_tool',
          toolName: 'kagi',
        },
      },
      internal_createMessage: vi.fn().mockResolvedValue(assistantPlaceholderId),
      messagesMap: {
        [messageMapKey('session-a', 'topic-a')]: [
          { content: 'hello from A', id: userId, role: 'user', sessionId: 'session-a' },
          {
            content: 'tool result',
            id: parentToolId,
            parentId: assistantPlaceholderId,
            role: 'tool',
            sessionId: 'session-a',
          },
          {
            content: '…',
            id: assistantPlaceholderId,
            role: 'assistant',
            sessionId: 'session-a',
            tools: [],
          },
        ] as UIChatMessage[],
        [messageMapKey('session-b', 'topic-b')]: [],
      },
      // Summary/archives live only under session A; getTopicById would miss them
      // while activeId is session B.
      topicMaps: {
        'session-a': [
          {
            historySummary: 'Session A compacted summary',
            id: 'topic-a',
            metadata: {
              historySummaryLastMessageId: 'cursor-msg-a',
              memoryArchives: [
                {
                  at: Date.parse('2026-09-01T00:00:00.000Z'),
                  id: 'arch-a',
                  summaryExcerpt: 'Archive A only',
                },
              ],
            },
            title: 'Topic A',
          } as any,
        ],
        'session-b': [
          {
            historySummary: 'WRONG Session B summary',
            id: 'topic-b',
            metadata: {
              historySummaryLastMessageId: 'cursor-msg-b',
              memoryArchives: [
                {
                  at: Date.parse('2026-09-01T00:00:00.000Z'),
                  id: 'arch-b',
                  summaryExcerpt: 'Archive B wrong',
                },
              ],
            },
            title: 'Topic B',
          } as any,
        ],
      },
      refreshMessages: vi.fn(),
    });

    await useChatStore.getState().triggerAIMessage({
      conversationContext: {
        clearGeneration: 0,
        generation: 1,
        sessionId: 'session-a',
        threadId: null,
        topicId: 'topic-a',
      },
      parentId: parentToolId,
    });

    expect(enqueueSpy).toHaveBeenCalled();
    const enqueueConfig = enqueueSpy.mock.calls[0]?.[0]?.config as {
      historySummary?: string;
      historySummaryLastMessageId?: string;
      model?: string;
      provider?: string;
      systemRole?: string;
    };
    expect(enqueueConfig.model).toBe('kimi-k2.7-code');
    expect(enqueueConfig.provider).toBe('moonshot');
    expect(enqueueConfig.systemRole).toBe('session A role');
    expect(enqueueConfig.model).not.toBe('mimo-v2.5-pro');
    expect(enqueueConfig.historySummary).toContain('Session A compacted summary');
    expect(enqueueConfig.historySummary).toContain('Archive A only');
    expect(enqueueConfig.historySummary).not.toContain('WRONG Session B summary');
    expect(enqueueConfig.historySummaryLastMessageId).toBe('cursor-msg-a');

    expect(streamSpy).toHaveBeenCalled();
    const streamArgs = streamSpy.mock.calls[0]?.[0] as {
      historySummary?: string;
      params?: { model?: string; provider?: string };
    };
    expect(streamArgs.params?.model).toBe('kimi-k2.7-code');
    expect(streamArgs.params?.provider).toBe('moonshot');
    expect(streamArgs.historySummary).toContain('Session A compacted summary');
    expect(streamArgs.historySummary).toContain('Archive A only');
    expect(streamArgs.historySummary).not.toContain('WRONG Session B summary');
  });
});
