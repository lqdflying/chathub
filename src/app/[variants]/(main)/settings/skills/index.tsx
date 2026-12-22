'use client';

import { Button, DraggablePanel, Empty, Input, TextArea } from '@lobehub/ui';
import { App, Form, Modal, Segmented, Skeleton, Tag, Upload } from 'antd';
import { createStyles, useTheme } from 'antd-style';
import { Download, FileUp, Link2, Pencil, Search, Trash2 } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Center, Flexbox } from 'react-layout-kit';

import { skillService } from '@/services/skill';
import { parseSkillArchive } from '@/services/skill/archive';
import { useSkillStore } from '@/store/skill';

import LinkTools from './LinkTools';

const useStyles = createStyles(({ css, token }) => ({
  detail: css`
    min-width: 0;
    padding: ${token.paddingLG}px;
    color: ${token.colorText};
    overflow-wrap: anywhere;

    @container (max-width: 420px) {
      padding: ${token.paddingMD}px;
    }
  `,
  instructions: css`
    margin: 0;
    padding: ${token.paddingMD}px;
    border: 1px solid ${token.colorBorderSecondary};
    border-radius: ${token.borderRadiusLG}px;
    font-family: ${token.fontFamilyCode};
    font-size: ${token.fontSizeSM + 1}px;
    line-height: 1.65;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    background: ${token.colorBgContainer};
  `,
  listItem: css`
    min-width: 0;
    width: 100%;
    gap: 3px;
    overflow: hidden;
    overflow-wrap: anywhere;
    white-space: normal;
    text-align: start;

    strong,
    small {
      display: -webkit-box;
      overflow: hidden;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
    }

    small {
      font-size: ${token.fontSizeSM}px;
      line-height: 1.5;
      opacity: 0.8;
    }
  `,
  source: css`
    color: ${token.colorTextSecondary};
    font-size: ${token.fontSizeSM}px;
    overflow-wrap: anywhere;
  `,
  title: css`
    min-width: 0;
    flex: 1 1 116px;
    font-size: ${token.fontSizeLG}px;
    font-weight: 600;
    line-height: 1.4;
    overflow-wrap: anywhere;
  `,
}));

interface SkillsManagementProps {
  mobile?: boolean;
}

