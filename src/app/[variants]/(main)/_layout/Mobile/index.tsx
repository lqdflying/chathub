'use client';

import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import React, { PropsWithChildren, memo, useEffect, useState } from 'react';

import { withSuspense } from '@/components/withSuspense';
import { useShowMobileWorkspace } from '@/hooks/useShowMobileWorkspace';
import { featureFlagsSelectors, useServerConfigStore } from '@/store/serverConfig';

import NavBar from './NavBar';

const CloudBanner = dynamic(() => import('@/features/AlertBanner/CloudBanner'));
const MOBILE_NAV_ROUTES = new Set([
  '/artifacts',
  '/chat',
  '/image',
  '/discover',
  '/discover/assistant',
  '/discover/mcp',
  '/discover/plugin',
  '/discover/model',
  '/discover/provider',
  '/me',
]);
const MOBILE_NAV_ROUTE_PREFIXES = ['/knowledge', '/sandbox', '/search', '/tools'];

export const isMobileNavRoute = (pathname: string) =>
  MOBILE_NAV_ROUTES.has(pathname) ||
  MOBILE_NAV_ROUTE_PREFIXES.some(
    (routePrefix) => pathname === routePrefix || pathname.startsWith(`${routePrefix}/`),
  );

const Layout = memo(({ children }: PropsWithChildren) => {
  const showMobileWorkspace = useShowMobileWorkspace();
  const pathname = usePathname();
  const [mounted, setMounted] = useState(false);
  const showNav = mounted && !showMobileWorkspace && isMobileNavRoute(pathname);

  // Middleware rewrites the server pathname. Only the browser knows the public route.
  useEffect(() => {
    setMounted(true);
  }, []);

  const { showCloudPromotion } = useServerConfigStore(featureFlagsSelectors);

  return (
    <>
      {showCloudPromotion && <CloudBanner mobile />}
      {children}
      {showNav && <NavBar />}
    </>
  );
});

Layout.displayName = 'MobileMainLayout';

export default withSuspense(Layout);
