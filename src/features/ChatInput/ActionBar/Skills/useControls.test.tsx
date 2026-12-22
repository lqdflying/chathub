import { renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushGenerationDebugClient } from '@/libs/logger/generationDebugClient';
import { topicReducer } from '@/store/chat/slices/topic/reducer';
import type { ChatTopic } from '@/types/topic';

import { useControls } from './useControls';

vi.stubGlobal('React', React);

const mocks = vi.hoisted(() => ({
  chatState: {
    activeId: 'session-1',
    activeThreadId: 'thread-1',
    activeTopicId: 'topic-1',
    topicMaps: {} as Record<string, ChatTopic[]>,
  },
  accountCurrent: true,
  report: vi.fn().mockResolvedValue({ accepted: 1 }),
  getTopicSkills: vi.fn(async () => [] as { identifier: string }[]),
  cached: {} as Record<string, string[]>,
  translate: (key: string) => key,
  toggleSelectedSkill: vi.fn(),
  toggleTopicSkill: vi.fn(async () => ['reviewer', 'summarizer']),
  dispatch: vi.fn(),
  useFetchSkills: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mocks.translate }),
}));

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: { conversationGeneration: { reportClientDebug: { mutate: mocks.report } } },
}));
vi.mock('@/services/skill', () => ({
  skillService: { getTopicSkills: mocks.getTopicSkills, toggleTopicSkill: mocks.toggleTopicSkill },
}));
vi.mock('@/store/accountMutation', () => ({
  captureAccountMutationSnapshot: () => ({ scope: 'user:one' }),
  isAccountMutationCurrent: () => mocks.accountCurrent,
}));
vi.mock('@/store/user', () => ({ useUserStore: { getState: () => ({}) } }));
vi.mock('@/store/chat', () => ({
  useChatStore: Object.assign(
    (selector: (state: typeof mocks.chatState) => unknown) => selector(mocks.chatState),
    { getState: () => ({ ...mocks.chatState, internal_dispatchTopic: mocks.dispatch }) },
  ),
}));

vi.mock('@/store/skill', async () => {
  const state = {
    installedSkills: [
      { identifier: 'reviewer', name: 'Reviewer' },
      { identifier: 'summarizer', name: 'Summarizer' },
      { identifier: 'research', linkedToolIds: ['docs'], name: 'Research' },
    ],
    get selectedSkillIdsByConversation() {
      return mocks.cached;
    },
    toggleSelectedSkill: mocks.toggleSelectedSkill,
    useFetchSkills: mocks.useFetchSkills,
  };

  return {
    ...(await import('@/store/skill/selectors')),
    useSkillStore: Object.assign((selector: (store: typeof state) => unknown) => selector(state), {
      getState: () => state,
      setState: (update: (store: typeof state) => Partial<typeof state>) => {
        mocks.cached = update(state).selectedSkillIdsByConversation!;
      },
    }),
  };
});

vi.mock('../components/CheckbokWithLoading', () => ({
  default: () => null,
}));

