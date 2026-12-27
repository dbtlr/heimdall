import interLatin from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url';
import {
  createRootRoute,
  HeadContent,
  Link,
  Outlet,
  rootRouteId,
  Scripts,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { AppNavigation, ServiceAttentionCount } from '../components/app-navigation.tsx';
import { AppearanceScript, AppearanceWatcher } from '../components/appearance.tsx';
import { AutoRefresh } from '../components/auto-refresh.tsx';
import { NavigationProgress } from '../components/navigation-progress.tsx';
import { OperatorProvider, OperatorScript } from '../components/operator.tsx';
import { RefreshNotice } from '../components/page-states.tsx';
import { NoticeRegion } from '../components/patterns/notice.tsx';
import { TopBar } from '../components/top-bar.tsx';
import { UpdateWatcher } from '../components/update-notice.tsx';
import { fleetSummary } from '../lib/fleet.ts';
import { keepReadings, readingsKept } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { pageHead } from '../lib/page-title.ts';
import type { TitledMatch } from '../lib/page-title.ts';
import { getFleetGlance } from '../server/fleet-overview-fn.ts';
import { getHubVersion } from '../server/hub-status-fn.ts';
import { getJumpIndex } from '../server/jump-index-fn.ts';
import { getServiceAttentionCount } from '../server/services-fn.ts';
import { DASHBOARD_VERSION } from '../version.ts';

import appCss from '../styles.css?url';

// The layout's readings, read with every page at every width: the top bar's
// verdict, the count of Services down beside Services, and the footer's Hub
// version. A first load whose read fails leaves that reading out rather than
// failing every page: a failed root read would replace the whole layout, its
// navigation and refresh included, with an error. A refresh whose read fails
// keeps what the layout shows, and the refresh line dates it; see keepReadings.
const readLayout = keepReadings(async ({ cause }: { cause: string }) => {
  const read = async <T,>(reading: Promise<T>) => {
    if (cause === 'stay') {
      return reading;
    }
    try {
      return await reading;
    } catch {
      return undefined;
    }
  };
  const [count, glance, hubVersion] = await Promise.all([
    read(getServiceAttentionCount()),
    read(getFleetGlance({ data: { unpaired: false } })),
    read(getHubVersion()),
  ]);
  return { count, fleet: glance && fleetSummary(glance), hubVersion };
});

export const Route = createRootRoute({
  component: Root,
  head: ({ match }: { match: TitledMatch }) => ({
    // The icons are files in public/ at fixed paths: mobile Safari showed no
    // icon for an SVG inlined in the page, and wants the PNG apple-touch-icon.
    links: [
      {
        as: 'font',
        crossOrigin: 'anonymous',
        href: interLatin,
        rel: 'preload',
        type: 'font/woff2',
      },
      { href: appCss, rel: 'stylesheet' },
      { href: '/favicon.ico', rel: 'icon', sizes: '16x16 32x32' },
      { href: '/favicon.svg', rel: 'icon', type: 'image/svg+xml' },
      { href: '/apple-touch-icon.png', rel: 'apple-touch-icon' },
      // Names the app, its icons, and its standalone display for a home screen.
      { href: '/manifest.webmanifest', rel: 'manifest' },
    ],
    meta: [
      // oxlint-disable-next-line unicorn/text-encoding-identifier-case -- HTML wants the name "utf-8".
      { charSet: 'utf-8' },
      { content: 'width=device-width, initial-scale=1, viewport-fit=cover', name: 'viewport' },
      ...pageHead(match).meta,
      { content: 'Heimdall', name: 'apple-mobile-web-app-title' },
    ],
  }),
  // Typed by the router's own loader context, which a test's stand-in layout shares.
  loader: (load) => readLayout(load),
  shellComponent: ({ children }: { children: ReactNode }) => (
    // The server renders Dusk, which a page without JavaScript keeps. The
    // appearance script resolves this device's choice, System by default, and
    // may swap the class before the body paints, so hydration leaves it alone.
    <html
      className="dark max-lg:[--tab-space:calc(4.5rem+env(safe-area-inset-bottom))] max-lg:scroll-pb-(--tab-space)"
      lang="en"
      suppressHydrationWarning
    >
      <head>
        <AppearanceScript />
        <OperatorScript />
        <HeadContent />
      </head>
      <body className="max-lg:pb-(--tab-space) pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
        {/* Safari samples a real fixed element's opaque background for its status bar.
            Touch and narrow layouts need 6px even when the top safe area is zero. */}
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-x-0 top-0 z-30 h-[max(6px,env(safe-area-inset-top))] bg-bar sm:pointer-fine:h-[env(safe-area-inset-top)]"
        />
        {/* The update watcher sits in the shell, outside the root route, so it keeps
            watching while any route, the root included, shows an error. */}
        <AppearanceWatcher />
        <OperatorProvider>
          <UpdateWatcher>{children}</UpdateWatcher>
        </OperatorProvider>
        <NoticeRegion />
        <Scripts />
      </body>
    </html>
  ),
  // Opening a page leaves the layout's readings as they are, unless they are
  // kept from a failed refresh: then it reads them again, so a page opened
  // after the outage ends drops the refresh line. Otherwise the router decides.
  shouldReload: () => readingsKept(rootRouteId) || undefined,
});

// The layout.
function Root() {
  const { count, fleet, hubVersion } = Route.useLoaderData();
  return (
    <ServiceAttentionCount value={count ?? 0}>
      <AutoRefresh />
      <TopBar fleet={fleet} hubVersion={hubVersion} loadJumpIndex={() => getJumpIndex()} />
      <NavigationProgress>
        <RefreshNotice />
        <Outlet />
      </NavigationProgress>
      <footer
        className={`${contentFrame('wide')} hidden py-6 text-sm text-muted-foreground lg:block`}
      >
        <Link activeOptions={{ exact: true }} className="hover:text-foreground" to="/hub">
          Heimdall dashboard v{DASHBOARD_VERSION} · Hub{' '}
          {hubVersion === undefined ? 'version unknown' : `v${hubVersion}`} ·{' '}
          <span className="text-link">Hub status</span>
        </Link>
        {' · '}
        <Link
          to="/doctor"
          className="text-link hover:underline aria-[current=page]:font-semibold aria-[current=page]:text-foreground"
        >
          Doctor
        </Link>
      </footer>
      <AppNavigation />
    </ServiceAttentionCount>
  );
}
