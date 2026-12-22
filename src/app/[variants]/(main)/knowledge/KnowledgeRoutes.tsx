'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import React, { memo, useEffect } from 'react';

import Workspace from '@/features/KnowledgeWorkspace';

const KnowledgeRoutes = memo(({ mobile = false }: { mobile?: boolean }) => {
  const pathname = usePathname();
  const router = useRouter();
  const query = useSearchParams();
  const notebook = pathname.match(/^\/knowledge\/notebooks\/([^/]+)$/);
  const page = pathname.match(/^\/knowledge\/pages\/([^/]+)$/);
  const retired =
    !notebook &&
    !page &&
    (pathname !== '/knowledge' || ['file', 'files', 'category'].some((key) => query.has(key)));

  useEffect(() => {
    if (retired) router.replace('/knowledge');
  }, [retired, router]);

  return <Workspace id={page?.[1]} mobile={mobile} notebookId={notebook?.[1]} />;
});

KnowledgeRoutes.displayName = 'KnowledgeRoutes';

export default KnowledgeRoutes;
