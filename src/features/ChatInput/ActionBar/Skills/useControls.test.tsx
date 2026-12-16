import { renderHook } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useControls } from './useControls';

vi.stubGlobal('React', React);

const mocks = vi.hoisted(() => ({
  chatState: {
    activeId: 'session-1',
    activeThreadId: 'thread-1',
    activeTopicId: 'topic-1',
    topicMaps: { 'session-1': [{ id: 'topic-1', metadata: { skillIds: ['reviewer'] } }] },
  },
  accountCurrent: true,
  toggleSelectedSkill: vi.fn(),
  toggleTopicSkill: vi.fn(async () => ['reviewer', 'summarizer']),
  dispatch: vi.fn(),
  useFetchSkills: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/services/skill', () => ({ skillService: { toggleTopicSkill: mocks.toggleTopicSkill } }));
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

vi.mock('@/store/skill', () => {
  const state = {
    installedSkills: [
      { identifier: 'reviewer', name: 'Reviewer' },
      { identifier: 'summarizer', name: 'Summarizer' },
    ],
    selectedSkillIdsByConversation: {},
    toggleSelectedSkill: mocks.toggleSelectedSkill,
    useFetchSkills: mocks.useFetchSkills,
  };

  return {
    getSkillSelectionKey: () => 'session-1:topic-1:main',
    skillSelectors: {
      selectedSkillIds: (_key: string, saved?: string[]) => () => saved ?? [],
    },
    useSkillStore: (selector: (store: typeof state) => unknown) => selector(state),
  };
});

vi.mock('../components/CheckbokWithLoading', () => ({
  default: () => null,
}));

describe('Skills composer controls', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.accountCurrent = true;
    mocks.chatState.activeId = 'session-1';
    mocks.chatState.activeTopicId = 'topic-1';
  });

  it('lists every globally installed skill and toggles the conversation-scoped selection', async () => {
    const { result } = renderHook(() => useControls());
    const children = result.current[0].children as any[];

    expect(children.map(({ key }) => key)).toEqual(['reviewer', 'summarizer']);
    expect(children[0].label.props.checked).toBe(true);

    await children[1].label.props.onUpdate('summarizer', true);

    expect(mocks.toggleTopicSkill).toHaveBeenCalledWith('topic-1', 'summarizer', true);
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

    expect(mocks.toggleTopicSkill).toHaveBeenLastCalledWith('topic-1', 'reviewer', false);
    expect(mocks.dispatch.mock.calls.map(([action]) => action.value.metadata.skillIds)).toEqual([
      ['reviewer', 'summarizer'],
      ['summarizer'],
    ]);
  });

  it.each(['account', 'session', 'topic'])('ignores results after a %s switch', async (scope) => {
    const { result } = renderHook(() => useControls());
    const update = (result.current[0].children as any[])[1].label.props.onUpdate(
      'summarizer',
      true,
    );
    expect(mocks.toggleTopicSkill).toHaveBeenCalledTimes(1);
    if (scope === 'account') mocks.accountCurrent = false;
    if (scope === 'session') mocks.chatState.activeId = 'session-2';
    if (scope === 'topic') mocks.chatState.activeTopicId = 'topic-2';
    await update;
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });
});
