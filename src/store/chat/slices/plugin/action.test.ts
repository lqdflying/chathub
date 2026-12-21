import {
  DEFAULT_INBOX_AVATAR,
  PLUGIN_SCHEMA_API_MD5_PREFIX,
  PLUGIN_SCHEMA_SEPARATOR,
} from '@lobechat/const';
import { ToolNameResolver } from '@lobechat/context-engine';
import { ChatToolPayload, MessageToolCall, UIChatMessage } from '@lobechat/types';
import { act, renderHook, waitFor } from '@testing-library/react';
import { Mock, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as generationDebugClient from '@/libs/logger/generationDebugClient';
import { sanitizeServerToolMessagesForClient } from '@/server/services/serverToolMessage';
import { chatService } from '@/services/chat';
import { conversationToolsService } from '@/services/conversationTools';
import { messageService } from '@/services/message';
import { skillService } from '@/services/skill';
import { toolTelemetryService } from '@/services/toolTelemetry';
import { topicService } from '@/services/topic';
import { agentSelectors } from '@/store/agent/selectors';
import { chatSelectors } from '@/store/chat/selectors';
import { useChatStore } from '@/store/chat/store';
import { deferredBrowserGenerationLaneKey } from '@/store/chat/utils/deferredBrowserGeneration';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { getSkillStoreState } from '@/store/skill';
import { useToolStore } from '@/store/tool';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';

import { decideConversationTool, decideSkillProposal } from './action';

const invokeStandaloneTypePlugin = useChatStore.getState().invokeStandaloneTypePlugin;
const initialChatState = useChatStore.getInitialState();
const initialToolState = useToolStore.getInitialState();
const initialUserState = useUserStore.getInitialState();

const createDeferred = <Value>() => {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((promiseResolve) => {
    resolve = promiseResolve;
  });

  return { promise, resolve };
};

vi.mock('zustand/traditional', async (importOriginal) => await importOriginal());

// Mock messageService
vi.mock('@/services/message', () => ({
  messageService: {
    getConversationVersion: vi.fn().mockResolvedValue(0),
    updateMessage: vi.fn(),
    updateMessageError: vi.fn(),
    updateMessagePluginState: vi.fn(),
    updateMessagePluginArguments: vi.fn(),
    createMessage: vi.fn(),
  },
}));

vi.mock('@/services/toolTelemetry', () => ({
  toolTelemetryService: {
    getCapabilities: vi.fn(),
    reportToolBatch: vi.fn(),
    reportToolCompletion: vi.fn(),
  },
}));

beforeEach(() => {
  useChatStore.setState(initialChatState, true);
  useToolStore.setState(initialToolState, true);
  useUserStore.setState(initialUserState, true);
  vi.mocked(messageService.getConversationVersion).mockResolvedValue(0);
  vi.mocked(toolTelemetryService.getCapabilities).mockResolvedValue({
    cacheContinuationEnabled: false,
    toolLifecycleEnabled: false,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ChatPluginAction', () => {
  describe('summaryPluginContent', () => {
    it('should summarize plugin content', async () => {
      const messageId = 'message-id';
      const toolMessage = {
        id: messageId,
        role: 'tool',
        content: 'Tool content to summarize',
      } as UIChatMessage;

      const internal_coreProcessMessageMock = vi.fn();

      act(() => {
        useChatStore.setState({
          activeId: 'session-id',
          messagesMap: { [messageMapKey('session-id')]: [toolMessage] },
          internal_coreProcessMessage: internal_coreProcessMessageMock,
        });
      });

      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.summaryPluginContent(messageId);
      });

      expect(internal_coreProcessMessageMock).toHaveBeenCalledWith(
        [
          {
            role: 'assistant',
            content: '作为一名总结专家，请结合以上系统提示词，将以下内容进行总结：',
          },
          {
            ...toolMessage,
            meta: {
              avatar: DEFAULT_INBOX_AVATAR,
              backgroundColor: 'rgba(0,0,0,0)',
              description: undefined,
              title: undefined,
            },
            content: toolMessage.content,
            role: 'assistant',
            name: undefined,
            tool_call_id: undefined,
          },
        ],
        messageId,
      );
    });

    it('should not summarize non-tool messages', async () => {
      const messageId = 'message-id';
      const nonToolMessage = {
        id: messageId,
        role: 'user',
        content: 'User message',
      } as UIChatMessage;

      const internal_coreProcessMessageMock = vi.fn();

      act(() => {
        useChatStore.setState({
          activeId: 'session-id',
          messagesMap: { [messageMapKey('session-id')]: [nonToolMessage] },
          internal_coreProcessMessage: internal_coreProcessMessageMock,
        });
      });

      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.summaryPluginContent(messageId);
      });

      expect(internal_coreProcessMessageMock).not.toHaveBeenCalled();
    });
  });

  describe('internal_togglePluginApiCalling', () => {
    it('should toggle plugin API calling state', () => {
      const messageId = 'message-id';
      const action = 'test-action';
      const store = useChatStore.getState();

      let abortController: AbortController | undefined;
      act(() => {
        abortController = store.internal_togglePluginApiCalling(true, messageId, action);
      });

      expect(abortController).toBeInstanceOf(AbortController);
      expect(useChatStore.getState().pluginApiLoadingIds).toEqual([messageId]);
      expect(useChatStore.getState().pluginApiAbortControllers[messageId]).toBe(abortController);

      act(() => {
        store.internal_togglePluginApiCalling(false, messageId, action, abortController);
      });

      expect(useChatStore.getState().pluginApiLoadingIds).toEqual([]);
      expect(useChatStore.getState().pluginApiAbortControllers).toEqual({});
    });
  });

  describe('fillPluginMessageContent', () => {
    it('should update message content and trigger the ai message', async () => {
      // 设置模拟函数的返回值
      const mockCurrentChats: any[] = [];
      vi.spyOn(chatSelectors, 'activeBaseChats').mockReturnValue(mockCurrentChats);

      // 设置初始状态
      const initialState = {
        messages: [],
        internal_coreProcessMessage: vi.fn(),
        refreshMessages: vi.fn(),
      };
      useChatStore.setState(initialState);

      const { result } = renderHook(() => useChatStore());

      const messageId = 'message-id';
      const newContent = 'Updated content';

      await act(async () => {
        await result.current.fillPluginMessageContent(messageId, newContent, true);
      });

      // 验证 messageService.internal_updateMessageContent 是否被正确调用
      expect(messageService.updateMessage).toHaveBeenCalledWith(messageId, { content: newContent });

      // 验证 refreshMessages 是否被调用
      expect(result.current.refreshMessages).toHaveBeenCalled();

      // 验证 coreProcessMessage 是否被正确调用
      expect(result.current.internal_coreProcessMessage).toHaveBeenCalledWith(
        mockCurrentChats,
        messageId,
        expect.objectContaining({ isToolContinuation: true }),
      );
    });
    it('should update message content and not trigger ai message', async () => {
      // 设置模拟函数的返回值
      const mockCurrentChats: any[] = [];
      vi.spyOn(chatSelectors, 'activeBaseChats').mockReturnValue(mockCurrentChats);

      // 设置初始状态
      const initialState = {
        messages: [],
        coreProcessMessage: vi.fn(),
        internal_coreProcessMessage: vi.fn(),
        refreshMessages: vi.fn(),
      };
      useChatStore.setState(initialState);

      const { result } = renderHook(() => useChatStore());

      const messageId = 'message-id';
      const newContent = 'Updated content';

      await act(async () => {
        await result.current.fillPluginMessageContent(messageId, newContent);
      });

      // 验证 messageService.internal_updateMessageContent 是否被正确调用
      expect(messageService.updateMessage).toHaveBeenCalledWith(messageId, { content: newContent });

      // 验证 refreshMessages 是否被调用
      expect(result.current.refreshMessages).toHaveBeenCalled();

      // 验证 coreProcessMessage 没有被正确调用
      expect(result.current.internal_coreProcessMessage).not.toHaveBeenCalled();
    });
  });

  describe('invokeDefaultTypePlugin', () => {
    it('should run the default plugin type and update message content', async () => {
      const pluginPayload = { apiName: 'testApi', arguments: { key: 'value' } };
      const messageId = 'message-id';
      const pluginApiResponse = 'Plugin API response';

      const storeState = useChatStore.getState();

      vi.spyOn(storeState, 'refreshMessages');
      vi.spyOn(storeState, 'triggerAIMessage').mockResolvedValue(undefined);
      vi.spyOn(storeState, 'internal_togglePluginApiCalling').mockReturnValue(undefined);

      const runSpy = vi.spyOn(chatService, 'runPluginApi').mockResolvedValue({
        text: pluginApiResponse,
        traceId: '',
      });

      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.invokeDefaultTypePlugin(messageId, pluginPayload);
      });

      expect(storeState.internal_togglePluginApiCalling).toHaveBeenCalledWith(
        true,
        messageId,
        expect.any(String),
      );
      expect(runSpy).toHaveBeenCalledWith(pluginPayload, { signal: undefined, trace: {} });
      expect(messageService.updateMessage).toHaveBeenCalledWith(messageId, {
        content: pluginApiResponse,
      });
      expect(storeState.refreshMessages).toHaveBeenCalled();
      expect(storeState.internal_togglePluginApiCalling).toHaveBeenCalledWith(
        false,
        'message-id',
        'plugin/fetchPlugin/end',
      );
    });

    it('should handle errors when the plugin API call fails', async () => {
      const pluginPayload = { apiName: 'testApi', arguments: { key: 'value' } };
      const messageId = 'message-id';
      const error = new Error('API call failed');

      const storeState = useChatStore.getState();
      vi.spyOn(storeState, 'refreshMessages');
      vi.spyOn(storeState, 'triggerAIMessage').mockResolvedValue(undefined);
      vi.spyOn(storeState, 'internal_togglePluginApiCalling').mockReturnValue(undefined);

      vi.spyOn(chatService, 'runPluginApi').mockRejectedValue(error);

      const { result } = renderHook(() => useChatStore());
      await act(async () => {
        await result.current.invokeDefaultTypePlugin(messageId, pluginPayload);
      });

      expect(storeState.internal_togglePluginApiCalling).toHaveBeenCalledWith(
        true,
        messageId,
        expect.any(String),
      );
      expect(chatService.runPluginApi).toHaveBeenCalledWith(pluginPayload, { trace: {} });
      expect(messageService.updateMessageError).toHaveBeenCalledWith(messageId, error);
      expect(storeState.refreshMessages).toHaveBeenCalled();
      expect(storeState.internal_togglePluginApiCalling).toHaveBeenCalledWith(
        false,
        'message-id',
        'plugin/fetchPlugin/end',
      );
      expect(storeState.triggerAIMessage).not.toHaveBeenCalled(); // 确保在错误情况下不调用此方法
    });
  });

  describe('decideSkillProposal', () => {
    const origin = messageMapKey('session', 'topic');
    const rows = () =>
      [
        { content: 'Edit the skill', id: 'user', role: 'user', threadId: 'thread' },
        { content: '', id: 'assistant', role: 'assistant', threadId: 'thread' },
        {
          content: '{"status":"pending"}',
          id: 'proposal',
          parentId: 'assistant',
          plugin: { apiName: 'update_skill', identifier: 'lobe-skill-loader' },
          role: 'tool',
          threadId: 'thread',
        },
      ] as UIChatMessage[];

    beforeEach(() => {
      vi.spyOn(getSkillStoreState(), 'refreshSkills').mockResolvedValue();
      useChatStore.setState({
        activeId: 'session',
        activeTopicId: 'topic',
        internal_coreProcessMessage: vi.fn().mockResolvedValue(undefined),
        messagesMap: { [origin]: rows() },
      });
    });

    it.each(['approved', 'rejected'])(
      'continues the original thread once with the %s decision after navigation',
      async (status) => {
        const decision = createDeferred<{
          identifier: string;
          shouldContinue: boolean;
          status: string;
        }>();
        vi.spyOn(skillService, 'decideSkillProposal').mockReturnValue(decision.promise);
        const update = decideSkillProposal(
          useChatStore.getState,
          'proposal',
          'hash',
          status === 'approved',
        );
        useChatStore.setState({ activeId: 'other', activeTopicId: 'elsewhere' });
        decision.resolve({ identifier: 'reviewer', shouldContinue: true, status });
        await update;

        const { internal_coreProcessMessage, messagesMap } = useChatStore.getState();
        expect(internal_coreProcessMessage).toHaveBeenCalledTimes(1);
        expect(internal_coreProcessMessage).toHaveBeenCalledWith(
          expect.arrayContaining([
            expect.objectContaining({
              content: JSON.stringify({ identifier: 'reviewer', status }),
              id: 'proposal',
            }),
          ]),
          'proposal',
          expect.objectContaining({
            conversationContext: expect.objectContaining({
              sessionId: 'session',
              threadId: 'thread',
              topicId: 'topic',
            }),
            isToolContinuation: true,
          }),
        );
        expect(messagesMap[messageMapKey('other', 'elsewhere')]).toBeUndefined();
        expect(getSkillStoreState().refreshSkills).toHaveBeenCalledTimes(
          status === 'approved' ? 1 : 0,
        );
      },
    );

    it.each(['sibling', 'stop', 'newer', 'account'])(
      'does not start a follow-up for %s',
      async (blocker) => {
        vi.spyOn(skillService, 'decideSkillProposal').mockResolvedValue({
          identifier: 'reviewer',
          shouldContinue: blocker !== 'sibling',
          status: 'approved',
        });
        const update = decideSkillProposal(useChatStore.getState, 'proposal', 'hash', true);
        if (blocker === 'account')
          useUserStore.setState({
            ownershipInvalidationGeneration:
              useUserStore.getState().ownershipInvalidationGeneration + 1,
          });
        if (blocker === 'stop') useChatStore.setState({ conversationClearGeneration: 2 });
        if (blocker === 'newer')
          useChatStore.setState({
            messagesMap: { [origin]: [...rows(), { ...rows()[0], id: 'other' }] },
          });
        await update;
        expect(useChatStore.getState().internal_coreProcessMessage).not.toHaveBeenCalled();
        if (blocker === 'account')
          expect(getSkillStoreState().refreshSkills).not.toHaveBeenCalled();
      },
    );

    it('continues a group decision as the member who proposed it', async () => {
      const groupRows = rows().map((row) => ({ ...row, groupId: 'session', threadId: null }));
      groupRows[1].agentId = 'member';
      const processMember = vi.fn().mockResolvedValue(undefined);
      useChatStore.setState({
        internal_processAgentMessage: processMember,
        messagesMap: { [origin]: groupRows },
      });
      vi.spyOn(skillService, 'decideSkillProposal').mockResolvedValue({
        identifier: 'reviewer',
        shouldContinue: true,
        status: 'rejected',
      });
      await decideSkillProposal(useChatStore.getState, 'proposal', 'hash', false);
      expect(processMember).toHaveBeenCalledWith(
        'session',
        'member',
        undefined,
        undefined,
        undefined,
        undefined,
        true,
      );
      expect(useChatStore.getState().internal_coreProcessMessage).not.toHaveBeenCalled();
    });
  });

  it.each(['other member', 'same member', 'new user'])(
    'checks the requesting group member before resuming after a reply from %s',
    async (newer) => {
      const groupId = 'group';
      const rows = [
        { agentId: 'a', content: '', groupId, id: 'first', role: 'assistant', targetId: 'user' },
        {
          agentId: newer === 'other member' ? 'b' : 'a',
          content: 'Later',
          groupId,
          id: 'later',
          role: newer === 'new user' ? 'user' : 'assistant',
        },
        {
          content: '{"status":"pending"}',
          groupId,
          id: 'ask',
          parentId: 'first',
          plugin: { apiName: 'ask_user', identifier: 'lobe-ask-user' },
          role: 'tool',
        },
      ] as UIChatMessage[];
      const processMember = vi.fn().mockResolvedValue(undefined);
      useChatStore.setState({
        activeId: groupId,
        activeTopicId: 'topic',
        internal_processAgentMessage: processMember,
        messagesMap: { [messageMapKey(groupId, 'topic')]: rows },
      });
      vi.spyOn(conversationToolsService, 'decide').mockResolvedValue({
        shouldContinue: true,
        status: 'skipped',
      });
      await decideConversationTool(useChatStore.getState, {
        decision: { action: 'skip' },
        messageId: 'ask',
        proposalHash: 'b'.repeat(64),
      });
      if (newer !== 'other member') {
        expect(processMember).not.toHaveBeenCalled();
        return;
      }
      expect(processMember).toHaveBeenCalledOnce();
      expect(processMember).toHaveBeenCalledWith(
        groupId,
        'a',
        'user',
        undefined,
        undefined,
        undefined,
        true,
      );
    },
  );

  describe('triggerToolCalls', () => {
    it('pauses a checklist and question batch until the user submits and resumes with the saved answers', async () => {
      const key = messageMapKey('session', 'topic');
      const todos = [{ status: 'in_progress' as const, task: 'Select format' }];
      const questions = [{ question: 'Which format?', options: ['JSON', 'Text'] }];
      const tools = [
        {
          identifier: 'lobe-todo',
          apiName: 'update_todos',
          arguments: JSON.stringify({ todos }),
          id: 'todo',
        },
        {
          identifier: 'lobe-ask-user',
          apiName: 'ask_user',
          arguments: JSON.stringify({ questions }),
          id: 'ask',
        },
      ].map((tool) => ({ ...tool, type: 'builtin' as const }));
      const stored = [
        { content: 'Plan the export', id: 'user', role: 'user' },
        { content: '', id: 'assistant', role: 'assistant', tools },
      ] as UIChatMessage[];
      const refreshMessages = async () => {
        useChatStore.setState({
          messagesMap: { [key]: sanitizeServerToolMessagesForClient(stored) },
        });
      };
      const process = vi.fn().mockResolvedValue(true);
      const proposalHash = 'b'.repeat(64);
      const answers = [{ choices: ['JSON'] }];
      const prepare = vi
        .spyOn(conversationToolsService, 'prepare')
        .mockImplementation(async ({ apiName }) =>
          apiName === 'update_todos' ? { todos } : { proposalHash, status: 'pending' as const },
        );
      const decide = vi
        .spyOn(conversationToolsService, 'decide')
        .mockResolvedValue({ answers, status: 'answered', shouldContinue: true });
      useChatStore.setState({
        activeId: 'session',
        activeTopicId: 'topic',
        internal_coreProcessMessage: process,
        internal_createMessage: async (message) => {
          const id = message.tool_call_id!;
          stored.push({ ...message, id } as UIChatMessage);
          await refreshMessages();
          return id;
        },
        refreshMessages,
      });
      await refreshMessages();
      await vi.mocked(messageService.updateMessage).withImplementation(
        async (id, update) => {
          Object.assign(stored.find((item) => item.id === id)!, update);
        },
        () => useChatStore.getState().triggerToolCalls('assistant'),
      );
      expect(prepare).toHaveBeenCalledWith({
        apiName: 'ask_user',
        args: { questions },
        identifier: 'lobe-ask-user',
        parentId: 'assistant',
      });
      expect(process).not.toHaveBeenCalled();
      await refreshMessages();
      const row = (id: string) =>
        useChatStore.getState().messagesMap[key].find((m) => m.id === id)!;
      expect(JSON.parse(row('ask').content)).toEqual({ proposalHash, status: 'pending' });
      expect(JSON.parse(row('todo').content)).toEqual({ todos });
      const input = {
        messageId: 'ask',
        proposalHash,
        decision: { action: 'submit' as const, answers },
      };
      await decideConversationTool(useChatStore.getState, input);
      expect(decide).toHaveBeenCalledWith(input);
      expect(process).toHaveBeenCalledOnce();
      const sent = process.mock.calls[0][0] as UIChatMessage[];
      expect(JSON.parse(sent.find((m) => m.id === 'ask')!.content)).toEqual({
        answers,
        status: 'answered',
      });
    });

    it('restores the original history result after skill approval without exposing it in the chat', async () => {
      const key = messageMapKey('session', 'topic');
      const answer = { messages: [{ content: 'original history' }] };
      const tools = [
        {
          apiName: 'readTopic',
          arguments: '{"topicId":"earlier"}',
          id: 'history',
          identifier: 'lobe-topic-history',
        },
        {
          apiName: 'update_skill',
          arguments: '{"name":"reviewer"}',
          id: 'proposal',
          identifier: 'lobe-skill-loader',
        },
      ].map((tool) => ({ ...tool, type: 'builtin' as const }));
      const stored = [
        { content: 'Read earlier work', id: 'user', role: 'user' },
        { content: '', id: 'assistant', role: 'assistant', tools },
      ] as UIChatMessage[];
      const refreshMessages = async () => {
        useChatStore.setState({
          messagesMap: { [key]: sanitizeServerToolMessagesForClient(stored) },
        });
      };
      const process = vi.fn().mockResolvedValue(true);
      vi.spyOn(agentSelectors, 'getAgentConfigById').mockReturnValue(
        () => ({ plugins: ['lobe-topic-history'] }) as any,
      );
      const read = vi.spyOn(topicService, 'runHistoryTool').mockResolvedValue(answer);
      vi.spyOn(skillService, 'prepareSkillTool').mockResolvedValue({
        identifier: 'reviewer',
        proposalHash: 'a'.repeat(64),
        status: 'pending',
      });
      vi.spyOn(skillService, 'decideSkillProposal').mockResolvedValue({
        identifier: 'reviewer',
        shouldContinue: true,
        status: 'approved',
      });
      vi.spyOn(getSkillStoreState(), 'refreshSkills').mockResolvedValue();
      useChatStore.setState({
        activeId: 'session',
        activeTopicId: 'topic',
        internal_coreProcessMessage: process,
        internal_createMessage: async (message) => {
          const id = message.tool_call_id!;
          stored.push({ ...message, id } as UIChatMessage);
          await refreshMessages();
          return id;
        },
        refreshMessages,
      });
      await refreshMessages();
      await vi.mocked(messageService.updateMessage).withImplementation(
        async (id, update) => {
          Object.assign(stored.find((item) => item.id === id)!, update);
        },
        () => useChatStore.getState().triggerToolCalls('assistant'),
      );
      expect(process).not.toHaveBeenCalled();
      const historyRow = () =>
        useChatStore.getState().messagesMap[key].find((row) => row.id === 'history');
      expect(historyRow()).toMatchObject({ content: '', pluginState: { success: true } });
      await decideSkillProposal(useChatStore.getState, 'proposal', 'a'.repeat(64), true);
      await waitFor(() => expect(process).toHaveBeenCalledOnce());
      const sent = (index: number) =>
        (process.mock.calls[index][0] as UIChatMessage[]).find((row) => row.id === 'history')
          ?.content;
      expect(sent(0)).toBe(JSON.stringify(answer));
      expect(historyRow()?.content).toBe('');
      await useChatStore.getState().triggerAIMessage({ parentId: 'proposal' });
      expect(sent(1)).toBe('');
      expect(read).toHaveBeenCalledOnce();
    });

    it('keeps refreshed Topic History rows redacted while continuing with each result once', async () => {
      const mapKey = messageMapKey('session-id', 'topic-id');
      const tools = ['a', 'b'].map((id) => ({
        apiName: 'readTopic',
        arguments: JSON.stringify({ topicId: id }),
        id,
        identifier: 'lobe-topic-history',
        type: 'builtin' as const,
      }));
      const stored = [
        { content: '', id: 'assistant', role: 'assistant', tools },
      ] as UIChatMessage[];
      const refreshMessages = vi.fn(async () => {
        useChatStore.setState({
          messagesMap: { [mapKey]: sanitizeServerToolMessagesForClient(stored) },
        });
      });
      const continueModel = vi.fn();
      vi.spyOn(agentSelectors, 'getAgentConfigById').mockReturnValue(
        () => ({ plugins: ['lobe-topic-history'] }) as any,
      );
      vi.spyOn(topicService, 'runHistoryTool').mockImplementation(async ({ args }) =>
        (args as { topicId: string }).topicId === 'a'
          ? { messages: [{ content: 'original text' }] }
          : { error: 'Topic not found.' },
      );
      useChatStore.setState({
        activeId: 'session-id',
        activeTopicId: 'topic-id',
        internal_coreProcessMessage: continueModel,
        internal_createMessage: async (message) => {
          const id = 'row-' + message.tool_call_id;
          stored.push({ ...message, id } as UIChatMessage);
          await refreshMessages();
          return id;
        },
        messagesMap: { [mapKey]: [...stored] },
        refreshMessages,
      });

      await vi.mocked(messageService.updateMessage).withImplementation(
        async (id, update) => {
          const row = stored.find((item) => item.id === id);
          if (row) Object.assign(row, update);
        },
        () => useChatStore.getState().triggerToolCalls('assistant'),
      );

      expect(continueModel).toHaveBeenCalledOnce();
      const sent = continueModel.mock.calls[0][0] as UIChatMessage[];
      expect(sent.filter((row) => row.role === 'tool').map(({ content, id }) => [id, content]))
        .toEqual([
          ['row-a', '{"messages":[{"content":"original text"}]}'],
          ['row-b', '{"error":"Topic not found."}'],
        ]);
      expect(useChatStore.getState().messagesMap[mapKey].slice(1)).toMatchObject([
        { content: '', id: 'row-a', pluginState: { success: true } },
        { content: '', id: 'row-b', pluginState: { success: false } },
      ]);
    });

    it.each([true, false])(
      'resumes loaded skills only without a pending sibling (proposal %s)',
      async (withProposal) => {
        const load: ChatToolPayload = {
          apiName: 'load_skill',
          arguments: '{"name":"reviewer"}',
          id: 'read',
          identifier: 'lobe-skill-loader',
          type: 'builtin',
        };
        const create: ChatToolPayload = {
          ...load,
          apiName: 'create_skill',
          id: 'create',
          arguments: '{"name":"notes","description":"Take notes","instructions":"List actions"}',
        };
        const loaded = {
          contentHash: 'v1',
          identifier: 'reviewer',
          name: 'reviewer',
          status: 'loaded' as const,
        };
        const pending = {
          baseHash: undefined,
          identifier: 'notes',
          proposalHash: 'a'.repeat(64),
          status: 'pending' as const,
        };
        const proposal = createDeferred<typeof pending>();
        vi.spyOn(skillService, 'prepareSkillTool').mockImplementation(async ({ apiName }) =>
          apiName === 'create_skill' ? proposal.promise : loaded,
        );
        const assistant = {
          content: '',
          id: 'assistant',
          role: 'assistant',
          tools: withProposal ? [create, load] : [load],
        } as UIChatMessage;
        const mapKey = messageMapKey('session-id', 'topic-id');
        const triggerAIMessage = vi.fn();
        const laneKey = deferredBrowserGenerationLaneKey('session-id', 'topic-id', null);
        useChatStore.setState({
          deferredBrowserGenerationLanes: {
            [laneKey]: {
              assistantMessageId: assistant.id,
              reason: 'unsupported_tool',
              threadId: null,
            },
          },
          activeId: 'session-id',
          activeTopicId: 'topic-id',
          internal_createMessage: async (message) => {
            const id = 'row-' + message.tool_call_id;
            useChatStore.setState((state) => ({
              messagesMap: {
                [mapKey]: [...state.messagesMap[mapKey], { ...message, id } as UIChatMessage],
              },
            }));
            return id;
          },
          messagesMap: { [mapKey]: [assistant] },
          refreshMessages: vi.fn(),
          triggerAIMessage,
        });
        vi.mocked(messageService.updateMessage).mockClear();

        const batch = useChatStore.getState().triggerToolCalls(assistant.id);
        await waitFor(() =>
          expect(messageService.updateMessage).toHaveBeenCalledWith('row-read', {
            content: JSON.stringify(loaded),
          }),
        );
        if (withProposal) {
          expect(triggerAIMessage).not.toHaveBeenCalled();
          proposal.resolve(pending);
        }
        await batch;
        if (withProposal) {
          expect(messageService.updateMessage).toHaveBeenCalledWith('row-create', {
            content: JSON.stringify(pending),
          });
          expect(triggerAIMessage).not.toHaveBeenCalled();
          expect(useChatStore.getState().deferredBrowserGenerationLanes[laneKey]).toBeUndefined();
        } else {
          expect(triggerAIMessage).toHaveBeenCalledWith(
            expect.objectContaining({ parentId: 'row-read' }),
          );
        }
      },
    );

    it('should trigger tool calls for the assistant message', async () => {
      const assistantId = 'assistant-id';
      const message = {
        id: assistantId,
        role: 'assistant',
        content: 'Assistant message',
        tools: [
          {
            id: 'tool1',
            type: 'standalone',
            identifier: 'plugin1',
            apiName: 'api1',
            arguments: '{}',
          },
          {
            id: 'tool2',
            type: 'markdown',
            identifier: 'plugin2',
            apiName: 'api2',
            arguments: '{}',
          },
          {
            id: 'tool3',
            type: 'builtin',
            identifier: 'builtin1',
            apiName: 'api3',
            arguments: '{}',
          },
          {
            id: 'tool4',
            type: 'default',
            identifier: 'plugin3',
            apiName: 'api4',
            arguments: '{}',
          },
        ],
      } as UIChatMessage;

      const invokeStandaloneTypePluginMock = vi.fn();
      const invokeMarkdownTypePluginMock = vi.fn();
      const invokeBuiltinToolMock = vi.fn();
      const invokeDefaultTypePluginMock = vi.fn().mockResolvedValue('Default tool response');
      const triggerAIMessageMock = vi.fn();
      const internal_createMessageMock = vi.fn().mockResolvedValue('tool-message-id');

      act(() => {
        useChatStore.setState({
          messagesMap: {
            [messageMapKey('session-id', 'topic-id')]: [message],
          },
          invokeStandaloneTypePlugin: invokeStandaloneTypePluginMock,
          invokeMarkdownTypePlugin: invokeMarkdownTypePluginMock,
          invokeBuiltinTool: invokeBuiltinToolMock,
          invokeDefaultTypePlugin: invokeDefaultTypePluginMock,
          triggerAIMessage: triggerAIMessageMock,
          internal_createMessage: internal_createMessageMock,
          activeId: 'session-id',
          activeTopicId: 'topic-id',
        });
      });

      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.triggerToolCalls(assistantId);
      });

      // Verify that tool messages were created for each tool call
      expect(internal_createMessageMock).toHaveBeenCalledTimes(4);
      expect(internal_createMessageMock).toHaveBeenNthCalledWith(
        1,
        {
          content: '',
          parentId: assistantId,
          plugin: message.tools![0],
          role: 'tool',
          sessionId: 'session-id',
          tool_call_id: 'tool1',
          topicId: 'topic-id',
          threadId: undefined,
          groupId: undefined,
        },
        { expectedConversationVersion: 0 },
      );
      expect(internal_createMessageMock).toHaveBeenNthCalledWith(
        2,
        {
          content: '',
          parentId: assistantId,
          plugin: message.tools![1],
          role: 'tool',
          sessionId: 'session-id',
          tool_call_id: 'tool2',
          topicId: 'topic-id',
          threadId: undefined,
          groupId: undefined,
        },
        { expectedConversationVersion: 0 },
      );
      expect(internal_createMessageMock).toHaveBeenNthCalledWith(
        3,
        {
          content: '',
          parentId: assistantId,
          plugin: message.tools![2],
          role: 'tool',
          sessionId: 'session-id',
          tool_call_id: 'tool3',
          topicId: 'topic-id',
          threadId: undefined,
          groupId: undefined,
        },
        { expectedConversationVersion: 0 },
      );
      expect(internal_createMessageMock).toHaveBeenNthCalledWith(
        4,
        {
          content: '',
          parentId: assistantId,
          plugin: message.tools![3],
          role: 'tool',
          sessionId: 'session-id',
          tool_call_id: 'tool4',
          topicId: 'topic-id',
          threadId: undefined,
          groupId: undefined,
        },
        { expectedConversationVersion: 0 },
      );

      // Verify that the appropriate plugin types were invoked
      expect(invokeStandaloneTypePluginMock).toHaveBeenCalledWith(
        'tool-message-id',
        message.tools![0],
      );
      expect(invokeMarkdownTypePluginMock).toHaveBeenCalledWith(
        'tool-message-id',
        message.tools![1],
      );
      expect(invokeBuiltinToolMock).toHaveBeenCalledWith(
        'tool-message-id',
        message.tools![2],
        undefined,
      );
      expect(invokeDefaultTypePluginMock).toHaveBeenCalledWith(
        'tool-message-id',
        message.tools![3],
      );

      // Verify that AI message was triggered for default type tool call
      // expect(getTraceIdByMessageIdMock).toHaveBeenCalledWith('tool-message-id');
      // expect(triggerAIMessageMock).toHaveBeenCalledWith({ traceId: 'trace-id' });
    });

    it('should not trigger AI message if no default type tool calls', async () => {
      const assistantId = 'assistant-id';
      const message = {
        id: assistantId,
        role: 'assistant',
        content: 'Assistant message',
        tools: [
          {
            id: 'tool1',
            type: 'standalone',
            identifier: 'plugin1',
            apiName: 'api1',
            arguments: '{}',
          },
          {
            id: 'tool2',
            type: 'markdown',
            identifier: 'plugin2',
            apiName: 'api2',
            arguments: '{}',
          },
          {
            id: 'tool3',
            type: 'builtin',
            identifier: 'builtin1',
            apiName: 'api3',
            arguments: '{}',
          },
        ],
      } as UIChatMessage;

      const invokeStandaloneTypePluginMock = vi.fn();
      const invokeMarkdownTypePluginMock = vi.fn();
      const invokeBuiltinToolMock = vi.fn();
      const triggerAIMessageMock = vi.fn();
      const internal_createMessageMock = vi.fn().mockResolvedValue('tool-message-id');

      act(() => {
        useChatStore.setState({
          invokeStandaloneTypePlugin: invokeStandaloneTypePluginMock,
          invokeMarkdownTypePlugin: invokeMarkdownTypePluginMock,
          invokeBuiltinTool: invokeBuiltinToolMock,
          triggerAIMessage: triggerAIMessageMock,
          internal_createMessage: internal_createMessageMock,
          activeId: 'session-id',
          messagesMap: {
            [messageMapKey('session-id', 'topic-id')]: [message],
          },
          activeTopicId: 'topic-id',
        });
      });

      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.triggerToolCalls(assistantId);
      });

      // Verify that tool messages were created for each tool call
      expect(internal_createMessageMock).toHaveBeenCalledTimes(3);

      // Verify that the appropriate plugin types were invoked
      expect(invokeStandaloneTypePluginMock).toHaveBeenCalledWith(
        'tool-message-id',
        message.tools![0],
      );
      expect(invokeMarkdownTypePluginMock).toHaveBeenCalledWith(
        'tool-message-id',
        message.tools![1],
      );
      expect(invokeBuiltinToolMock).toHaveBeenCalledWith(
        'tool-message-id',
        message.tools![2],
        undefined,
      );

      // Verify that AI message was not triggered
      expect(triggerAIMessageMock).not.toHaveBeenCalled();
    });

    it('does not resume the model after a failed text2image builtin tool', async () => {
      const assistantId = 'assistant-id';
      const message = {
        content: 'Assistant message',
        id: assistantId,
        role: 'assistant',
        tools: [
          {
            apiName: 'text2image',
            arguments: '{}',
            id: 'tool-image',
            identifier: 'lobe-image-designer',
            type: 'builtin',
          },
        ],
      } as UIChatMessage;
      const invokeBuiltinToolMock = vi.fn().mockResolvedValue({
        data: [{ prompt: 'p1' }],
        outcome: 'failed',
        shouldContinue: false,
      });
      const triggerAIMessageMock = vi.fn();
      const internal_createMessageMock = vi.fn().mockResolvedValue('tool-message-id');

      useChatStore.setState({
        activeId: 'session-id',
        activeTopicId: 'topic-id',
        internal_createMessage: internal_createMessageMock,
        invokeBuiltinTool: invokeBuiltinToolMock,
        messagesMap: {
          [messageMapKey('session-id', 'topic-id')]: [message],
        },
        triggerAIMessage: triggerAIMessageMock,
      });

      await useChatStore.getState().triggerToolCalls(assistantId);

      expect(invokeBuiltinToolMock).toHaveBeenCalled();
      expect(triggerAIMessageMock).not.toHaveBeenCalled();
    });

    it('does not continue tool calls when the parent message is not active', async () => {
      const assistantId = 'inactive-assistant';
      const assistantMessage = {
        content: 'Assistant message',
        id: assistantId,
        role: 'assistant',
        tools: [
          {
            apiName: 'api',
            arguments: '{}',
            id: 'tool-call',
            identifier: 'plugin',
            type: 'default',
          },
        ],
      } as UIChatMessage;
      const internalCreateMessage = vi.fn();
      const logSpy = vi
        .spyOn(generationDebugClient, 'logDeferredGenerationLane')
        .mockResolvedValue();

      useChatStore.setState({
        activeId: 'active-session',
        activeTopicId: 'active-topic',
        internal_createMessage: internalCreateMessage,
        messagesMap: {
          [messageMapKey('inactive-session', 'inactive-topic')]: [assistantMessage],
        },
      });

      await useChatStore.getState().triggerToolCalls(assistantId);

      expect(messageService.getConversationVersion).not.toHaveBeenCalled();
      expect(internalCreateMessage).not.toHaveBeenCalled();
      expect(logSpy).toHaveBeenCalledWith(
        'tool_loop_continue_skipped',
        expect.objectContaining({ reason: 'batch_gated' }),
      );
    });
  });

  describe('updatePluginState', () => {
    it('does not persist plugin state during an active owner mismatch', async () => {
      vi.spyOn(authSelectors, 'hasActiveUserStateOwnerMismatch').mockReturnValueOnce(true);
      const messageId = 'message-id';
      const message = { id: messageId, role: 'tool' } as UIChatMessage;
      useChatStore.setState({
        activeId: 'session-id',
        messagesMap: { [messageMapKey('session-id')]: [message] },
      });

      await useChatStore.getState().updatePluginState(messageId, { key: 'value' });

      expect(messageService.updateMessagePluginState).not.toHaveBeenCalled();
      expect(useChatStore.getState().messagesMap[messageMapKey('session-id')]).toEqual([message]);
    });

    it('should update the plugin state for a message', async () => {
      const messageId = 'message-id';
      const pluginStateValue = { key: 'value' };

      const initialState = {
        activeId: 'session-id',
        messagesMap: {
          [messageMapKey('session-id')]: [{ id: messageId, role: 'tool' } as UIChatMessage],
        },
        refreshMessages: vi.fn(),
      };
      useChatStore.setState(initialState);

      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.updatePluginState(messageId, pluginStateValue);
      });

      expect(messageService.updateMessagePluginState).toHaveBeenCalledWith(
        messageId,
        pluginStateValue,
      );
      expect(initialState.refreshMessages).toHaveBeenCalled();
    });

    it('does not refresh after ownership invalidates during plugin state persistence', async () => {
      const persistedState = createDeferred<void>();
      (messageService.updateMessagePluginState as Mock).mockReturnValue(persistedState.promise);
      const messageId = 'message-id';
      const refreshMessages = vi.fn();
      useChatStore.setState({
        activeId: 'session-id',
        messagesMap: {
          [messageMapKey('session-id')]: [{ id: messageId, role: 'tool' } as UIChatMessage],
        },
        refreshMessages,
      });

      const updatePromise = useChatStore.getState().updatePluginState(messageId, { key: 'value' });
      await waitFor(() => {
        expect(messageService.updateMessagePluginState).toHaveBeenCalled();
      });

      act(() => {
        useUserStore.setState({
          ownershipInvalidationGeneration:
            useUserStore.getState().ownershipInvalidationGeneration + 1,
        });
      });
      persistedState.resolve(undefined);
      await updatePromise;

      expect(refreshMessages).not.toHaveBeenCalled();
    });

    it('updates an explicit message resource without changing the active conversation', async () => {
      const messageId = 'inactive-tool-message';
      const inactiveMapKey = messageMapKey('inactive-session', 'inactive-topic');
      const activeMapKey = messageMapKey('active-session', 'active-topic');
      const refreshMessages = vi.fn();

      useChatStore.setState({
        activeId: 'active-session',
        activeTopicId: 'active-topic',
        messagesMap: {
          [activeMapKey]: [{ id: 'active-message', role: 'user' } as UIChatMessage],
          [inactiveMapKey]: [{ id: messageId, role: 'tool' } as UIChatMessage],
        },
        refreshMessages,
      });

      await useChatStore.getState().updatePluginState(messageId, { result: 'ready' });

      expect(messageService.updateMessagePluginState).toHaveBeenCalledWith(messageId, {
        result: 'ready',
      });
      expect(useChatStore.getState().messagesMap[inactiveMapKey][0].pluginState).toEqual({
        result: 'ready',
      });
      expect(useChatStore.getState().messagesMap[activeMapKey]).toEqual([
        { id: 'active-message', role: 'user' },
      ]);
      expect(refreshMessages).toHaveBeenCalledWith({
        clearGeneration: 0,
        generation: 0,
        sessionId: 'inactive-session',
        topicId: 'inactive-topic',
      });
    });
  });

  describe('createAssistantMessageByPlugin', () => {
    it('should create an assistant message and refresh messages', async () => {
      // 模拟 messageService.create 方法的实现
      (messageService.createMessage as Mock).mockResolvedValue({});

      // 设置初始状态并模拟 refreshMessages 方法
      const initialState = {
        refreshMessages: vi.fn(),
        activeId: 'session-id',
        activeTopicId: 'topic-id',
      };
      useChatStore.setState(initialState);

      const { result } = renderHook(() => useChatStore());

      const content = 'Test content';
      const parentId = 'parent-message-id';

      await act(async () => {
        await result.current.createAssistantMessageByPlugin(content, parentId);
      });

      // 验证 messageService.create 是否被带有正确参数调用
      expect(messageService.createMessage).toHaveBeenCalledWith({
        content,
        parentId,
        role: 'assistant',
        sessionId: initialState.activeId,
        topicId: initialState.activeTopicId,
      });

      // 验证 refreshMessages 是否被调用
      expect(result.current.refreshMessages).toHaveBeenCalled();
    });

    it('should handle errors when message creation fails', async () => {
      // 模拟 messageService.create 方法，使其抛出错误
      const errorMessage = 'Failed to create message';
      (messageService.createMessage as Mock).mockRejectedValue(new Error(errorMessage));

      // 设置初始状态并模拟 refreshMessages 方法
      const initialState = {
        refreshMessages: vi.fn(),
        activeId: 'session-id',
        activeTopicId: 'topic-id',
      };
      useChatStore.setState(initialState);

      const { result } = renderHook(() => useChatStore());

      const content = 'Test content';
      const parentId = 'parent-message-id';

      await act(async () => {
        await expect(
          result.current.createAssistantMessageByPlugin(content, parentId),
        ).rejects.toThrow(errorMessage);
      });

      // 验证 messageService.create 是否被带有正确参数调用
      expect(messageService.createMessage).toHaveBeenCalledWith({
        content,
        parentId,
        role: 'assistant',
        sessionId: initialState.activeId,
        topicId: initialState.activeTopicId,
      });

      // 验证 refreshMessages 是否没有被调用
      expect(result.current.refreshMessages).not.toHaveBeenCalled();
    });
  });

  describe('invokeBuiltinTool', () => {
    it.each([false, true])('respects the Knowledge retry decision (%s)', async (retryBlocked) => {
      const prepare = vi.spyOn(conversationToolsService, 'prepare').mockResolvedValueOnce({
        error: 'File unavailable',
        reason: 'file_unavailable',
        retryBlocked,
      });
      useChatStore.setState({
        activeId: 'session',
        activeTopicId: 'topic',
        internal_updateMessageContent: vi.fn(),
        messagesMap: {
          [messageMapKey('session', 'topic')]: [
            {
              id: 'tool',
              parentId: 'parent',
              role: 'tool',
              sessionId: 'session',
              topicId: 'topic',
            } as UIChatMessage,
          ],
        },
      });
      const result = await useChatStore.getState().invokeBuiltinTool('tool', {
        apiName: 'kb_attach',
        arguments: '{}',
        identifier: 'lobe-knowledge-base',
        type: 'builtin',
      } as ChatToolPayload);
      expect(prepare).toHaveBeenCalledOnce();
      expect(result).toMatchObject({ outcome: 'failed', shouldContinue: !retryBlocked });
    });

    it.each([false, true])('keeps history on the requesting topic and honors Stop (%s)', async (stop) => {
      const read = createDeferred<Record<string, unknown>>();
      const invoke = vi.spyOn(topicService, 'runHistoryTool').mockReturnValue(read.promise);
      const select = vi.spyOn(agentSelectors, 'getAgentConfigById').mockReturnValue(
        () => ({ plugins: ['lobe-topic-history'] }) as any,
      );
      const controller = new AbortController();
      const persist = vi.fn();
      useChatStore.setState({
        activeId: 'original',
        activeTopicId: 'current',
        internal_togglePluginApiCalling: vi.fn().mockReturnValue(controller),
        internal_updateMessageContent: persist,
        messagesMap: {
          [messageMapKey('original', 'current')]: [
            { id: 'call', role: 'tool', sessionId: 'original', topicId: 'current' } as UIChatMessage,
          ],
        },
      });
      const call = useChatStore.getState().invokeBuiltinTool('call', {
        apiName: 'readTopic',
        arguments: '{"topicId":"source"}',
        identifier: 'lobe-topic-history',
        type: 'builtin',
      } as ChatToolPayload);
      useChatStore.setState({ activeId: 'elsewhere', activeTopicId: 'other' });
      if (stop) controller.abort();
      const response = { messages: [{ content: 'prior answer' }] };
      read.resolve(response);
      await expect(call).resolves.toMatchObject({ shouldContinue: !stop });
      expect(select).toHaveBeenCalledWith('original');
      expect(invoke).toHaveBeenCalledWith(expect.objectContaining({
        args: { topicId: 'source' }, currentTopicId: 'current',
      }), controller.signal);
      if (stop) expect(persist).not.toHaveBeenCalled();
      else expect(persist).toHaveBeenCalledWith('call', JSON.stringify(response), {
        conversationContext: expect.objectContaining({ sessionId: 'original', topicId: 'current' }),
      });
    });

    it('should invoke a builtin tool and update message content ,then run text2image', async () => {
      const payload = {
        apiName: 'text2image',
        arguments: JSON.stringify({ key: 'value' }),
      } as ChatToolPayload;

      const messageId = 'message-id';
      const toolResponse = JSON.stringify({ abc: 'data' });

      useToolStore.setState({
        transformApiArgumentsToAiState: vi.fn().mockResolvedValue(toolResponse),
      });

      useChatStore.setState({
        internal_togglePluginApiCalling: vi.fn(),
        internal_updateMessageContent: vi.fn(),
        text2image: vi.fn(),
      });

      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.invokeBuiltinTool(messageId, payload);
      });

      // Verify that the builtin tool was invoked with the correct arguments
      expect(useToolStore.getState().transformApiArgumentsToAiState).toHaveBeenCalledWith(
        payload.apiName,
        JSON.parse(payload.arguments),
        expect.any(Function),
      );

      // Verify that the message content was updated with the tool response
      expect(result.current.internal_updateMessageContent).toHaveBeenCalledWith(
        messageId,
        toolResponse,
      );

      // Verify that loading was toggled correctly
      expect(result.current.internal_togglePluginApiCalling).toHaveBeenCalledTimes(2);

      expect(result.current.internal_togglePluginApiCalling).toHaveBeenNthCalledWith(
        1,
        true,
        messageId,
        expect.any(String),
      );
      expect(result.current.internal_togglePluginApiCalling).toHaveBeenNthCalledWith(
        2,
        false,
        messageId,
        expect.any(String),
      );
      expect(useChatStore.getState().text2image).toHaveBeenCalled();
    });

    it('returns a failed text2image invocation without rewriting it as completed', async () => {
      const payload = {
        apiName: 'text2image',
        arguments: JSON.stringify({ prompt: 'p' }),
        identifier: 'lobe-image-designer',
        type: 'builtin',
      } as ChatToolPayload;
      const toolResponse = JSON.stringify([{ prompt: 'p' }]);

      useToolStore.setState({
        transformApiArgumentsToAiState: vi.fn().mockResolvedValue(toolResponse),
      });
      const text2image = vi.fn().mockResolvedValue({
        data: [{ prompt: 'p' }],
        outcome: 'failed',
        shouldContinue: false,
      });
      useChatStore.setState({
        internal_togglePluginApiCalling: vi.fn(),
        internal_updateMessageContent: vi.fn(),
        text2image,
      });

      const result = await useChatStore.getState().invokeBuiltinTool('message-id', payload);

      expect(text2image).toHaveBeenCalled();
      expect(result).toMatchObject({
        outcome: 'failed',
        shouldContinue: false,
      });
    });

    it('should invoke a builtin tool and update message content', async () => {
      const payload = {
        apiName: 'text2image',
        arguments: JSON.stringify({ key: 'value' }),
      } as ChatToolPayload;

      const messageId = 'message-id';
      const toolResponse = 'Builtin tool response';

      act(() => {
        useToolStore.setState({
          transformApiArgumentsToAiState: vi.fn().mockResolvedValue(toolResponse),
          text2image: vi.fn(),
        });

        useChatStore.setState({
          internal_togglePluginApiCalling: vi.fn(),
          text2image: vi.fn(),
          internal_updateMessageContent: vi.fn(),
        });
      });
      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.invokeBuiltinTool(messageId, payload);
      });

      // Verify that the builtin tool was invoked with the correct arguments
      expect(useToolStore.getState().transformApiArgumentsToAiState).toHaveBeenCalledWith(
        payload.apiName,
        JSON.parse(payload.arguments),
        expect.any(Function),
      );

      // Verify that the message content was updated with the tool response
      expect(result.current.internal_togglePluginApiCalling).toHaveBeenCalledTimes(2);
      expect(result.current.internal_updateMessageContent).toHaveBeenCalledWith(
        messageId,
        toolResponse,
      );

      // Verify that loading was toggled correctly
      expect(result.current.internal_togglePluginApiCalling).toHaveBeenNthCalledWith(
        1,
        true,
        messageId,
        expect.any(String),
      );
      expect(result.current.internal_togglePluginApiCalling).toHaveBeenNthCalledWith(
        2,
        false,
        messageId,
        expect.any(String),
      );
      expect(useChatStore.getState().text2image).not.toHaveBeenCalled();
    });

    it('should handle errors when transformApiArgumentsToAiState throw error', async () => {
      const args = { key: 'value' };
      const payload = {
        apiName: 'builtinApi',
        arguments: JSON.stringify(args),
      } as ChatToolPayload;

      const messageId = 'message-id';

      useToolStore.setState({
        transformApiArgumentsToAiState: vi
          .fn()
          .mockRejectedValue({ error: 'transformApiArgumentsToAiState throw error' }),
      });

      useChatStore.setState({
        internal_togglePluginApiCalling: vi.fn(),
        internal_updateMessageContent: vi.fn(),
        internal_updatePluginError: vi.fn(),
        text2image: vi.fn(),
        refreshMessages: vi.fn(),
      });

      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.invokeBuiltinTool(messageId, payload);
      });

      expect(result.current.internal_updatePluginError).toHaveBeenCalledWith('message-id', {
        type: 'PluginFailToTransformArguments',
        body: {
          message: expect.any(String),
          stack: undefined,
          arguments: args,
          schema: undefined,
        },
        message: expect.any(String),
      });
      // Verify that loading was toggled correctly
      expect(result.current.internal_togglePluginApiCalling).toHaveBeenNthCalledWith(
        1,
        true,
        messageId,
        expect.any(String),
      );
      expect(result.current.internal_togglePluginApiCalling).toHaveBeenNthCalledWith(
        2,
        false,
        messageId,
        expect.any(String),
      );

      // Verify that the message content was not updated
      expect(result.current.internal_updateMessageContent).not.toHaveBeenCalled();

      // Verify that messages were not refreshed
      expect(useChatStore.getState().text2image).not.toHaveBeenCalled();
    });

    it('keeps a pending skill proposal on the original topic after navigation', async () => {
      const pending = {
        baseHash: 'v1',
        identifier: 'reviewer',
        proposalHash: 'a'.repeat(64),
        status: 'pending' as const,
      };
      const response = createDeferred<typeof pending>();
      const prepare = vi.spyOn(skillService, 'prepareSkillTool').mockReturnValue(response.promise);
      const persist = vi.fn();
      useChatStore.setState({
        activeId: 'session-id',
        activeTopicId: 'topic-id',
        internal_togglePluginApiCalling: vi.fn().mockReturnValue(new AbortController()),
        internal_updateMessageContent: persist,
        messagesMap: {
          [messageMapKey('session-id', 'topic-id')]: [
            {
              id: 'tool',
              role: 'tool',
              sessionId: 'session-id',
              topicId: 'topic-id',
            } as UIChatMessage,
          ],
        },
      });
      const call = useChatStore.getState().invokeBuiltinTool('tool', {
        apiName: 'update_skill',
        arguments: '{"name":"reviewer","description":"Review code."}',
        identifier: 'lobe-skill-loader',
        type: 'builtin',
      } as ChatToolPayload);
      useChatStore.setState({ activeTopicId: 'other-topic' });
      response.resolve(pending);
      await expect(call).resolves.toMatchObject({ shouldContinue: false });
      expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ topicId: 'topic-id' }));
      expect(persist).toHaveBeenCalledWith('tool', JSON.stringify(pending), {
        conversationContext: expect.objectContaining({ topicId: 'topic-id' }),
      });
    });

    it('keeps a builtin tool result when the user leaves the topic', async () => {
      const payload = {
        apiName: 'search',
        arguments: JSON.stringify({ query: 'weather' }),
        identifier: 'lobe-web-browsing',
      } as ChatToolPayload;
      const messageId = 'builtin-tool-message';
      const toolResponse = JSON.stringify({ abc: 'data' });
      const deferred = createDeferred<string>();
      const updateMessageContent = vi.fn();
      const search = vi.fn().mockResolvedValue(true);
      const logSpy = vi
        .spyOn(generationDebugClient, 'logDeferredGenerationLane')
        .mockResolvedValue();
      const laneKey = deferredBrowserGenerationLaneKey('session-id', 'topic-id', null);

      useToolStore.setState({
        transformApiArgumentsToAiState: vi.fn().mockReturnValue(deferred.promise),
      });
      useChatStore.setState({
        activeId: 'session-id',
        activeTopicId: 'topic-id',
        conversationClearGeneration: 0,
        deferredBrowserGenerationLanes: {
          [laneKey]: {
            assistantMessageId: 'assistant',
            reason: 'unsupported_tool',
            spanId: 'gd_builtin_span',
            toolName: 'lobe-image-designer',
          },
        },
        internal_togglePluginApiCalling: vi.fn().mockReturnValue(new AbortController()),
        internal_updateMessageContent: updateMessageContent,
        messagesMap: {
          [messageMapKey('session-id', 'topic-id')]: [
            { id: 'assistant', role: 'assistant', sessionId: 'session-id', topicId: 'topic-id' } as UIChatMessage,
            {
              id: messageId,
              parentId: 'assistant',
              role: 'tool',
              sessionId: 'session-id',
              topicId: 'topic-id',
            } as UIChatMessage,
          ],
        },
        search,
      });

      const invokePromise = useChatStore.getState().invokeBuiltinTool(messageId, payload);
      useChatStore.setState({ activeTopicId: 'other-topic' });
      deferred.resolve(toolResponse);

      await expect(invokePromise).resolves.toMatchObject({
        shouldContinue: true,
      });
      expect(updateMessageContent).toHaveBeenCalled();
      expect(search).toHaveBeenCalled();
      expect(logSpy).toHaveBeenCalledWith(
        'builtin_tool_settled',
        expect.objectContaining({
          assistantMessageId: 'assistant',
          operation: 'search',
          outcome: 'completed',
          sessionId: 'session-id',
          spanId: 'gd_builtin_span',
          toolName: 'lobe-web-browsing',
          topicId: 'topic-id',
          visible: false,
        }),
      );
    });
  });

  describe('invokeMarkdownTypePlugin', () => {
    it('should invoke a markdown type plugin', async () => {
      const payload = {
        apiName: 'markdownApi',
        identifier: 'abc',
        type: 'markdown',
        arguments: JSON.stringify({ key: 'value' }),
      } as ChatToolPayload;
      const messageId = 'message-id';

      const runPluginApiMock = vi.fn();

      act(() => {
        useChatStore.setState({ internal_callPluginApi: runPluginApiMock });
      });

      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.invokeMarkdownTypePlugin(messageId, payload);
      });

      // Verify that the markdown type plugin was invoked
      expect(runPluginApiMock).toHaveBeenCalledWith(messageId, payload);
    });
  });

  describe('invokeStandaloneTypePlugin', () => {
    it('should update message with error and refresh messages if plugin settings are invalid', async () => {
      const messageId = 'message-id';

      const payload = {
        identifier: 'pluginName',
      } as ChatToolPayload;

      act(() => {
        useToolStore.setState({
          validatePluginSettings: vi
            .fn()
            .mockResolvedValue({ valid: false, errors: ['Invalid setting'] }),
        });

        useChatStore.setState({ refreshMessages: vi.fn(), invokeStandaloneTypePlugin });
      });

      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.invokeStandaloneTypePlugin(messageId, payload);
      });

      const call = vi.mocked(messageService.updateMessageError).mock.calls[0];

      expect(call[1]).toEqual({
        body: {
          error: ['Invalid setting'],
          message: '[plugin] your settings is invalid with plugin manifest setting schema',
        },
        message: undefined,
        type: 'PluginSettingsInvalid',
      });

      expect(result.current.refreshMessages).toHaveBeenCalled();
    });
  });

  describe('reInvokeToolMessage', () => {
    it('should re-invoke a tool message', async () => {
      const messageId = 'message-id';
      const message = {
        id: messageId,
        role: 'tool',
        content: 'Original content',
        plugin: {
          type: 'default',
          identifier: 'plugin-id',
          apiName: 'api-name',
          arguments: '{}',
        },
        tool_call_id: 'tool-id',
      } as UIChatMessage;

      const internal_invokeDifferentTypePluginMock = vi.fn();
      act(() => {
        useChatStore.setState({
          activeId: 'session-id',
          messagesMap: { [messageMapKey('session-id')]: [message] },
          internal_invokeDifferentTypePlugin: internal_invokeDifferentTypePluginMock,
          internal_updateMessageError: vi.fn(),
        });
      });

      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.reInvokeToolMessage(messageId);
      });

      expect(internal_invokeDifferentTypePluginMock).toHaveBeenCalledWith(
        messageId,
        expect.objectContaining(message.plugin),
      );
    });

    it('should clear error content when re-invoking', async () => {
      const messageId = 'message-id';
      const message = {
        id: messageId,
        role: 'tool',
        content: 'Original content',
        plugin: {
          type: 'default',
          identifier: 'plugin-id',
          apiName: 'api-name',
          arguments: '{}',
        },
        tool_call_id: 'tool-id',
        pluginError: { message: 'Previous error', type: 'ProviderBizError' },
      } as UIChatMessage;

      const internal_updateMessageErrorMock = vi.fn();

      act(() => {
        useChatStore.setState({
          activeId: 'session-id',
          messagesMap: { [messageMapKey('session-id')]: [message] },
          internal_invokeDifferentTypePlugin: vi.fn(),
          internal_updateMessagePluginError: internal_updateMessageErrorMock,
        });
      });

      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.reInvokeToolMessage(messageId);
      });

      expect(internal_updateMessageErrorMock).toHaveBeenCalledWith(messageId, null);
    });
  });

  describe('updatePluginArguments', () => {
    it('should update plugin arguments and refresh messages', async () => {
      const messageId = 'message-id';
      const toolCallId = 'tool-call-id';
      const parentId = 'parent-id';
      const identifier = 'plugin';
      const newArguments = { newKey: 'newValue' };

      const toolMessage = {
        id: messageId,
        role: 'tool',
        content: 'Tool content',
        plugin: { identifier: identifier, arguments: '{"oldKey":"oldValue"}' },
        tool_call_id: toolCallId,
        parentId,
      } as UIChatMessage;

      const assistantMessage = {
        id: parentId,
        role: 'assistant',
        content: 'Assistant content',
        tools: [{ identifier: identifier, arguments: '{"oldKey":"oldValue"}', id: toolCallId }],
      } as UIChatMessage;

      act(() => {
        useChatStore.setState({
          activeId: 'anbccfdd',
          messagesMap: { [messageMapKey('anbccfdd')]: [assistantMessage, toolMessage] },
          refreshMessages: vi.fn(),
        });
      });

      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.updatePluginArguments(messageId, newArguments);
      });

      expect(messageService.updateMessagePluginArguments).toHaveBeenCalledWith(
        messageId,
        expect.objectContaining(newArguments),
      );
      // TODO: 需要验证 updateMessage 是否被调用
      // expect(messageService.updateMessage).toHaveBeenCalledWith(
      //   parentId,
      //   expect.objectContaining({ tools: expect.any(Array) }),
      // );
      expect(result.current.refreshMessages).toHaveBeenCalled();
    });
  });

  describe('internal_callPluginApi', () => {
    it('should call plugin API and update message content', async () => {
      const messageId = 'message-id';
      const payload: ChatToolPayload = {
        id: 'tool-id',
        type: 'default',
        identifier: 'plugin-id',
        apiName: 'api-name',
        arguments: '{}',
      };
      const apiResponse = 'API response';

      vi.spyOn(chatService, 'runPluginApi').mockResolvedValue({
        text: apiResponse,
        traceId: 'trace-id',
      });

      act(() => {
        useChatStore.setState({
          internal_togglePluginApiCalling: vi.fn(),
          internal_updateMessageContent: vi.fn(),
          refreshMessages: vi.fn(),
        });
      });

      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.internal_callPluginApi(messageId, payload);
      });

      expect(chatService.runPluginApi).toHaveBeenCalledWith(payload, expect.any(Object));
      expect(result.current.internal_updateMessageContent).toHaveBeenCalledWith(
        messageId,
        apiResponse,
      );
      expect(messageService.updateMessage).toHaveBeenCalledWith(messageId, { traceId: 'trace-id' });
    });

    it('should handle API call errors', async () => {
      const messageId = 'message-id';
      const payload: ChatToolPayload = {
        id: 'tool-id',
        type: 'default',
        identifier: 'plugin-id',
        apiName: 'api-name',
        arguments: '{}',
      };
      const error = new Error('API call failed');

      vi.spyOn(chatService, 'runPluginApi').mockRejectedValue(error);

      act(() => {
        useChatStore.setState({
          internal_togglePluginApiCalling: vi.fn(),
          refreshMessages: vi.fn(),
        });
      });

      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.internal_callPluginApi(messageId, payload);
      });

      expect(messageService.updateMessageError).toHaveBeenCalledWith(messageId, error);
      expect(result.current.refreshMessages).toHaveBeenCalled();
    });
  });

  describe('internal_transformToolCalls', () => {
    it('should transform tool calls correctly', () => {
      const toolCalls: MessageToolCall[] = [
        {
          id: 'tool1',
          function: {
            name: ['plugin1', 'api1', 'default'].join(PLUGIN_SCHEMA_SEPARATOR),
            arguments: '{}',
          },
          type: 'function',
        },
        {
          id: 'tool2',
          function: {
            name: ['plugin2', 'api2', 'markdown'].join(PLUGIN_SCHEMA_SEPARATOR),
            arguments: '{}',
          },
          type: 'function',
        },
      ];

      const { result } = renderHook(() => useChatStore());

      const transformed = result.current.internal_transformToolCalls(toolCalls);

      expect(transformed).toEqual([
        {
          id: 'tool1',
          identifier: 'plugin1',
          apiName: 'api1',
          type: 'default',
          arguments: '{}',
        },
        {
          id: 'tool2',
          identifier: 'plugin2',
          apiName: 'api2',
          type: 'markdown',
          arguments: '{}',
        },
      ]);
    });

    it('should handle MD5 hashed API names', () => {
      const apiName = 'testApi';
      const resolver = new ToolNameResolver();
      // Generate a very long name to force MD5 hashing
      const longApiName =
        'very-long-action-name-that-will-cause-the-total-length-to-exceed-64-characters';
      const toolName = resolver.generate('plugin1', longApiName, 'default');

      // Extract the MD5 part from the generated name
      const parts = toolName.split(PLUGIN_SCHEMA_SEPARATOR);
      const md5Hash = parts[1].replace(PLUGIN_SCHEMA_API_MD5_PREFIX, '');

      const toolCalls: MessageToolCall[] = [
        {
          id: 'tool1',
          function: {
            name: ['plugin1', PLUGIN_SCHEMA_API_MD5_PREFIX + md5Hash, 'default'].join(
              PLUGIN_SCHEMA_SEPARATOR,
            ),
            arguments: '{}',
          },
          type: 'function',
        },
      ];

      act(() => {
        useToolStore.setState({
          installedPlugins: [
            {
              type: 'plugin',
              identifier: 'plugin1',
              manifest: {
                identifier: 'plugin1',
                api: [
                  {
                    name: longApiName,
                    parameters: { type: 'object', properties: {} },
                    description: 'abc',
                  },
                ],
                type: 'default',
              } as any,
            },
          ],
        });
      });

      const { result } = renderHook(() => useChatStore());

      const transformed = result.current.internal_transformToolCalls(toolCalls);

      expect(transformed[0].apiName).toBe(longApiName);
    });
  });

  describe('internal_updatePluginError', () => {
    it('should update plugin error and refresh messages', async () => {
      const messageId = 'message-id';
      const error = { message: 'Plugin error' } as any;

      act(() => {
        useChatStore.setState({
          refreshMessages: vi.fn(),
        });
      });

      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.internal_updatePluginError(messageId, error);
      });

      expect(messageService.updateMessage).toHaveBeenCalledWith(messageId, { error });
      expect(result.current.refreshMessages).toHaveBeenCalled();
    });
  });

  describe('internal_addToolToAssistantMessage', () => {
    it('should add too to assistant messages', async () => {
      const { result } = renderHook(() => useChatStore());

      const messageId = 'message-id';
      const toolCallId = 'tool-call-id';
      const identifier = 'plugin';

      const refreshToUpdateMessageToolsSpy = vi.spyOn(
        result.current,
        'internal_refreshToUpdateMessageTools',
      );

      const assistantMessage = {
        id: messageId,
        role: 'assistant',
        content: 'Assistant content',
        tools: [{ identifier: identifier, arguments: '{"oldKey":"oldValue"}', id: toolCallId }],
      } as UIChatMessage;

      act(() => {
        useChatStore.setState({
          activeId: 'anbccfdd',
          messagesMap: { [messageMapKey('anbccfdd')]: [assistantMessage] },
          refreshMessages: vi.fn(),
        });
      });

      await act(async () => {
        await result.current.internal_addToolToAssistantMessage(messageId, {
          identifier,
          arguments: '{"oldKey":"oldValue"}',
          id: 'newId',
          apiName: 'test',
          type: 'default',
        });
      });

      expect(refreshToUpdateMessageToolsSpy).toHaveBeenCalledWith(messageId);
    });
  });
});
