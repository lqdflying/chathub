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
              const snapshot = captureAccountMutationSnapshot(useUserStore.getState());
              if (!snapshot) return;
              try {
                const skillIds = await skillService.toggleTopicSkill(activeTopicId, id, enabled);
                if (!isAccountMutationCurrent(useUserStore.getState(), snapshot)) return;
                const state = useChatStore.getState();
                const topic = state.topicMaps[activeId]?.find((item) => item.id === activeTopicId);
                state.internal_dispatchTopic(
                  {
                    id: activeTopicId,
                    type: 'updateTopic',
                    value: { metadata: { ...topic?.metadata, skillIds } },
                  },
                  undefined,
                  activeId,
                );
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
