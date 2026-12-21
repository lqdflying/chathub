'use client';

import { Button } from 'antd';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslation } from 'react-i18next';

import Navigation from '@/features/KnowledgeWorkspace/Navigation';

export default function FileMenu({ onSelect }: { onSelect?: () => void }) {
  const router = useRouter();
  const path = usePathname();
  const { t } = useTranslation('file');
  if (
    onSelect &&
    (path === '/knowledge' ||
      path.startsWith('/knowledge/pages/') ||
      path.startsWith('/knowledge/notebooks/'))
  )
    return <Navigation onSelect={onSelect} />;
  return (
    <Button
      onClick={() => {
        router.push('/knowledge');
        onSelect?.();
      }}
    >
      {t('workspace.notebooks')}
    </Button>
  );
}
