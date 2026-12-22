import type { InstalledSkillItem } from '@lobechat/types';
import { Avatar } from '@lobehub/ui';
import { App, Button, Checkbox, Modal, Popover } from 'antd';
import { createStyles } from 'antd-style';
import { Blocks, ChevronDown, Paperclip, Unplug } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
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
    gap: 12px;

    @media (pointer: coarse) {
      button {
        min-height: 40px;
      }
    }
  `,
  content: css`
    display: flex;
    flex-direction: column;
    max-height: calc(100dvh - var(--link-tools-top) - 32px);
  `,
  dialog: css`
    /* Keep the picker still as the linked list grows and shrinks. */
    --link-tools-top: clamp(8px, 25dvh - 100px, 100px);
    && {
      top: var(--link-tools-top);
      padding-bottom: 0;
    }
  `,
  dropdown: css`
    && {
      width: 100%;
    }
  `,
  hint: css`
    margin: 0;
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
  linked: css`
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    margin: 0;
    padding: 0;
    scrollbar-width: thin;

    li {
      display: grid;
      grid-template-columns: 20px minmax(0, 1fr) auto;
      gap: 12px;
      align-items: center;
      min-height: 46px;
      padding-block: 6px;
      border-block-start: 1px solid ${token.colorSplit};
      overflow-wrap: anywhere;
    }
  `,
  list: css`
    max-height: min(380px, 44dvh);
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
  picker: css`
    position: relative;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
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
  summary: css`
    margin-block-start: 4px;
    color: ${token.colorTextSecondary};
    font-size: ${token.fontSizeSM + 1}px;
  `,
}));

interface ToolOption {
  icon: ReactNode;
  id: string;
  title: string;
}

interface LinkToolsProps {
  onClose: () => void;
  skill: InstalledSkillItem;
}

export default function LinkTools({ onClose, skill }: LinkToolsProps) {
  const { t } = useTranslation(['setting', 'plugin']);
  const { message } = App.useApp();
  const { styles } = useStyles();
  const saveLinks = useSkillStore((s) => s.setSkillToolLinks);
  const trigger = useRef<HTMLButtonElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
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
  const builtinOptions = builtins.map(({ identifier, manifest }) => ({
    icon: <Avatar avatar={manifest.meta.avatar} size={20} />,
    id: identifier,
    title:
      identifier === KnowledgeIdentifier
        ? t('knowledgeTool.title', { ns: 'plugin' })
        : identifier === TopicHistoryIdentifier
          ? t('topicHistory.title', { ns: 'plugin' })
          : manifest.meta.title || identifier,
  }));
  const mcpOptions = mcp.map(({ identifier, manifest }) => ({
    icon: manifest?.meta?.avatar ? (
      <PluginAvatar avatar={manifest.meta.avatar} size={20} />
    ) : (
      <Paperclip size={18} />
    ),
    id: identifier,
    title: manifest?.meta?.title || identifier,
  }));
  const available = new Set([...builtinOptions, ...mcpOptions].map((tool) => tool.id));
  const missing = [...new Set([...(skill.linkedToolIds ?? []), ...selected])]
    .filter((id) => !available.has(id))
    .map((id) => ({ icon: <Unplug size={18} />, id, title: id }));
  const groups = [
    { label: t('tools.builtins.groupName'), tools: builtinOptions },
    { label: t('tools.plugins.groupName'), tools: mcpOptions },
    { label: t('skills.unavailableTools'), tools: missing },
  ];
  const linked = groups.flatMap(({ tools }) => tools).filter(({ id }) => selected.has(id));

  const toggleLink = (id: string, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const closePicker = () => {
    setPickerOpen(false);
    trigger.current?.focus();
  };

  const unlink = (id?: string) => {
    // Removing the focused button would leave keyboard focus on the document.
    closePicker();
    if (id) toggleLink(id, false);
    else setSelected(new Set());
  };

  const save = async () => {
    setPickerOpen(false);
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

  const toolLabel = ({ icon, title }: ToolOption) => (
    <>
      <span aria-hidden className={styles.icon}>
        {icon}
      </span>
      <span>{title}</span>
    </>
  );

  const choices = (
    <div aria-label={t('skills.selectTools')} className={styles.list} role="group">
      {groups.map(({ label, tools }) =>
        tools.length ? (
          <section key={label}>
            <h3>{label}</h3>
            {tools.map((tool) => (
              <Checkbox
                aria-label={tool.title}
                checked={selected.has(tool.id)}
                className={styles.row}
                disabled={saving}
                key={tool.id}
                onChange={({ target }) => toggleLink(tool.id, target.checked)}
              >
                {toolLabel(tool)}
              </Checkbox>
            ))}
          </section>
        ) : null,
      )}
    </div>
  );

  return (
    <Modal
      className={styles.dialog}
      classNames={{ body: styles.body, content: styles.content }}
      closable={!saving}
      confirmLoading={saving}
      keyboard={!saving}
      okText={t('skills.save')}
      onCancel={(event) => {
        if (saving) return;
        if (pickerOpen && event?.type === 'keydown') closePicker();
        else onClose();
      }}
      onOk={save}
      open
      title={t('skills.linkTools')}
      width={440}
    >
      <p className={styles.hint}>{t('skills.linkHint', { name: skill.name })}</p>
      <div
        className={styles.picker}
        onBlur={({ currentTarget, relatedTarget }) => {
          if (relatedTarget && !currentTarget.contains(relatedTarget)) setPickerOpen(false);
        }}
      >
        <Popover
          arrow={false}
          classNames={{ root: styles.dropdown }}
          content={choices}
          destroyOnHidden
          getPopupContainer={(node) => node.parentElement!}
          onOpenChange={setPickerOpen}
          open={pickerOpen}
          placement="bottomLeft"
          trigger="click"
        >
          <Button
            aria-expanded={pickerOpen}
            disabled={saving}
            icon={<Blocks size={16} />}
            ref={trigger}
          >
            {t('skills.selectTools')}
            <ChevronDown size={14} />
          </Button>
        </Popover>
        {selected.size > 0 && (
          <Button danger disabled={saving} onClick={() => unlink()} size="small" type="text">
            {t('skills.unlinkAll')}
          </Button>
        )}
      </div>
      <div aria-live="polite" className={styles.summary}>
        {selected.size
          ? t('skills.linkedTools', { count: selected.size })
          : t('skills.noLinkedTools')}
      </div>
      {linked.length > 0 && (
        <ul className={styles.linked}>
          {linked.map((tool) => (
            <li key={tool.id}>
              {toolLabel(tool)}
              <Button
                aria-label={t('skills.unlinkTool', { name: tool.title })}
                disabled={saving}
                onClick={() => unlink(tool.id)}
                size="small"
                type="text"
              >
                {t('skills.unlink')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
