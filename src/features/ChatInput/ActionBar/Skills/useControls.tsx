import { MAX_ACTIVE_SKILLS } from '@lobechat/types';
import { ItemType } from '@lobehub/ui';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { message } from '@/components/AntdStaticMethods';
import { startSkillSelectionDebug } from '@/libs/logger/generationDebugClient';
import { skillService } from '@/services/skill';
import { captureAccountMutationSnapshot, isAccountMutationCurrent } from '@/store/accountMutation';
import { useChatStore } from '@/store/chat';
import { getSkillSelectionKey, skillSelectors, useSkillStore } from '@/store/skill';
import { useUserStore } from '@/store/user';

import CheckboxItem from '../components/CheckbokWithLoading';

// The picker can remount between clicks. Keep writes ordered across instances.
const topicWrites = new Map<string, Promise<void>>();

// A topic opened directly may not be in the sidebar's loaded page.
const cacheTopicSkills = (key: string, ids: string[]) => {
  useSkillStore.setState((state) => ({
    selectedSkillIdsByConversation: { ...state.selectedSkillIdsByConversation, [key]: ids },
  }));
};

const saveTopicSelection = async (
  sessionId: string,
  topicId: string,
  identifier: string,
  enabled: boolean,
  debug: ReturnType<typeof startSkillSelectionDebug>,
) => {
  const snapshot = captureAccountMutationSnapshot(useUserStore.getState());
  if (!snapshot) return debug?.report('no_account');
  const key = JSON.stringify([snapshot.scope, sessionId, topicId]);
  const save = async () => {
    if (!isAccountMutationCurrent(useUserStore.getState(), snapshot))
      return debug?.report('account_changed');
    const skillIds = await skillService.toggleTopicSkill(
      topicId,
      identifier,
      enabled,
      debug?.spanId,
    );
    if (!isAccountMutationCurrent(useUserStore.getState(), snapshot))
      return debug?.report('account_changed');
    const state = useChatStore.getState();
    const topic = state.topicMaps[sessionId]?.find((item) => item.id === topicId);
    const selectionKey = getSkillSelectionKey({ sessionId, topicId });
    if (topic) {
      state.internal_dispatchTopic(
        { id: topicId, type: 'updateTopic', value: { metadata: { ...topic.metadata, skillIds } } },
        undefined,
        sessionId,
      );
    } else {
      cacheTopicSkills(selectionKey, skillIds);
    }
    if (debug) {
      // Read back the origin after dispatch. A saved response alone cannot prove the UI applied it.
      const current = useChatStore.getState();
      const origin = current.topicMaps[sessionId]?.find((item) => item.id === topicId);
      const ids = skillSelectors.selectedSkillIds(
        selectionKey,
        origin?.metadata?.skillIds,
      )(useSkillStore.getState());
      const checked = ids.includes(identifier);
      debug.report(checked === enabled ? 'applied' : 'mismatch', {
        checked,
        selectedCount: ids.length,
        topicCached: !!origin,
        visible: current.activeId === sessionId && current.activeTopicId === topicId,
      });
    }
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
  const topic = useChatStore((s) =>
    s.topicMaps[activeId]?.find((item) => item.id === activeTopicId),
  );
  const selected = useSkillStore(
    skillSelectors.selectedSkillIds(selectionKey, topic?.metadata?.skillIds),
  );
  const toggle = useSkillStore((s) => s.toggleSelectedSkill);
  const useFetchSkills = useSkillStore((s) => s.useFetchSkills);

  useFetchSkills();

  useEffect(() => {
    if (!activeTopicId || topic || !skills.length) return;
    const snapshot = captureAccountMutationSnapshot(useUserStore.getState());
    if (!snapshot) return;
    const cached = useSkillStore.getState().selectedSkillIdsByConversation[selectionKey];
    let active = true;
    void skillService
      .getTopicSkills(activeTopicId)
      .then((records) => {
        if (!active || !isAccountMutationCurrent(useUserStore.getState(), snapshot)) return;
        // A toggle may already have returned a newer authoritative list, including an empty one.
        if (useSkillStore.getState().selectedSkillIdsByConversation[selectionKey] !== cached)
          return;
        cacheTopicSkills(
          selectionKey,
          records.map((skill) => skill.identifier),
        );
      })
      .catch(() => {
        if (active && isAccountMutationCurrent(useUserStore.getState(), snapshot)) {
          message.error(t('skills.selectionLoadError'));
        }
      });
    return () => {
      active = false;
    };
  }, [activeTopicId, selectionKey, skills.length, t, topic]);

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
              const debug = startSkillSelectionDebug(activeId, activeTopicId, id, enabled);
              if (enabled && selected.length >= MAX_ACTIVE_SKILLS) {
                debug?.report('limit');
                message.warning(t('skills.selectionLimit', { count: MAX_ACTIVE_SKILLS }));
                return;
              }
              if (!activeTopicId) {
                toggle(id, enabled, selectionKey);
                debug?.report('draft');
                return;
              }
              try {
                await saveTopicSelection(activeId, activeTopicId, id, enabled, debug);
              } catch {
                debug?.report('failed');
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
