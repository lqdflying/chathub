import type { SkillRecord } from '@lobechat/types';
import { Button, Typography, theme } from 'antd';
import { diffLines } from 'diff';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Flexbox } from 'react-layout-kit';

import { skillService } from '@/services/skill';
import { SkillProposal, skillArguments, skillProposalHash } from '@/services/skill/proposal';
import { useChatStore } from '@/store/chat';
import { useSkillStore } from '@/store/skill';

const Changes = ({ before, after }: { after: string; before?: string }) => {
  const { token } = theme.useToken();
  const changes =
    before && before !== after
      ? diffLines(before + '\n', after + '\n', { maxEditLength: 500 })
      : undefined;
  return (
    <pre
      style={{
        margin: 0,
        maxHeight: 320,
        overflow: 'auto',
        overflowWrap: 'anywhere',
        whiteSpace: 'pre-wrap',
      }}
    >
      {changes ? (
        changes.map(({ added, removed, value }, index) => (
          <span
            key={index}
            style={{
              background: added ? token.colorSuccessBg : removed ? token.colorErrorBg : undefined,
            }}
          >
            {value.replaceAll(/^(.+)$/gm, (line) => (added ? '+ ' : removed ? '- ' : '  ') + line)}
          </span>
        ))
      ) : before && before !== after ? (
        <>
          <del>{before}</del>
          {'\n'}
          <ins>{after}</ins>
        </>
      ) : (
        after
      )}
    </pre>
  );
};

export const SkillProposalCard = ({
  args,
  messageId,
  proposal,
}: {
  args: unknown;
  messageId: string;
  proposal: SkillProposal;
}) => {
  const { t } = useTranslation('tool');
  const { token } = theme.useToken();
  const { identifier, baseHash, proposalHash } = proposal;
  const [previous, setPrevious] = useState<SkillRecord>();
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState<'approved' | 'rejected'>();
  const parsed = skillArguments.safeParse(args);
  const draft =
    parsed.success &&
    parsed.data.name === identifier &&
    skillProposalHash(parsed.data, baseHash) === proposalHash
      ? parsed.data
      : undefined;
  useEffect(() => {
    if (!baseHash) return;
    let active = true;
    void skillService
      .getSkill(identifier)
      .then((record) => {
        if (!active) return;
        if (record?.contentHash === baseHash) setPrevious(record);
        else setStale(true);
      })
      .catch(() => {
        if (active) setStale(true);
      });
    return () => {
      active = false;
    };
  }, [baseHash, identifier]);

  const decide = async (approve: boolean) => {
    const { activeId: sessionId, activeTopicId: topicId } = useChatStore.getState();
    setSaving(true);
    setFailed(false);
    try {
      const result = await skillService.decideSkillProposal(messageId, proposalHash, approve);
      setStatus(approve ? 'approved' : 'rejected');
      useChatStore.getState().internal_dispatchMessage(
        {
          id: messageId,
          type: 'updateMessage',
          value: { content: JSON.stringify(result) },
        },
        { sessionId, topicId },
      );
      if (approve) void useSkillStore.getState().refreshSkills();
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  if (status)
    return <Typography.Text>{t(`skillLoader.${status}`, { name: identifier })}</Typography.Text>;
  const approveLabel = t(baseHash ? 'skillLoader.approveUpdate' : 'skillLoader.approveCreate');
  const invalid = !draft || stale;
  const waiting = !!baseHash && !previous;
  return (
    <Flexbox
      gap={10}
      style={{
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        padding: 16,
      }}
    >
      <Typography.Text strong>
        {t(baseHash ? 'skillLoader.update' : 'skillLoader.create', { name: identifier })}
      </Typography.Text>
      {invalid || failed ? (
        <Typography.Text type="danger">{t('skillLoader.conflict')}</Typography.Text>
      ) : null}
      {draft && !invalid && !waiting && (
        <>
          <Typography.Text type="secondary">{t('skillLoader.description')}</Typography.Text>
          <Changes
            after={draft.description ?? previous?.description ?? ''}
            before={previous?.description}
          />
          <Typography.Text type="secondary">{t('skillLoader.instructions')}</Typography.Text>
          <Changes
            after={draft.instructions ?? previous?.instructions ?? ''}
            before={previous?.instructions}
          />
          <Typography.Text type="secondary">
            {t(baseHash ? 'skillLoader.updateScope' : 'skillLoader.createScope')}
          </Typography.Text>
        </>
      )}
      <Flexbox gap={8} horizontal style={{ flexWrap: 'wrap' }}>
        <Button
          aria-label={approveLabel}
          disabled={invalid || waiting || saving}
          loading={waiting && !invalid}
          onClick={() => decide(true)}
          type="primary"
        >
          {approveLabel}
        </Button>
        <Button disabled={saving} onClick={() => decide(false)}>
          {t('skillLoader.reject')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
};
