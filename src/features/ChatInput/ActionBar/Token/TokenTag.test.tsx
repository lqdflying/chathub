import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentChatConfigSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import Token from './TokenTag';

vi.stubGlobal('React', React);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/EstimatedContextUsageProvider', () => ({
  useEstimatedContextUsageContext: () => ({ conversationSource: 'main' }),
  useLiveEstimatedContextUsage: () => ({ historyWindow: {}, maxTokens: 1000, totalToken: 900 }),
}));
vi.mock('../components/ActionPopover', () => ({
  default: ({ content }: { content: React.ReactNode }) => <>{content}</>,
}));
vi.mock('@/components/AntdStaticMethods', () => ({ notification: { success: vi.fn() } }));
vi.mock('@/features/TopicSummaryViewer', () => ({ default: () => null }));
vi.mock('./ContextExportControl', () => ({ default: () => null }));
vi.mock('./PromptCacheHitRate', () => ({ default: () => null }));
vi.mock('./TokenProgress', () => ({ default: () => null }));

const mapKey = messageMapKey('session-1', 'topic-1');
const operation = {
  clearGeneration: 0,
  generation: 1,
  kind: 'chat',
  lane: 'chat',
  operationId: 'op',
  sessionId: 'session-1',
  topicId: 'topic-1',
  userScope: 'user:1',
} as const;

describe('manual compaction in the context popover', () => {
  beforeEach(() => {
    vi.spyOn(agentChatConfigSelectors, 'currentChatConfig').mockReturnValue({
      autoCreateTopicThreshold: 2,
      enableCompressHistory: true,
      enableHistoryCount: false,
    });
    useChatStore.setState({
      activeId: operation.sessionId,
      activeTopicId: operation.topicId,
      triggerManualMemoryCompaction: vi.fn(async () => ({ status: 'compacted' as const })),
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useChatStore.setState(useChatStore.getInitialState());
  });

  it('stays disabled from streaming through a tool call until the reply finishes', async () => {
    useChatStore.setState({
      chatLoadingIds: ['assistant'],
      messagesMap: {
        [mapKey]: [
          { content: 'Checking', createdAt: 1, id: 'assistant', meta: {}, role: 'assistant', updatedAt: 1 },
        ],
      },
    });
    const trigger = useChatStore.getState().triggerManualMemoryCompaction;
    render(<Token />);
    const button = screen.getByRole('button', { name: 'memoryCompaction.compactNow' });
    expect(button.hasAttribute('disabled')).toBe(true);
    act(() => {
      useChatStore.setState({
        chatLoadingIds: [],
        serverGenerationOperations: { [mapKey]: { op: { ...operation, phase: 'tools' } } },
      });
    });
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('memoryCompaction.waitForReply')).toBeTruthy();
    fireEvent.click(button);
    expect(trigger).not.toHaveBeenCalled();

    act(() => useChatStore.setState({ serverGenerationOperations: {} }));
    expect(screen.queryByText('memoryCompaction.waitForReply')).toBeNull();
    expect(button.hasAttribute('disabled')).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
    expect(trigger).toHaveBeenCalledTimes(1);
  });

  it('ignores another thread and keeps the separate compaction indicator', () => {
    useChatStore.setState({
      serverGenerationOperations: { [mapKey]: { op: { ...operation, threadId: 'other' } } },
    });
    render(<Token />);
    expect(screen.getByText('memoryCompaction.compactNow').closest('button')?.disabled).toBe(false);
    act(() => {
      useChatStore.setState({
        serverGenerationOperations: { [mapKey]: { op: { ...operation, kind: 'memory_compaction' } } },
      });
    });
    expect(screen.getByText('memoryCompaction.compacting').closest('button')?.disabled).toBe(true);
    expect(screen.queryByText('memoryCompaction.waitForReply')).toBeNull();
  });
});
