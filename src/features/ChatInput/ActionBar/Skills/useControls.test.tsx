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
  captureAccountMutationSnapshot: () => ({}),
  isAccountMutationCurrent: () => true,
}));
vi.mock('@/store/user', () => ({ useUserStore: { getState: () => ({}) } }));
vi.mock('@/store/chat', () => ({
  useChatStore: Object.assign(
    (selector: (state: typeof mocks.chatState) => unknown) => selector(mocks.chatState),
    { getState: () => ({ internal_dispatchTopic: mocks.dispatch, topicMaps: {} }) },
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
});
