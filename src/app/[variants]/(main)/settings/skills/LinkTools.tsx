import type { InstalledSkillItem } from '@lobechat/types';
import { Avatar } from '@lobehub/ui';
import { App, Checkbox, Modal } from 'antd';
import { createStyles } from 'antd-style';
import { Paperclip, Unplug } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import PluginAvatar from '@/components/Plugins/PluginAvatar';
import { useFetchInstalledPlugins } from '@/hooks/useFetchInstalledPlugins';
import { linkableSkillTools } from '@/services/skill/tools';
import { featureFlagsSelectors, useServerConfigStore } from '@/store/serverConfig';
import { useSkillStore } from '@/store/skill';
import { useToolStore } from '@/store/tool';
import { KnowledgeIdentifier } from '@/tools/knowledge/model';
import { TopicHistoryIdentifier } from '@/tools/topicHistory';

const useStyles = createStyles(({ css, token }) => ({
  body: css`
    display: flex;
    flex-direction: column;
    min-height: 0;
    margin-inline: -8px -16px;
  `,
  content: css`
    display: flex;
    flex-direction: column;
    max-height: calc(100dvh - 56px);
  `,
  hint: css`
    margin: 0 0 12px;
    padding-inline: 8px 16px;
    color: ${token.colorTextSecondary};
    font-size: ${token.fontSizeSM + 1}px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  `,
  icon: css`
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    color: ${token.colorTextSecondary};
  `,
  list: css`
    overflow-y: auto;
    overscroll-behavior: contain;
    padding-inline-end: 8px;
    scrollbar-width: thin;

    h3 {
      margin: 0;
      padding: 4px 8px;
      color: ${token.colorTextSecondary};
      font-size: ${token.fontSizeSM + 1}px;
      font-weight: ${token.fontWeightStrong};
    }

    section + section {
      margin-block-start: 8px;
      padding-block-start: 8px;
      border-block-start: 1px solid ${token.colorSplit};
    }
  `,
  row: css`
    && {
      display: flex;
      flex-direction: row-reverse;
      align-items: center;
      gap: 12px;
      min-height: 40px;
      padding: 8px;
      border-radius: ${token.borderRadius}px;
    }

    /* Ant's baseline spacer would otherwise participate in the row layout. */
    &::after {
      display: none;
    }

    > .ant-checkbox-label {
      display: grid;
      flex: 1;
      grid-template-columns: 20px minmax(0, 1fr);
      gap: 12px;
      align-items: center;
      min-width: 0;
      padding-inline: 0;
      text-align: start;
      overflow-wrap: anywhere;
    }

    &:hover,
    &:focus-within {
      background: ${token.colorFillTertiary};
    }

    @media (pointer: coarse) {
      && {
        min-height: 44px;
      }
    }
  `,
}));

interface LinkToolsProps {
  onClose: () => void;
  skill: InstalledSkillItem;
}

export default function LinkTools({ onClose, skill }: LinkToolsProps) {
  const { t } = useTranslation(['setting', 'plugin']);
  const { message } = App.useApp();
  const { styles } = useStyles();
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

  const option = (id: string, title: string, icon: ReactNode) => (
    <Checkbox
      aria-label={title || id}
      checked={selected.has(id)}
      className={styles.row}
      disabled={saving}
      key={id}
      onChange={({ target }) => {
        const next = new Set(selected);
        if (target.checked) next.add(id);
        else next.delete(id);
        setSelected(next);
      }}
    >
      <span aria-hidden className={styles.icon}>
        {icon}
      </span>
      <span>{title || id}</span>
    </Checkbox>
  );

  return (
    <Modal
      centered
      classNames={{ body: styles.body, content: styles.content }}
      closable={!saving}
      confirmLoading={saving}
      okText={t('skills.save')}
      onCancel={() => !saving && onClose()}
      onOk={save}
      open
      title={t('skills.linkTools')}
      width={440}
    >
      <p className={styles.hint}>{t('skills.linkHint', { name: skill.name })}</p>
      <div className={styles.list}>
        {builtins.length > 0 && (
          <section>
            <h3>{t('tools.builtins.groupName')}</h3>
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
          </section>
        )}
        {mcp.length > 0 && (
          <section>
            <h3>{t('tools.plugins.groupName')}</h3>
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
          </section>
        )}
        {missing.length > 0 && (
          <section>
            <h3>{t('skills.unavailableTools')}</h3>
            {missing.map((id) => option(id, id, <Unplug size={18} />))}
          </section>
        )}
      </div>
    </Modal>
  );
}
