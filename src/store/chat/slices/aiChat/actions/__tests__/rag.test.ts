import { UIChatMessage } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { Mock, beforeEach, describe, expect, it, vi } from 'vitest';

import * as generationDebugClient from '@/libs/logger/generationDebugClient';
import { chatService } from '@/services/chat';
import { ragService } from '@/services/rag';
import { ragProviderService } from '@/services/ragProvider';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { chatSelectors } from '@/store/chat/selectors';
import { deferredBrowserGenerationLaneKey } from '@/store/chat/utils/deferredBrowserGeneration';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import {
  selectionKey,
  useNotebookSelections,
  draftNotebookScope,
} from '@/store/knowledgeBase/selection';
import { authSelectors, systemAgentSelectors } from '@/store/user/selectors';
import { QueryRewriteSystemAgent } from '@/types/user/settings';

import { useChatStore } from '../../../../store';

// Mock services
vi.mock('@/services/chat', () => ({
  chatService: {
    fetchPresetTaskResult: vi.fn(),
  },
}));

vi.mock('@/services/rag', () => ({
  ragService: {
    deleteMessageRagQuery: vi.fn(),
    semanticSearchForChat: vi.fn(),
  },
}));

vi.mock('@/services/ragProvider', () => ({
  ragProviderService: {
    getStatus: vi.fn(),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(ragProviderService.getStatus).mockResolvedValue({ configured: true } as any);
});

describe('chatRAG actions', () => {
  describe('deleteUserMessageRagQuery', () => {
    it('should not delete if message not found', async () => {
      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.deleteUserMessageRagQuery('non-existent-id');
      });

      expect(ragService.deleteMessageRagQuery).not.toHaveBeenCalled();
    });

    it('should not delete if message has no ragQueryId', async () => {
      const { result } = renderHook(() => useChatStore());
      const messageId = 'message-id';

      act(() => {
        useChatStore.setState({
          messagesMap: {
            default: [{ id: messageId }] as UIChatMessage[],
          },
        });
      });

      await act(async () => {
        await result.current.deleteUserMessageRagQuery(messageId);
      });

      expect(ragService.deleteMessageRagQuery).not.toHaveBeenCalled();
    });
  });

  describe('internal_retrieveChunks', () => {
    it('should retrieve chunks with existing ragQuery', async () => {
      const { result } = renderHook(() => useChatStore());
      const messageId = 'message-id';
      const existingRagQuery = 'existing-query';
      const userQuery = 'user-query';

      // Mock the message with existing ragQuery
      vi.spyOn(chatSelectors, 'getMessageById').mockReturnValue(
        () =>
          ({
            id: messageId,
            ragQuery: existingRagQuery,
          }) as UIChatMessage,
      );

      // Mock the semantic search response
      (ragService.semanticSearchForChat as Mock).mockResolvedValue({
        chunks: [{ id: 'chunk-1' }],
        diagnosticId: 'kb_1234567890abcdef',
        queryId: 'query-id',
        retrieval: {
          candidateCount: 3,
          candidateLimit: 24,
          eligibleCount: 2,
          minimumSimilarity: 0.2,
          resultLimit: 8,
          selectedCount: 1,
          selectedScores: [0.91],
          strategy: 'cosine',
        },
        scope: { directFileCount: 0, expandedFileCount: 2, knowledgeBaseCount: 1 },
      });

      vi.spyOn(agentSelectors, 'currentKnowledgeIds').mockReturnValue({
        fileIds: [],
        knowledgeBaseIds: [],
      });

      const result1 = await act(async () => {
        return await result.current.internal_retrieveChunks(messageId, userQuery, []);
      });

      expect(result1).toEqual({
        chunks: [{ id: 'chunk-1' }],
        diagnosticId: 'kb_1234567890abcdef',
        queryId: 'query-id',
        retrieval: {
          candidateCount: 3,
          candidateLimit: 24,
          eligibleCount: 2,
          minimumSimilarity: 0.2,
          resultLimit: 8,
          selectedCount: 1,
          selectedScores: [0.91],
          strategy: 'cosine',
        },
        rewriteQuery: existingRagQuery,
        scope: { directFileCount: 0, expandedFileCount: 2, knowledgeBaseCount: 1 },
      });
      expect(ragService.semanticSearchForChat).toHaveBeenCalledWith(
        expect.objectContaining({
          rewriteQuery: existingRagQuery,
          userQuery,
        }),
      );
    });

    it('should rewrite query if no existing ragQuery', async () => {
      const { result } = renderHook(() => useChatStore());
      const messageId = 'message-id';
      const userQuery = 'user-query';
      const rewrittenQuery = 'rewritten-query';

      // Mock the message without ragQuery
      vi.spyOn(chatSelectors, 'getMessageById').mockReturnValue(
        () =>
          ({
            id: messageId,
          }) as UIChatMessage,
      );

      // Mock the rewrite query function
      vi.spyOn(result.current, 'internal_rewriteQuery').mockResolvedValueOnce(rewrittenQuery);

      // Mock the semantic search response
      (ragService.semanticSearchForChat as Mock).mockResolvedValue({
        chunks: [{ id: 'chunk-1' }],
        queryId: 'query-id',
        retrieval: {
          candidateCount: 1,
          candidateLimit: 24,
          eligibleCount: 1,
          minimumSimilarity: 0.2,
          resultLimit: 8,
          selectedCount: 1,
          selectedScores: [0.8],
          strategy: 'cosine',
        },
        scope: { directFileCount: 0, expandedFileCount: 1, knowledgeBaseCount: 1 },
      });

      vi.spyOn(agentSelectors, 'currentKnowledgeIds').mockReturnValue({
        fileIds: [],
        knowledgeBaseIds: [],
      });

      const result2 = await act(async () => {
        return await result.current.internal_retrieveChunks(messageId, userQuery, ['message']);
      });

      expect(result2).toEqual({
        chunks: [{ id: 'chunk-1' }],
        diagnosticId: undefined,
        queryId: 'query-id',
        retrieval: {
          candidateCount: 1,
          candidateLimit: 24,
          eligibleCount: 1,
          minimumSimilarity: 0.2,
          resultLimit: 8,
          selectedCount: 1,
          selectedScores: [0.8],
          strategy: 'cosine',
        },
        rewriteQuery: rewrittenQuery,
        scope: { directFileCount: 0, expandedFileCount: 1, knowledgeBaseCount: 1 },
      });
      expect(result.current.internal_rewriteQuery).toHaveBeenCalledWith(messageId, userQuery, [
        'message',
      ]);
    });

    it('a stale request does not clear a newer request that reused the id after invalidation', async () => {
      const { result } = renderHook(() => useChatStore());
      const messageId = 'rag-msg';

      vi.spyOn(chatSelectors, 'getMessageById').mockReturnValue(
        () => ({ id: messageId, ragQuery: 'q' }) as UIChatMessage,
      );
      vi.spyOn(agentSelectors, 'currentKnowledgeIds').mockReturnValue({
        fileIds: [],
        knowledgeBaseIds: [],
      });
      vi.spyOn(chatSelectors, 'currentUserFiles').mockReturnValue([]);

      const searchResult = {
        chunks: [],
        queryId: 'q',
        retrieval: {
          candidateCount: 0,
          candidateLimit: 24,
          eligibleCount: 0,
          minimumSimilarity: 0.2,
          resultLimit: 8,
          selectedCount: 0,
          selectedScores: [],
          strategy: 'cosine',
        },
        scope: { directFileCount: 0, expandedFileCount: 0, knowledgeBaseCount: 0 },
      };
      let resolveA!: (v: unknown) => void;
      let resolveB!: (v: unknown) => void;
      (ragService.semanticSearchForChat as Mock)
        .mockImplementationOnce(() => new Promise((r) => (resolveA = r)))
        .mockImplementationOnce(() => new Promise((r) => (resolveB = r)));

      const flush = () => act(async () => await new Promise((r) => setTimeout(r, 0)));

      // A starts and parks at the (deferred) semantic search
      let aDone!: Promise<unknown>;
      act(() => {
        aDone = result.current.internal_retrieveChunks(messageId, 'query', []);
      });
      await flush();
      expect(useChatStore.getState().messageRAGLoadingIds).toContain(messageId);

      // invalidation clears the flag and bumps the generation
      act(() => result.current.internal_invalidateConversation());
      expect(useChatStore.getState().messageRAGLoadingIds).toEqual([]);

      // B reuses the same id under the new generation and parks
      let bDone!: Promise<unknown>;
      act(() => {
        bDone = result.current.internal_retrieveChunks(messageId, 'query', []);
      });
      await flush();
      expect(useChatStore.getState().messageRAGLoadingIds).toContain(messageId);

      // resolving the stale A must NOT clear B's live flag
      await act(async () => {
        resolveA(searchResult);
        await aDone;
      });
      expect(useChatStore.getState().messageRAGLoadingIds).toContain(messageId);

      // resolving B clears its own flag
      await act(async () => {
        resolveB(searchResult);
        await bDone;
      });
      expect(useChatStore.getState().messageRAGLoadingIds).toEqual([]);
    });

    it('returns retrieved chunks after the user leaves the topic', async () => {
      const { result } = renderHook(() => useChatStore());
      const messageId = 'rag-user';
      const mapKey = messageMapKey('session-id', 'topic-id');

      useChatStore.setState({
        activeId: 'session-id',
        activeTopicId: 'topic-id',
        conversationClearGeneration: 0,
        messagesMap: {
          [mapKey]: [{ id: messageId, ragQuery: 'q', role: 'user' } as UIChatMessage],
        },
      });
      vi.spyOn(chatSelectors, 'getMessageById').mockReturnValue(() => undefined);
      vi.spyOn(agentSelectors, 'currentKnowledgeIds').mockReturnValue({
        fileIds: [],
        knowledgeBaseIds: ['kb-1'],
      });
      (ragService.semanticSearchForChat as Mock).mockImplementation(async () => {
        useChatStore.setState({ activeTopicId: 'other-topic' });
        return {
          chunks: [{ id: 'chunk-1' }],
          queryId: 'query-id',
          retrieval: {
            candidateCount: 1,
            candidateLimit: 24,
            eligibleCount: 1,
            minimumSimilarity: 0.2,
            resultLimit: 8,
            selectedCount: 1,
            selectedScores: [0.9],
            strategy: 'cosine',
          },
          scope: { directFileCount: 0, expandedFileCount: 1, knowledgeBaseCount: 1 },
        };
      });

      const retrieved = await act(async () => {
        return await result.current.internal_retrieveChunks(messageId, 'user-query', []);
      });

      expect(retrieved.chunks).toEqual([{ id: 'chunk-1' }]);
      expect(retrieved.queryId).toBe('query-id');
      expect(useChatStore.getState().messageRAGLoadingIds).toEqual([]);
    });

    it('logs rag_retrieve_settled with chunk count after an off-screen retrieve', async () => {
      const logSpy = vi
        .spyOn(generationDebugClient, 'logDeferredGenerationLane')
        .mockResolvedValue();
      const { result } = renderHook(() => useChatStore());
      const messageId = 'rag-user';
      const mapKey = messageMapKey('session-id', 'topic-id');
      const laneKey = deferredBrowserGenerationLaneKey('session-id', 'topic-id', null);

      useChatStore.setState({
        activeId: 'session-id',
        activeTopicId: 'other-topic',
        conversationClearGeneration: 0,
        deferredBrowserGenerationLanes: {
          [laneKey]: {
            assistantMessageId: 'deferred-assistant',
            reason: 'unsupported_tool',
            spanId: 'gd_rag_span',
            toolName: 'lobe-image-designer',
          },
        },
        messagesMap: {
          [mapKey]: [{ id: messageId, ragQuery: 'q', role: 'user' } as UIChatMessage],
        },
      });
      vi.spyOn(chatSelectors, 'getMessageById').mockReturnValue(() => undefined);
      vi.spyOn(agentSelectors, 'currentKnowledgeIds').mockReturnValue({
        fileIds: [],
        knowledgeBaseIds: ['kb-1'],
      });
      (ragService.semanticSearchForChat as Mock).mockResolvedValue({
        chunks: [{ id: 'chunk-1' }, { id: 'chunk-2' }],
        queryId: 'query-id',
        retrieval: {
          candidateCount: 2,
          candidateLimit: 24,
          eligibleCount: 2,
          minimumSimilarity: 0.2,
          resultLimit: 8,
          selectedCount: 2,
          selectedScores: [0.9, 0.8],
          strategy: 'cosine',
        },
        scope: { directFileCount: 0, expandedFileCount: 1, knowledgeBaseCount: 1 },
      });

      await act(async () => {
        await result.current.internal_retrieveChunks(messageId, 'user-query', []);
      });

      expect(logSpy).toHaveBeenCalledWith(
        'rag_retrieve_settled',
        expect.objectContaining({
          chunkCount: 2,
          hasRewriteQuery: true,
          outcome: 'ok',
          sessionId: 'session-id',
          spanId: 'gd_rag_span',
          topicId: 'topic-id',
          visible: false,
        }),
      );
    });

    it('logs rag_retrieve_settled as hard_cancelled after Stop', async () => {
      const logSpy = vi
        .spyOn(generationDebugClient, 'logDeferredGenerationLane')
        .mockResolvedValue();
      const { result } = renderHook(() => useChatStore());
      const messageId = 'rag-user';
      const mapKey = messageMapKey('session-id', 'topic-id');

      useChatStore.setState({
        activeId: 'session-id',
        activeTopicId: 'topic-id',
        conversationClearGeneration: 0,
        messagesMap: {
          [mapKey]: [{ id: messageId, ragQuery: 'q', role: 'user' } as UIChatMessage],
        },
      });
      vi.spyOn(chatSelectors, 'getMessageById').mockReturnValue(
        () => ({ id: messageId, ragQuery: 'q' }) as UIChatMessage,
      );
      vi.spyOn(agentSelectors, 'currentKnowledgeIds').mockReturnValue({
        fileIds: [],
        knowledgeBaseIds: [],
      });
      (ragService.semanticSearchForChat as Mock).mockImplementation(async () => {
        useChatStore.setState({ conversationClearGeneration: 1 });
        return { chunks: [{ id: 'chunk-1' }] };
      });

      await act(async () => {
        await result.current.internal_retrieveChunks(messageId, 'user-query', []);
      });

      expect(logSpy).toHaveBeenCalledWith(
        'rag_retrieve_settled',
        expect.objectContaining({
          chunkCount: 0,
          outcome: 'hard_cancelled',
        }),
      );
    });

    it('stops before query rewriting when the RAG provider is unavailable', async () => {
      const { result } = renderHook(() => useChatStore());
      vi.spyOn(chatSelectors, 'getMessageById').mockReturnValue(
        () => ({ id: 'message-id' }) as UIChatMessage,
      );
      const rewrite = vi.spyOn(result.current, 'internal_rewriteQuery');
      vi.mocked(ragProviderService.getStatus).mockResolvedValue({ configured: false } as any);

      await expect(
        result.current.internal_retrieveChunks('message-id', 'question', ['history']),
      ).rejects.toThrow('Configure a RAG Provider');

      expect(rewrite).not.toHaveBeenCalled();
      expect(ragService.semanticSearchForChat).not.toHaveBeenCalled();
    });
  });

  describe('internal_rewriteQuery', () => {
    it('should return original content if query rewrite is disabled', async () => {
      const { result } = renderHook(() => useChatStore());
      const content = 'original content';

      vi.spyOn(systemAgentSelectors, 'queryRewrite').mockReturnValueOnce({
        enabled: false,
      } as QueryRewriteSystemAgent);

      const rewrittenQuery = await result.current.internal_rewriteQuery('id', content, []);

      expect(rewrittenQuery).toBe(content);
      expect(chatService.fetchPresetTaskResult).not.toHaveBeenCalled();
    });

    it('should rewrite query if enabled', async () => {
      const { result } = renderHook(() => useChatStore());
      const messageId = 'message-id';
      const content = 'original content';
      const rewrittenContent = 'rewritten content';

      vi.spyOn(systemAgentSelectors, 'queryRewrite').mockReturnValueOnce({
        enabled: true,
        model: 'gpt-3.5',
        provider: 'openai',
      });

      (chatService.fetchPresetTaskResult as Mock).mockImplementation(({ onFinish }) => {
        onFinish(rewrittenContent);
      });

      const rewrittenQuery = await result.current.internal_rewriteQuery(messageId, content, []);

      expect(rewrittenQuery).toBe(rewrittenContent);
      expect(chatService.fetchPresetTaskResult).toHaveBeenCalled();
    });
  });

  describe('internal_shouldUseRAG', () => {
    it('uses the notebook selection for the next send even if a late response has older settings', () => {
      const owner = vi.spyOn(authSelectors, 'currentUserScope').mockReturnValue('local');
      const previous = useChatStore.getState();
      const selections = useNotebookSelections.getState();
      try {
        const key = selectionKey('local', 'session', 'topic');
        const scope = { automatic: false, notebooks: ['one'] };
        useChatStore.setState({ activeId: 'session', activeTopicId: 'topic' });
        useNotebookSelections.setState({ [key]: { hasPages: true, names: [], scope } });
        const chat = useChatStore.getState();
        chat.internal_refreshAiChat({
          messages: [],
          sessionId: 'session',
          topicId: 'topic',
          topics: [
            {
              createdAt: 1,
              id: 'topic',
              metadata: { knowledge: { ...scope, automatic: true } },
              title: 'Saved',
              updatedAt: 1,
            },
          ],
        });
        expect(chat.internal_shouldUseRAG()).toBe(false);
        useNotebookSelections.setState(selections, true);
        expect(chat.internal_shouldUseRAG()).toBe(true);
      } finally {
        owner.mockRestore();
        useNotebookSelections.setState(selections, true);
        useChatStore.setState(previous, true);
      }
    });

    it('uses the speaking member by default without saving a group-wide selection', () => {
      const owner = vi.spyOn(authSelectors, 'currentUserScope').mockReturnValue('local');
      const previous = useChatStore.getState();
      const selections = useNotebookSelections.getState();
      try {
        const key = selectionKey('local', 'group');
        const scope = { automatic: true, notebooks: [] };
        useChatStore.setState({ activeId: 'group', activeTopicId: undefined });
        useNotebookSelections.setState({
          [key]: { hasPages: false, names: [], scope, speakerNotebooks: ['alpha'] },
        });
        const gate = useChatStore.getState().internal_shouldUseRAG;
        expect(gate(['alpha'])).toBe(true);
        expect(gate(['beta'])).toBe(false);
        expect(gate(['alpha', 'beta'])).toBe(true);
        expect(draftNotebookScope('local', 'group')).toBeUndefined();
        useNotebookSelections.setState({ [key]: { hasPages: false, names: [], scope } });
        expect(draftNotebookScope('local', 'group')).toEqual(scope);
        expect(gate(['alpha'])).toBe(false);
      } finally {
        owner.mockRestore();
        useNotebookSelections.setState(selections, true);
        useChatStore.setState(previous, true);
      }
    });

    it('ignores legacy agent assignments when no notebook is selected', () => {
      const { result } = renderHook(() => useChatStore());

      vi.spyOn(agentSelectors, 'hasEnabledKnowledge').mockReturnValue(true);
      vi.spyOn(chatSelectors, 'currentUserFiles').mockReturnValue([]);

      expect(result.current.internal_shouldUseRAG()).toBe(false);
    });

    it('should return false if has user files', () => {
      const { result } = renderHook(() => useChatStore());

      vi.spyOn(agentSelectors, 'hasEnabledKnowledge').mockReturnValue(false);
      vi.spyOn(chatSelectors, 'currentUserFiles').mockReturnValue([{ id: 'file-1' }] as any);

      expect(result.current.internal_shouldUseRAG()).toBeFalsy();
    });

    it('should return false if no knowledge or files', () => {
      const { result } = renderHook(() => useChatStore());

      vi.spyOn(agentSelectors, 'hasEnabledKnowledge').mockReturnValue(false);
      vi.spyOn(chatSelectors, 'currentUserFiles').mockReturnValue([]);

      expect(result.current.internal_shouldUseRAG()).toBe(false);
    });
  });

  describe('rewriteQuery', () => {
    it('should not rewrite if message not found', async () => {
      const { result } = renderHook(() => useChatStore());

      vi.spyOn(chatSelectors, 'getMessageById').mockReturnValue(() => undefined);
      const rewriteSpy = vi.spyOn(result.current, 'internal_rewriteQuery');

      await act(async () => {
        await result.current.rewriteQuery('non-existent-id');
      });

      expect(rewriteSpy).not.toHaveBeenCalled();
    });

    it('should rewrite query for existing message', async () => {
      const { result } = renderHook(() => useChatStore());
      const messageId = 'message-id';
      const content = 'message content';

      vi.spyOn(chatSelectors, 'getMessageById').mockReturnValue(
        () =>
          ({
            id: messageId,
            content,
          }) as UIChatMessage,
      );

      vi.spyOn(chatSelectors, 'mainAIChatsWithHistoryConfig').mockReturnValue([
        { content: 'history' },
      ] as UIChatMessage[]);

      const rewriteSpy = vi.spyOn(result.current, 'internal_rewriteQuery');
      const deleteSpy = vi.spyOn(result.current, 'deleteUserMessageRagQuery');

      await act(async () => {
        await result.current.rewriteQuery(messageId);
      });

      expect(deleteSpy).toHaveBeenCalledWith(messageId);
      expect(rewriteSpy).toHaveBeenCalledWith(messageId, content, ['history']);
    });
  });
});