describe('Skills composer controls', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.accountCurrent = true;
    mocks.cached = {};
    mocks.chatState.activeId = 'session-1';
    mocks.chatState.activeTopicId = 'topic-1';
    mocks.chatState.topicMaps = {
      'session-1': [
        {
          createdAt: 1,
          id: 'topic-1',
          metadata: { skillIds: ['reviewer'] },
          title: 'Origin',
          updatedAt: 1,
        },
      ],
    };
  });

  afterEach(() => {
    window.localStorage.removeItem('chathub.generationDebug');
  });

  it('lists only manual skills and toggles the conversation-scoped selection', async () => {
    const { result } = renderHook(() => useControls());
    const children = result.current[0].children as any[];

    expect(children.map(({ key }) => key)).toEqual(['reviewer', 'summarizer']);
    expect(children[0].label.props.checked).toBe(true);

    await children[1].label.props.onUpdate('summarizer', true);

    expect(mocks.toggleTopicSkill).toHaveBeenCalledWith('topic-1', 'summarizer', true, undefined);
    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'topic-1',
        value: { metadata: { skillIds: ['reviewer', 'summarizer'] } },
      }),
      undefined,
      'session-1',
    );
  });

  it('serializes writes across picker remounts even if the second result is ready first', async () => {
    let finishFirst!: (ids: string[]) => void;
    let finishSecond!: (ids: string[]) => void;
    const first = new Promise<string[]>((resolve) => {
      finishFirst = resolve;
    });
    const second = new Promise<string[]>((resolve) => {
      finishSecond = resolve;
    });
    mocks.toggleTopicSkill.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const picker = renderHook(() => useControls());
    const add = (picker.result.current[0].children as any[])[1].label.props.onUpdate(
      'summarizer',
      true,
    );
    picker.unmount();
    const { result } = renderHook(() => useControls());
    const remove = (result.current[0].children as any[])[0].label.props.onUpdate('reviewer', false);
    finishSecond(['summarizer']);
    expect(mocks.toggleTopicSkill).toHaveBeenCalledTimes(1);
    finishFirst(['reviewer', 'summarizer']);
    await Promise.all([add, remove]);

    expect(mocks.toggleTopicSkill).toHaveBeenLastCalledWith(
      'topic-1',
      'reviewer',
      false,
      undefined,
    );
    expect(mocks.dispatch.mock.calls.map(([action]) => action.value.metadata.skillIds)).toEqual([
      ['reviewer', 'summarizer'],
      ['summarizer'],
    ]);
  });

  it.each(['session', 'topic'])('updates only the origin after a %s switch', async (scope) => {
    const state = mocks.chatState;
    const sessionId = scope === 'session' ? 'session-2' : 'session-1';
    const topicId = scope === 'topic' ? 'topic-2' : 'topic-1';
    const destination = { createdAt: 2, id: topicId, title: 'Destination', updatedAt: 2 };
    state.topicMaps[sessionId] = [...(state.topicMaps[sessionId] ?? []), destination];
    mocks.dispatch.mockImplementationOnce((action, _, container = state.activeId) => {
      state.topicMaps[container] = topicReducer(state.topicMaps[container], action);
    });
    let finishSave!: (ids: string[]) => void;
    mocks.toggleTopicSkill.mockReturnValueOnce(
      new Promise<string[]>((resolve) => {
        finishSave = resolve;
      }),
    );
    const { result, rerender } = renderHook(() => useControls());
    const checkbox = () => (result.current[0].children as any[])[1].label.props;
    expect(checkbox().checked).toBe(false);
    const update = checkbox().onUpdate('summarizer', true);
    state.activeId = sessionId;
    state.activeTopicId = topicId;
    rerender();
    finishSave(['reviewer', 'summarizer']);
    await update;
    rerender();

    expect(state.topicMaps[sessionId].find((topic) => topic.id === topicId)).toBe(destination);
    expect(checkbox().checked).toBe(false);
    expect(state.topicMaps['session-1'][0].metadata?.skillIds).toEqual(['reviewer', 'summarizer']);
    state.activeId = 'session-1';
    state.activeTopicId = 'topic-1';
    rerender();
    expect(checkbox().checked).toBe(true);
  });

  it('restores a missing Inbox topic and keeps the complete server selection after toggling', async () => {
    mocks.chatState.activeId = 'inbox';
    mocks.chatState.topicMaps = {};
    mocks.getTopicSkills.mockResolvedValueOnce([{ identifier: 'reviewer' }]);
    const { result, rerender } = renderHook(() => useControls());
    const item = (index: number) => (result.current[0].children as any[])[index].label.props;
    await waitFor(() => expect(mocks.cached['inbox:topic-1:main']).toEqual(['reviewer']));
    rerender();
    expect(item(0).checked).toBe(true);
    await item(1).onUpdate('summarizer', true);
    rerender();
    expect(item(0).checked).toBe(true);
    expect(item(1).checked).toBe(true);
    expect(mocks.dispatch).not.toHaveBeenCalled();
    expect(mocks.chatState.topicMaps).toEqual({});
  });

  it('keeps a newer empty selection when a missing-topic read arrives late', async () => {
    let finish!: (rows: { identifier: string }[]) => void;
    mocks.chatState.topicMaps = {};
    mocks.getTopicSkills.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    mocks.toggleTopicSkill.mockResolvedValueOnce([]);
    const { result, rerender } = renderHook(() => useControls());
    const checkbox = () => (result.current[0].children as any[])[0].label.props;
    await checkbox().onUpdate('reviewer', false);
    finish([{ identifier: 'reviewer' }]);
    await Promise.resolve();
    rerender();
    expect(checkbox().checked).toBe(false);
    expect(mocks.cached['session-1:topic-1:main']).toEqual([]);
  });

  it.each(['applied', 'mismatch', 'fallback', 'account_changed'])(
    'reports %s from the origin after navigation without sending raw identifiers',
    async (outcome) => {
      window.localStorage.setItem('chathub.generationDebug', '1');
      const { result } = renderHook(() => useControls());
      const update = (result.current[0].children as any[])[1].label.props.onUpdate(
        'summarizer',
        true,
      );
      const state = mocks.chatState;
      state.activeTopicId = 'topic-2';
      if (outcome === 'account_changed') mocks.accountCurrent = false;
      if (outcome === 'fallback') state.topicMaps['session-1'] = [];
      if (outcome === 'applied') {
        mocks.dispatch.mockImplementationOnce((action, _, session) => {
          state.topicMaps[session] = topicReducer(state.topicMaps[session], action);
        });
      }
      await update;
      const events = () => mocks.report.mock.calls.flatMap(([batch]) => batch.events);
      await waitFor(() => {
        flushGenerationDebugClient();
        expect(events()).toHaveLength(2);
      });
      const [start, end] = events();
      expect(start.event).toBe('skill_selection');
      expect(start.fields).toMatchObject({
        enabled: true,
        outcome: 'requested',
        skillHash: expect.any(String),
        spanId: expect.stringMatching(/^gd_/),
        topicHash: expect.any(String),
      });
      expect(mocks.toggleTopicSkill).toHaveBeenCalledWith(
        'topic-1',
        'summarizer',
        true,
        start.fields.spanId,
      );
      expect(end).toMatchObject({
        event: 'skill_selection',
        fields: {
          outcome: outcome === 'fallback' ? 'applied' : outcome,
          spanId: start.fields.spanId,
        },
      });
      if (outcome === 'applied')
        expect(end.fields).toMatchObject({ checked: true, selectedCount: 2, visible: false });
      if (outcome === 'fallback')
        expect(end.fields).toMatchObject({
          checked: true,
          topicCached: false,
          selectedCount: 2,
          visible: false,
        });
      if (outcome === 'mismatch')
        expect(end.fields).toMatchObject({ checked: false, selectedCount: 1, visible: false });
      expect(JSON.stringify(events())).not.toMatch(/summarizer|reviewer|session-1|topic-1|topic-2/);
    },
  );

  it('ignores results after an account switch', async () => {
    const { result } = renderHook(() => useControls());
    const update = (result.current[0].children as any[])[1].label.props.onUpdate(
      'summarizer',
      true,
    );
    expect(mocks.toggleTopicSkill).toHaveBeenCalledTimes(1);
    mocks.accountCurrent = false;
    await update;
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });
});