const SkillsManagement = memo<SkillsManagementProps>(({ mobile = false }) => {
  const { t } = useTranslation('setting');
  const { t: tCommon } = useTranslation('common');
  const { message: messageApi, modal } = App.useApp();
  const theme = useTheme();
  const { styles } = useStyles();
  const detailRef = useRef<HTMLDivElement>(null);
  const skills = useSkillStore((s) => s.installedSkills);
  const installSkill = useSkillStore((s) => s.installSkill);
  const installSkillFromUrl = useSkillStore((s) => s.installSkillFromUrl);
  const uninstall = useSkillStore((s) => s.uninstallSkill);
  const updateSkill = useSkillStore((s) => s.updateSkill);
  const useFetchSkills = useSkillStore((s) => s.useFetchSkills);
  const [selectedId, setSelectedId] = useState<string>();
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('');
  const [installMode, setInstallMode] = useState<'file' | 'url'>('file');
  const [installing, setInstalling] = useState(false);
  const [editDescription, setEditDescription] = useState('');
  const [editIdentifier, setEditIdentifier] = useState('');
  const [editInstructions, setEditInstructions] = useState('');
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof skillService.getSkill>>>();
  const [previewError, setPreviewError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [linkingId, setLinkingId] = useState<string>();
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [sourceModalOpen, setSourceModalOpen] = useState(false);
  const [registryItems, setRegistryItems] = useState<
    Awaited<ReturnType<typeof skillService.searchRegistry>>['items']
  >([]);
  const selected = skills.find(({ identifier }) => identifier === selectedId);

  useFetchSkills();

  const selectedVersion = selected?.contentHash;
  const previewId = selected?.identifier;
  useEffect(() => {
    setPreview(undefined);
    setPreviewError(false);
    if (!previewId) return;

    let active = true;
    void skillService
      .getSkill(previewId)
      .then((record) => {
        if (!active) return;
        if (record) setPreview(record);
        else setPreviewError(true);
      })
      .catch(() => {
        if (active) setPreviewError(true);
      });
    return () => {
      active = false;
    };
  }, [previewId, selectedVersion, retry]);

  const currentPreview = preview?.identifier === previewId ? preview : undefined;

  useEffect(() => {
    let active = true;
    if (search.trim().length < 2) {
      setRegistryItems([]);
      return;
    }

    const timeout = setTimeout(() => {
      void skillService
        .searchRegistry(search)
        .then((result) => {
          if (active) setRegistryItems(result.items);
        })
        .catch((error) => {
          if (active) {
            setRegistryItems([]);
            messageApi.error(error instanceof Error ? error.message : String(error));
          }
        });
    }, 300);

    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [messageApi, search]);

  const filtered = useMemo(
    () =>
      skills.filter(({ name, description, identifier }) =>
        `${name} ${description} ${identifier}`.toLowerCase().includes(search.toLowerCase()),
      ),
    [search, skills],
  );

  const installFromSource = async () => {
    if (!source.trim()) return;
    setInstalling(true);
    try {
      await installSkillFromUrl({
        sourceType: source.includes('github.com') ? 'github' : 'url',
        sourceUrl: source.trim(),
      });
      setSource('');
      setSourceModalOpen(false);
      messageApi.success(t('skills.installSuccess'));
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : String(error));
    } finally {
      setInstalling(false);
    }
  };

  const installFromFile = async (file: File) => {
    setInstalling(true);
    try {
      const archive = await parseSkillArchive(file);
      await installSkill({
        instructions: archive.instructions,
        sourceRef: file.name,
        sourceType: 'file',
      });
      setSelectedId(archive.identifier);
      setSourceModalOpen(false);
      if (archive.bundledResourceCount > 0) {
        messageApi.warning(
          t('skills.resourcesSkipped', {
            name: archive.identifier,
            skipped: archive.bundledResourceCount,
          }),
        );
      } else {
        messageApi.success(t('skills.installSuccess'));
      }
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : String(error));
    } finally {
      setInstalling(false);
    }

    return false;
  };

  const uninstallSelected = () => {
    if (!selected) return;
    modal.confirm({
      centered: true,
      onOk: async () => {
        try {
          await uninstall(selected.identifier);
          setSelectedId(undefined);
        } catch (error) {
          messageApi.error(error instanceof Error ? error.message : String(error));
        }
      },
      title: t('skills.confirmUninstall'),
    });
  };

  const openEditor = () => {
    if (!currentPreview) return;
    setEditIdentifier(currentPreview.identifier);
    setEditDescription(currentPreview.description);
    setEditInstructions(currentPreview.instructions);
    setEditModalOpen(true);
  };

  const saveEditor = async () => {
    if (!editIdentifier || !editDescription.trim() || !editInstructions.trim()) return;
    setEditSaving(true);
    try {
      await updateSkill({
        description: editDescription,
        identifier: editIdentifier,
        instructions: editInstructions,
      });
      setEditModalOpen(false);
      messageApi.success(t('skills.updateSuccess'));
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : String(error));
    } finally {
      setEditSaving(false);
    }
  };

  const skillList = (
    <Flexbox
      gap={4}
      height={mobile ? undefined : '100%'}
      padding={8}
      style={{ minWidth: 0, overflowX: 'hidden', overflowY: 'auto' }}
    >
      {filtered.map((skill) => (
        <Button
          aria-pressed={selectedId === skill.identifier}
          key={skill.identifier}
          onClick={() => {
            setSelectedId(skill.identifier);
            detailRef.current?.scrollTo({ top: 0 });
          }}
          style={{
            flexShrink: 0,
            height: 'auto',
            justifyContent: 'flex-start',
            padding: '10px 12px',
            width: '100%',
          }}
          type={selectedId === skill.identifier ? 'primary' : 'text'}
        >
          <Flexbox className={styles.listItem}>
            <strong>{skill.name}</strong>
            <small>{skill.description}</small>
          </Flexbox>
        </Button>
      ))}
      {registryItems.length > 0 && (
        <Flexbox gap={4} paddingBlock={8}>
          <small>{t('skills.registry')}</small>
          {registryItems.map((item) => (
            <Button
              disabled={installing}
              key={item.identifier}
              onClick={async () => {
                setInstalling(true);
                try {
                  await installSkillFromUrl({
                    expectedIdentifier: item.identifier,
                    sourceRef: item.sourceRef,
                    sourceType: item.sourceType,
                    sourceUrl: item.sourceUrl,
                  });
                  messageApi.success(t('skills.installSuccess'));
                } catch (error) {
                  messageApi.error(error instanceof Error ? error.message : String(error));
                } finally {
                  setInstalling(false);
                }
              }}
              style={{
                flexShrink: 0,
                height: 'auto',
                justifyContent: 'flex-start',
                textAlign: 'left',
                width: '100%',
              }}
              type="text"
            >
              <Flexbox className={styles.listItem} paddingBlock={4}>
                <strong>{item.name}</strong>
                <small>{item.description}</small>
              </Flexbox>
            </Button>
          ))}
        </Flexbox>
      )}
      {filtered.length === 0 && registryItems.length === 0 && (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} />
      )}
    </Flexbox>
  );

  const skillDetail = selected ? (
    <Flexbox
      className={styles.detail}
      gap={20}
      style={mobile ? { padding: '8px 6px 12px 0' } : undefined}
    >
      <Flexbox gap={8}>
        <Flexbox align="center" gap={8} horizontal style={{ flexWrap: 'wrap' }}>
          <strong className={styles.title}>{selected.name}</strong>
          <Flexbox align="center" gap={6} horizontal>
            <Button
              aria-label={t('skills.edit')}
              disabled={!currentPreview}
              icon={Pencil}
              onClick={openEditor}
              size={mobile ? 'middle' : 'small'}
              title={t('skills.edit')}
            >
              {mobile ? null : t('skills.edit')}
            </Button>
            <Button
              aria-label={t('skills.linkTools')}
              icon={Link2}
              onClick={() => setLinkingId(selected.identifier)}
              size={mobile ? 'middle' : 'small'}
              title={t('skills.linkTools')}
            >
              {mobile ? null : t('skills.linkTools')}
            </Button>
            <Button
              aria-label={t('skills.uninstall')}
              danger
              icon={Trash2}
              onClick={uninstallSelected}
              size={mobile ? 'middle' : 'small'}
              title={t('skills.uninstall')}
            />
          </Flexbox>
        </Flexbox>
        <Flexbox
          align="center"
          className={styles.source}
          gap={6}
          horizontal
          style={{ flexWrap: 'wrap' }}
        >
          <Tag>{t(`skills.sourceTypes.${selected.sourceType}`)}</Tag>
          {!!selected.linkedToolIds?.length && (
            <Tag color="blue">
              {t('skills.linkedTools', { count: selected.linkedToolIds.length })}
            </Tag>
          )}
          {selected.sourceType !== 'chat' && (
            <span>{selected.sourceUrl || selected.sourceRef || t('skills.localSource')}</span>
          )}
        </Flexbox>
      </Flexbox>
      <Flexbox gap={6}>
        <strong>{t('skills.description')}</strong>
        <div style={{ lineHeight: 1.65, whiteSpace: 'pre-wrap' }}>
          {currentPreview?.description ?? selected.description}
        </div>
      </Flexbox>
      <Flexbox gap={8}>
        <strong>{t('skills.instructions')}</strong>
        {currentPreview ? (
          <pre className={styles.instructions}>{currentPreview.instructions}</pre>
        ) : previewError ? (
          <Flexbox align="center" gap={8} horizontal>
            <span>{t('skills.previewError')}</span>
            <Button onClick={() => setRetry((value) => value + 1)} size="small">
              {tCommon('retry')}
            </Button>
          </Flexbox>
        ) : (
          <Skeleton active paragraph={{ rows: 5 }} title={false} />
        )}
      </Flexbox>
      <span className={styles.source}>{t('skills.lazyLoading')}</span>
    </Flexbox>
  ) : (
    <Center height="100%">
      <Empty description={t('skills.emptySelect')} image={Empty.PRESENTED_IMAGE_SIMPLE} />
    </Center>
  );

  return (
    <Flexbox
      gap={12}
      height={mobile ? undefined : '100%'}
      padding={mobile ? 12 : undefined}
      style={{ overflow: mobile ? undefined : 'hidden' }}
      width={'100%'}
    >
      <Flexbox
        align={mobile ? 'stretch' : 'center'}
        gap={8}
        horizontal={!mobile}
        justify={'space-between'}
      >
        <Input
          allowClear
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t('skills.search')}
          prefix={<Search size={16} />}
          style={{ maxWidth: 420, width: '100%' }}
          value={search}
        />
        <Button
          block={mobile}
          icon={Download}
          onClick={() => {
            setInstallMode('file');
            setSourceModalOpen(true);
          }}
          size="small"
        >
          {t('skills.install')}
        </Button>
      </Flexbox>
      {mobile ? (
        <Flexbox style={{ borderTop: `1px solid ${theme.colorBorderSecondary}` }}>
          {skillList}
        </Flexbox>
      ) : (
        <Flexbox
          flex={1}
          horizontal
          style={{ borderTop: `1px solid ${theme.colorBorderSecondary}`, overflow: 'hidden' }}
        >
          <DraggablePanel
            defaultSize={{ width: 260 }}
            maxWidth={440}
            minWidth={220}
            placement="left"
          >
            {skillList}
          </DraggablePanel>
          <Flexbox
            flex={1}
            ref={detailRef}
            style={{
              background: theme.colorBgContainerSecondary,
              containerType: 'inline-size',
              minWidth: 0,
              overflow: 'auto',
            }}
          >
            {skillDetail}
          </Flexbox>
        </Flexbox>
      )}
      {mobile && (
        <Modal
          centered
          footer={null}
          onCancel={() => setSelectedId(undefined)}
          open={!!selected}
          title={t('skills.details')}
        >
          <div style={{ maxHeight: '70dvh', overflow: 'auto' }}>{skillDetail}</div>
        </Modal>
      )}
      {selected && linkingId === selected.identifier && (
        <LinkTools key={linkingId} onClose={() => setLinkingId(undefined)} skill={selected} />
      )}
      <Modal
        centered
        confirmLoading={editSaving}
        okButtonProps={{
          disabled: !editDescription.trim() || !editIdentifier || !editInstructions.trim(),
        }}
        okText={t('skills.save')}
        onCancel={() => setEditModalOpen(false)}
        onOk={saveEditor}
        open={editModalOpen}
        styles={{
          body: { maxHeight: 'calc(100dvh - 180px)', overflowY: 'auto', paddingInlineEnd: 6 },
        }}
        title={t('skills.edit')}
      >
        <Form layout="vertical">
          <Form.Item label={t('skills.identifier')}>
            <Input disabled value={editIdentifier} />
          </Form.Item>
          <Form.Item label={t('skills.description')} required>
            <TextArea
              autoSize={{ maxRows: 6, minRows: 3 }}
              maxLength={1024}
              onChange={(event) => setEditDescription(event.target.value)}
              value={editDescription}
            />
          </Form.Item>
          <Form.Item label={t('skills.instructions')} required>
            <TextArea
              autoSize={{ maxRows: 18, minRows: 10 }}
              onChange={(event) => setEditInstructions(event.target.value)}
              value={editInstructions}
            />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        centered
        footer={null}
        onCancel={() => setSourceModalOpen(false)}
        open={sourceModalOpen}
        title={t('skills.install')}
      >
        <Flexbox gap={16}>
          <Segmented
            block
            onChange={(value) => setInstallMode(value as 'file' | 'url')}
            options={[
              { icon: <FileUp size={16} />, label: t('skills.installModes.file'), value: 'file' },
              { icon: <Link2 size={16} />, label: t('skills.installModes.url'), value: 'url' },
            ]}
            value={installMode}
          />
          {installMode === 'file' ? (
            <Upload.Dragger
              accept=".skill"
              beforeUpload={installFromFile}
              disabled={installing}
              maxCount={1}
              showUploadList={false}
            >
              <Center gap={8} paddingBlock={24}>
                <FileUp size={28} />
                <span>{t('skills.uploadSkill')}</span>
              </Center>
            </Upload.Dragger>
          ) : (
            <Form layout="vertical">
              <Form.Item label={t('skills.source')}>
                <Input
                  onChange={(event) => setSource(event.target.value)}
                  placeholder="https://.../SKILL.md"
                  value={source}
                />
              </Form.Item>
              <Button
                block
                disabled={!source.trim()}
                loading={installing}
                onClick={installFromSource}
                type="primary"
              >
                {t('skills.install')}
              </Button>
            </Form>
          )}
        </Flexbox>
      </Modal>
    </Flexbox>
  );
});

export default SkillsManagement;
