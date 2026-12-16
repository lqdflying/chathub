import { MAX_ACTIVE_SKILLS } from '@lobechat/types';
import { ItemType } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import { message } from '@/components/AntdStaticMethods';
import { skillService } from '@/services/skill';
import { captureAccountMutationSnapshot, isAccountMutationCurrent } from '@/store/accountMutation';
import { useChatStore } from '@/store/chat';
import { getSkillSelectionKey, skillSelectors, useSkillStore } from '@/store/skill';
import { useUserStore } from '@/store/user';

import CheckboxItem from '../components/CheckbokWithLoading';

// The picker can remount between clicks. Keep writes ordered across instances.
const topicWrites = new Map<string, Promise<void>>();

const saveTopicSelection = async (
  sessionId: string,
  topicId: string,
  identifier: string,
  enabled: boolean,
) => {
  const snapshot = captureAccountMutationSnapshot(useUserStore.getState());
  if (!snapshot) return;
  const key = JSON.stringify([snapshot.scope, sessionId, topicId]);
  const save = async () => {
    if (!isAccountMutationCurrent(useUserStore.getState(), snapshot)) return;
    const skillIds = await skillService.toggleTopicSkill(topicId, identifier, enabled);
    const state = useChatStore.getState();
    if (
      !isAccountMutationCurrent(useUserStore.getState(), snapshot) ||
      state.activeId !== sessionId ||
      state.activeTopicId !== topicId
    )
      return;
    const topic = state.topicMaps[sessionId]?.find((item) => item.id === topicId);
    state.internal_dispatchTopic(
      { id: topicId, type: 'updateTopic', value: { metadata: { ...topic?.metadata, skillIds } } },
      undefined,
      sessionId,
    );
  };
  const previous = topicWrites.get(key);
  const write = previous ? previous.then(save, save) : save();
  topicWrites.set(key, write);
  try {
    await write;
  } finally {
    if (topicWrites.get(key) === write) topicWrites.delete(key);
  }
};

export const useControls = (): ItemType[] => {
  const { t } = useTranslation('setting');
  const [activeId, activeTopicId, activeThreadId] = useChatStore((s) => [
    s.activeId,
    s.activeTopicId,
    s.activeThreadId,
  ]);
  const selectionKey = getSkillSelectionKey({
    sessionId: activeId,
    threadId: activeThreadId,
    topicId: activeTopicId,
  });
  const skills = useSkillStore((s) => s.installedSkills);
  const savedIds = useChatStore(
    (s) => s.topicMaps?.[activeId]?.find((item) => item.id === activeTopicId)?.metadata?.skillIds,
  );
  const selected = useSkillStore(skillSelectors.selectedSkillIds(selectionKey, savedIds));
  const toggle = useSkillStore((s) => s.toggleSelectedSkill);
  const useFetchSkills = useSkillStore((s) => s.useFetchSkills);

  useFetchSkills();

  return [
    {
      children: skills.map((skill) => ({
        key: skill.identifier,
        label: (
          <CheckboxItem
            checked={selected.includes(skill.identifier)}
            id={skill.identifier}
            label={skill.name}
            onUpdate={async (id, enabled) => {
              if (enabled && selected.length >= MAX_ACTIVE_SKILLS) {
                message.warning(t('skills.selectionLimit', { count: MAX_ACTIVE_SKILLS }));
                return;
              }
              if (!activeTopicId) return toggle(id, enabled, selectionKey);
              try {
                await saveTopicSelection(activeId, activeTopicId, id, enabled);
              } catch {
                message.error(t('skills.selectionError'));
              }
            }}
          />
        ),
      })),
      key: 'skills',
      label: t('skills.groupName'),
      type: 'group',
    },
  ];
};
