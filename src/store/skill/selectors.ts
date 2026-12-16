import { SkillStore } from './store';

const selectedSkillIds =
  (conversationKey = 'global', savedIds?: string[]) =>
  (state: SkillStore) =>
    savedIds ?? state.selectedSkillIdsByConversation[conversationKey] ?? [];

export const getSkillSelectionKey = ({
  sessionId,
  topicId,
}: {
  sessionId?: string | null;
  threadId?: string | null;
  topicId?: string | null;
}) => [sessionId || 'inbox', topicId || 'default', 'main'].join(':');

export const skillSelectors = { selectedSkillIds };
