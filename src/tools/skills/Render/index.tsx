'use client';

import { BuiltinRenderProps } from '@lobechat/types';
import { Typography } from 'antd';
import { Sparkles } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Flexbox } from 'react-layout-kit';

import type { SkillProposal } from '@/services/skill/proposal';

import { SkillProposalCard } from './SkillProposalCard';

interface SkillLoaderContent {
  baseHash?: unknown;
  contentHash?: unknown;
  error?: unknown;
  identifier?: unknown;
  name?: unknown;
  proposalHash?: unknown;
  status?: unknown;
}

const SkillLoaderRender = memo<BuiltinRenderProps<SkillLoaderContent>>(
  ({ args, content, messageId }) => {
    const { t } = useTranslation('tool');
    if (
      content?.status === 'pending' &&
      typeof content.proposalHash === 'string' &&
      typeof content.identifier === 'string'
    ) {
      return (
        <SkillProposalCard
          args={args}
          key={content.proposalHash}
          messageId={messageId}
          proposal={content as SkillProposal}
        />
      );
    }
    if (content?.status === 'approved' || content?.status === 'rejected') {
      return (
        <Typography.Text>
          {t(`skillLoader.${content.status}`, { name: String(content.identifier) })}
        </Typography.Text>
      );
    }
    if (typeof content?.error === 'string')
      return <Typography.Text type="danger">{content.error}</Typography.Text>;
    const isLoadedMarker =
      content &&
      typeof content.contentHash === 'string' &&
      typeof content.identifier === 'string' &&
      typeof content.name === 'string' &&
      content.status === 'loaded';

    if (!isLoadedMarker) return null;

    return (
      <Flexbox align={'center'} gap={6} horizontal>
        <Sparkles aria-hidden size={14} />
        <Typography.Text style={{ fontSize: 12 }} type={'secondary'}>
          {t('skillLoader.loaded', { name: content.name })}
        </Typography.Text>
      </Flexbox>
    );
  },
);

SkillLoaderRender.displayName = 'SkillLoaderRender';

export default SkillLoaderRender;
