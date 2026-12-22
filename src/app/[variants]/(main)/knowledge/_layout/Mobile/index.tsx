'use client';

import { ActionIcon } from '@lobehub/ui';
import { ChatHeader } from '@lobehub/ui/mobile';
import { Drawer } from 'antd';
import { useTheme } from 'antd-style';
import { Menu as MenuIcon } from 'lucide-react';
import React, { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Flexbox } from 'react-layout-kit';

import MobileContentLayout from '@/components/server/MobileNavLayout';
import { MOBILE_HEADER_ICON_SIZE } from '@/const/layoutTokens';
import Navigation from '@/features/KnowledgeWorkspace/Navigation';

import RagProviderBanner from '../../components/RagProviderBanner';

interface KnowledgeMobileShellProps {
  children: React.ReactNode;
}

const KnowledgeMobileShell = memo<KnowledgeMobileShellProps>(({ children }) => {
  const { t } = useTranslation('file');
  const theme = useTheme();
  const [navigationOpen, setNavigationOpen] = useState(false);
  const navigationLabel = t('mobile.navigation');

  const closeDrawer = () => setNavigationOpen(false);

  return (
    <>
      <MobileContentLayout
        header={
          <ChatHeader
            center={<ChatHeader.Title title={t('workspace.notebooks')} />}
            left={
              <ActionIcon
                aria-controls="mobile-knowledge-navigation"
                aria-expanded={navigationOpen}
                aria-label={navigationLabel}
                icon={MenuIcon}
                onClick={() => setNavigationOpen(true)}
                size={MOBILE_HEADER_ICON_SIZE}
                title={navigationLabel}
              />
            }
            style={{ borderBlockEnd: `1px solid ${theme.colorBorderSecondary}` }}
          />
        }
        style={{ background: theme.colorBgContainerSecondary }}
        withNav
      >
        <Flexbox style={{ paddingBlock: 8 }}>
          <RagProviderBanner />
        </Flexbox>
        {children}
      </MobileContentLayout>
      <Drawer
        id="mobile-knowledge-navigation"
        onClose={closeDrawer}
        open={navigationOpen}
        placement="left"
        destroyOnHidden
        styles={{ body: { padding: 12 } }}
        title={t('title')}
        width={'min(320px, 86vw)'}
      >
        <Navigation onSelect={closeDrawer} />
      </Drawer>
    </>
  );
});

KnowledgeMobileShell.displayName = 'KnowledgeMobileShell';

export default KnowledgeMobileShell;
