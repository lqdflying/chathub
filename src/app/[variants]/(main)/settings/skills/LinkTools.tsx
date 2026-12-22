import type { InstalledSkillItem } from '@lobechat/types';
import { Avatar } from '@lobehub/ui';
import { App, Checkbox, Modal } from 'antd';
import { Paperclip } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Flexbox } from 'react-layout-kit';

import PluginAvatar from '@/components/Plugins/PluginAvatar';
import { useFetchInstalledPlugins } from '@/hooks/useFetchInstalledPlugins';
import { linkableSkillTools } from '@/services/skill/tools';
import { featureFlagsSelectors, useServerConfigStore } from '@/store/serverConfig';
import { useSkillStore } from '@/store/skill';
import { useToolStore } from '@/store/tool';
import { KnowledgeIdentifier } from '@/tools/knowledge/model';
import { TopicHistoryIdentifier } from '@/tools/topicHistory';

interface LinkToolsProps {
  onClose: () => void;
  skill: InstalledSkillItem;
}

export default function LinkTools({ onClose, skill }: LinkToolsProps) {
  const { t } = useTranslation(['setting', 'plugin']);
  const { message } = App.useApp();
  const saveLinks = useSkillStore((s) => s.setSkillToolLinks);
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState(() => new Set(skill.linkedToolIds));
  const flags = useServerConfigStore(featureFlagsSelectors);
  const [builtinTools, installedPlugins, useFetchSandboxProfiles] = useToolStore((s) => [
    s.builtinTools,
    s.installedPlugins,
    s.useFetchSandboxProfiles,
  ]);
  useFetchInstalledPlugins();
  useFetchSandboxProfiles(true);

  const { builtins, mcp } = linkableSkillTools({ builtinTools, installedPlugins }, flags);
  const available = new Set([...builtins, ...mcp].map((item) => item.identifier));
  const missing = skill.linkedToolIds?.filter((id) => !available.has(id)) ?? [];
  const save = async () => {
    setSaving(true);
    try {
      await saveLinks(skill.identifier, [...selected]);
      message.success(t('skills.updateSuccess'));
      onClose();
    } catch {
      message.error(t('skills.linkError'));
      setSaving(false);
    }
  };

  const option = (id: string, title: string, icon?: ReactNode) => (
    <Checkbox
      aria-label={title || id}
      checked={selected.has(id)}
      disabled={saving}
      key={id}
      onChange={({ target }) => {
        const next = new Set(selected);
        if (target.checked) next.add(id);
        else next.delete(id);
        setSelected(next);
      }}
      style={{
        display: 'flex',
        flexDirection: 'row-reverse',
        justifyContent: 'space-between',
        paddingBlock: 8,
      }}
    >
      <Flexbox align="center" gap={10} horizontal style={{ overflowWrap: 'anywhere' }}>
        {icon && (
          <span aria-hidden style={{ display: 'flex', flex: 'none' }}>
            {icon}
          </span>
        )}
        <span>{title || id}</span>
      </Flexbox>
    </Checkbox>
  );

  return (
    <Modal
      centered
      closable={!saving}
      confirmLoading={saving}
      okText={t('skills.save')}
      onCancel={() => !saving && onClose()}
      onOk={save}
      open
      styles={{
        body: { maxHeight: 'calc(100dvh - 180px)', overflowY: 'auto', paddingInlineEnd: 8 },
      }}
      title={t('skills.linkTools')}
      width={440}
    >
      <p style={{ overflowWrap: 'anywhere' }}>{t('skills.linkHint', { name: skill.name })}</p>
      <Flexbox gap={16}>
        {builtins.length > 0 && (
          <div>
            <strong>{t('tools.builtins.groupName')}</strong>
            {builtins.map(({ identifier, manifest }) =>
              option(
                identifier,
                identifier === KnowledgeIdentifier
                  ? t('knowledgeTool.title', { ns: 'plugin' })
                  : identifier === TopicHistoryIdentifier
                    ? t('topicHistory.title', { ns: 'plugin' })
                    : manifest.meta.title,
                <Avatar avatar={manifest.meta.avatar} size={20} />,
              ),
            )}
          </div>
        )}
        {mcp.length > 0 && (
          <div>
            <strong>{t('tools.plugins.groupName')}</strong>
            {mcp.map(({ identifier, manifest }) =>
              option(
                identifier,
                manifest?.meta?.title || identifier,
                manifest?.meta?.avatar ? (
                  <PluginAvatar avatar={manifest.meta.avatar} size={20} />
                ) : (
                  <Paperclip size={18} />
                ),
              ),
            )}
          </div>
        )}
        {missing.length > 0 && (
          <div>
            <strong>{t('skills.unavailableTools')}</strong>
            {missing.map((id) => option(id, id))}
          </div>
        )}
      </Flexbox>
    </Modal>
  );
}
