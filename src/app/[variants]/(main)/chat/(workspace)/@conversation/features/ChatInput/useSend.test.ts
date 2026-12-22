import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MAIN_PASTED_TEXT_SCOPE } from '@/features/ChatInput/pastedText/scope';
import { selectPastedTextItems, usePastedTextStore } from '@/features/ChatInput/pastedText/store';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { useSend, useSendGroupMessage } from './useSend';

const mocks = vi.hoisted(() => {
  const editor = {
    clearContent: vi.fn(),
    focus: vi.fn(),
    setExpand: vi.fn(),
  };
  const chatState = {
    activeId: 'session-1',
    activeThreadId: undefined as string | undefined,
    activeTopicId: undefined as string | undefined,
    addAIMessage: vi.fn(),
    cancelSendMessageInServer: vi.fn(),
    inputMessage: '/reviewer',
    mainInputEditor: editor,
    mainSendMessageOperations: {} as Record<
      string,
      { isLoading?: boolean; threadId?: string | null }
    >,
    portalThreadId: undefined as string | undefined,
    preSendCompactionOperations: {} as Record<string, unknown>,
    queueMessage: vi.fn(),
    sendGroupMessage: vi.fn(),
    sendMessage: vi.fn(),
    serverGenerationOperations: {} as Record<string, unknown>,
    stopGenerateMessage: vi.fn(),
    updateInputMessage: vi.fn(),
  };
  const fileState = {
    clearChatUploadFileList: vi.fn(),
    files: [] as any[],
  };
  const skillState = {
    installedSkills: [{ identifier: 'reviewer' }],
    selectedSkillIds: ['reviewer'],
  };

  return {
    chatState,
    checkGeminiChineseWarning: vi.fn().mockResolvedValue(true),
    editor,
    fileState,
    replyBusy: false,
    skillState,
  };
});

vi.mock('@lobehub/analytics/react', () => ({
  useAnalytics: () => ({ analytics: { track: vi.fn() } }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/hooks/useGeminiChineseWarning', () => ({
  useGeminiChineseWarning: () => mocks.checkGeminiChineseWarning,
}));

vi.mock('@/store/agent', () => ({
  getAgentStoreState: () => ({}),
}));

vi.mock('@/store/agent/selectors', () => ({
  agentSelectors: {
    currentAgentModel: () => 'gpt-4',
  },
}));

vi.mock('@/store/chat', () => ({
  getChatStoreState: () => mocks.chatState,
  useChatStore: Object.assign(
    (selector: (state: typeof mocks.chatState) => unknown) => selector(mocks.chatState),
    { getState: () => mocks.chatState },
  ),
}));

vi.mock('@/store/chat/selectors', async () => {
  const { messageMapKey } = await import('@/store/chat/utils/messageMapKey');

  return {
    aiChatSelectors: {
      isCurrentPreSendCompacting: () => false,
      isCurrentSendMessageLoading: (state: typeof mocks.chatState) => {
        const key = messageMapKey(state.activeId, state.activeTopicId);
        return Boolean(state.mainSendMessageOperations?.[key]?.isLoading);
      },
    },
    chatSelectors: {
      activeBaseChats: () => [],
      isAIGenerating: () => false,
      isCreatingMessage: () => false,
      isCurrentChatTurnBusy: (state: typeof mocks.chatState) => {
        const key = messageMapKey(state.activeId, state.activeTopicId);
        const workspaceThreadId = state.activeThreadId ?? null;
        const sending = state.mainSendMessageOperations?.[key];
        const sendBusy =
          Boolean(sending?.isLoading) && (sending?.threadId ?? null) === workspaceThreadId;
        const preSend = state.preSendCompactionOperations?.[key] as
          { threadId?: string | null } | undefined;
        const preSendBusy = Boolean(preSend) && (preSend?.threadId ?? null) === workspaceThreadId;
        return mocks.replyBusy || sendBusy || preSendBusy;
      },
      isSendButtonDisabledByMessage: () => false,
      isSupervisorLoading: () => () => false,
    },
    topicSelectors: {
      currentActiveTopic: () => undefined,
    },
  };
});

vi.mock('@/store/file', () => ({
  fileChatSelectors: {
    chatUploadFileList: (state: typeof mocks.fileState) => state.files,
    isUploadingFiles: () => false,
  },
  useFileStore: Object.assign(
    (selector: (state: typeof mocks.fileState) => unknown) => selector(mocks.fileState),
    { getState: () => mocks.fileState },
  ),
}));

vi.mock('@/store/mention', () => ({
  mentionSelectors: { mentionedUsers: () => [] },
  useMentionStore: { getState: () => ({ clearMentionedUsers: vi.fn() }) },
}));

vi.mock('@/store/session', () => ({
  useSessionStore: Object.assign((selector: (state: object) => unknown) => selector({}), {
    getState: () => ({}),
  }),
}));

vi.mock('@/store/session/selectors', () => ({
  sessionMetaSelectors: { getAgentMetaByAgentId: () => () => ({}) },
}));

vi.mock('@/store/skill', () => ({
  getSkillSelectionKey: () => 'session-1:main',
  getSkillStoreState: () => mocks.skillState,
  skillSelectors: { selectedSkillIds: () => () => mocks.skillState.selectedSkillIds },
}));

vi.mock('@/store/user', () => ({
  getUserStoreState: () => ({ user: { id: 'user-1' } }),
}));

describe('workspace skill-aware send hooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.chatState.inputMessage = '/reviewer';
    mocks.chatState.activeThreadId = undefined;
    mocks.chatState.portalThreadId = undefined;
    mocks.chatState.mainSendMessageOperations = {};
    mocks.chatState.preSendCompactionOperations = {};
    mocks.chatState.serverGenerationOperations = {};
    mocks.replyBusy = false;
    mocks.fileState.files = [];
    mocks.skillState.installedSkills = [{ identifier: 'reviewer' }];
    mocks.skillState.selectedSkillIds = ['reviewer'];
    usePastedTextStore.getState().clearAllPastedTexts();
  });

  it('sends slash-like text literally and retains the composer selection', async () => {
    const { result } = renderHook(() => useSend());

    await act(() => result.current.send());

    expect(mocks.chatState.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ activatedSkillIds: ['reviewer'], message: '/reviewer' }),
    );
    expect(mocks.fileState.clearChatUploadFileList).toHaveBeenCalled();
    expect(mocks.editor.clearContent).toHaveBeenCalled();
  });

  it('filters a stale selection that is no longer installed', async () => {
    mocks.chatState.inputMessage = 'Review this';
    mocks.skillState.selectedSkillIds = ['missing'];
    const { result } = renderHook(() => useSend());

    await act(() => result.current.send());

    expect(mocks.chatState.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ activatedSkillIds: [], message: 'Review this' }),
    );
  });

  it('sends persistent global selections as group metadata', async () => {
    const { result } = renderHook(() => useSendGroupMessage());

    await act(() => result.current.send());

    expect(mocks.chatState.sendGroupMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        message: '/reviewer',
        metadata: { skills: { activated: ['reviewer'] } },
      }),
    );
    expect(mocks.fileState.clearChatUploadFileList).toHaveBeenCalled();
    expect(mocks.editor.clearContent).toHaveBeenCalled();
    expect(mocks.chatState.updateInputMessage).toHaveBeenCalledWith('');
  });

  it('sends chips only and clears them after send', async () => {
    mocks.chatState.inputMessage = '';
    usePastedTextStore.getState().addPastedText(MAIN_PASTED_TEXT_SCOPE, 'pasted dump');
    const { result } = renderHook(() => useSend());

    expect(result.current.disabled).toBe(false);

    await act(() => result.current.send());

    expect(mocks.chatState.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'pasted dump' }),
    );
    expect(selectPastedTextItems(MAIN_PASTED_TEXT_SCOPE)(usePastedTextStore.getState())).toEqual(
      [],
    );
  });

  it('joins the typed prompt before pasted dumps', async () => {
    mocks.chatState.inputMessage = 'explain this';
    usePastedTextStore.getState().addPastedText(MAIN_PASTED_TEXT_SCOPE, 'LOG DUMP');
    const { result } = renderHook(() => useSend());

    await act(() => result.current.send());

    expect(mocks.chatState.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'explain this\n\nLOG DUMP' }),
    );
  });

  it('keeps the stop control while the reply is still in flight', () => {
    mocks.replyBusy = true;
    const { result } = renderHook(() => useSend());

    expect(result.current.generating).toBe(true);

    act(() => result.current.stop());

    expect(mocks.chatState.stopGenerateMessage).toHaveBeenCalledTimes(1);
    expect(mocks.chatState.cancelSendMessageInServer).not.toHaveBeenCalled();
  });

  it('keeps the draft when a busy producer has no server job to queue behind', async () => {
    mocks.replyBusy = true;
    mocks.chatState.inputMessage = 'follow up';
    const { result } = renderHook(() => useSend());

    await act(() => result.current.send());

    expect(mocks.chatState.sendMessage).not.toHaveBeenCalled();
    expect(mocks.chatState.queueMessage).not.toHaveBeenCalled();
    expect(mocks.editor.clearContent).not.toHaveBeenCalled();
  });

  it('queues a follow-up with its files, pasted text and skills while preserving Stop', async () => {
    mocks.replyBusy = true;
    mocks.chatState.serverGenerationOperations[messageMapKey('session-1')] = {
      chat: { kind: 'chat', lane: 'lane', operationId: 'cgo-1' },
    };
    mocks.fileState.files = [{ id: 'file' }];
    mocks.chatState.queueMessage.mockResolvedValueOnce(true);
    usePastedTextStore.getState().addPastedText(MAIN_PASTED_TEXT_SCOPE, 'dump');
    const { result } = renderHook(() => useSend());
    expect(result.current).toMatchObject({
      disabled: false,
      generating: true,
      queueAvailable: true,
    });
    await act(() => result.current.send());
    expect(mocks.chatState.queueMessage).toHaveBeenCalledWith({
      activatedSkillIds: ['reviewer'],
      files: [{ id: 'file' }],
      message: '/reviewer\n\ndump',
      operationId: 'cgo-1',
    });
    expect(mocks.chatState.sendMessage).not.toHaveBeenCalled();
    expect(mocks.chatState.stopGenerateMessage).not.toHaveBeenCalled();
    expect(mocks.editor.clearContent).toHaveBeenCalledTimes(1);
    expect(selectPastedTextItems(MAIN_PASTED_TEXT_SCOPE)(usePastedTextStore.getState())).toEqual(
      [],
    );
  });

  it('does not clear the editor after an error or when the user has typed a newer draft', async () => {
    mocks.replyBusy = true;
    mocks.chatState.serverGenerationOperations[messageMapKey('session-1')] = {
      chat: { kind: 'continue', lane: 'lane', operationId: 'cgo-2' },
    };
    mocks.chatState.queueMessage.mockResolvedValueOnce(false).mockImplementationOnce(async () => {
      mocks.chatState.inputMessage = 'new text';
      return true;
    });
    const { result } = renderHook(() => useSend());
    await act(() => result.current.send());
    await act(() => result.current.send());
    expect(mocks.chatState.queueMessage).toHaveBeenCalledTimes(2);
    expect(mocks.editor.clearContent).not.toHaveBeenCalled();
    expect(mocks.fileState.clearChatUploadFileList).not.toHaveBeenCalled();
  });

  it('cancels the create RPC when that is the only in-flight work', () => {
    const key = messageMapKey('session-1', undefined);
    mocks.chatState.mainSendMessageOperations = { [key]: { isLoading: true } };
    const { result } = renderHook(() => useSend());

    expect(result.current.generating).toBe(true);

    act(() => result.current.stop());

    expect(mocks.chatState.cancelSendMessageInServer).toHaveBeenCalledTimes(1);
    expect(mocks.chatState.stopGenerateMessage).not.toHaveBeenCalled();
  });

  it('stops the workspace lane while a portal is open', () => {
    mocks.replyBusy = true;
    mocks.chatState.portalThreadId = 'portal-thread';
    mocks.chatState.activeThreadId = 'inline-thread';
    const { result } = renderHook(() => useSend());

    act(() => result.current.stop());

    expect(mocks.chatState.stopGenerateMessage).toHaveBeenCalledWith({
      threadId: 'inline-thread',
    });
  });

  it('stops the main workspace lane when no inline thread is selected', () => {
    mocks.replyBusy = true;
    mocks.chatState.portalThreadId = 'portal-thread';
    const { result } = renderHook(() => useSend());

    act(() => result.current.stop());

    expect(mocks.chatState.stopGenerateMessage).toHaveBeenCalledWith({ threadId: null });
  });
});
