import { afterAll, beforeAll, expect, mock, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';

import { settle, show, useDocument } from '../components/ui/test-dom.ts';
import { keepReadings, keepReadingsOf } from '../lib/kept-readings.ts';
import { ROUTER_OPTIONS } from '../router-options.tsx';
import { getFleetGlance } from '../server/fleet-overview-fn.ts';
import { getHubVersion } from '../server/hub-status-fn.ts';
import { getServiceAttentionCount } from '../server/services-fn.ts';

useDocument();

// Which of the server's reads fail, as they do in a database outage or when
// the layout's fleet read alone hits the statement timeout.
const down = { layout: false, page: false };
const answer =
  <T,>(value: T, reader: keyof typeof down = 'layout') =>
  async () => {
    if (down[reader]) {
      throw new Error('canceling statement due to statement timeout');
    }
    return value;
  };

beforeAll(async () => {
  await mock.module('../server/services-fn.ts', () => ({
    getServiceAttentionCount: answer(2),
  }));
  await mock.module('../server/hub-status-fn.ts', () => ({ getHubVersion: answer('0.18.0') }));
  await mock.module('../server/fleet-overview-fn.ts', () => ({
    getFleetGlance: answer({ attention: [], lanes: [] }),
  }));
});

afterAll(async () => {
  await mock.module('../server/services-fn.ts', () => ({ getServiceAttentionCount }));
  await mock.module('../server/hub-status-fn.ts', () => ({ getHubVersion }));
  await mock.module('../server/fleet-overview-fn.ts', () => ({ getFleetGlance }));
});

// The dashboard's layout, its loader and when it reloads included, around a
// System's page whose read fails while `down.page` is set, loaded at `path`
// and drawn.
const layoutAt = async (path: string) => {
  const { Route } = await import('./__root.tsx');
  const { component, loader, shouldReload } = Route.options;
  if (component === undefined || loader === undefined || shouldReload === undefined) {
    throw new Error('The root route lost an option this test mounts.');
  }
  const root = createRootRoute({ component, loader, shouldReload });
  const system = createRoute({
    component: () => {
      const { name } = system.useLoaderData();
      return <main>{`${String(name)} readings`}</main>;
    },
    getParentRoute: () => root,
    loader: keepReadings(({ params }: { params: { name: string } }) => answer(params, 'page')()),
    path: '/hosts/$name',
  });
  const router = createRouter({
    ...ROUTER_OPTIONS,
    history: createMemoryHistory({ initialEntries: [path] }),
    isServer: false,
    routeTree: root.addChildren([system]),
  });
  keepReadingsOf(router);
  await router.load();
  const page = show(<RouterProvider router={router} />);
  await settle();
  const refresh = async () => {
    await router.invalidate();
    await settle();
  };
  const go = async (href: string) => {
    await router.navigate({ href });
    await settle();
  };
  // Opens `href` while a refresh is still reading, so the layout reads again
  // for the new address.
  const goDuringRefresh = async (href: string) => {
    const refreshing = router.invalidate();
    await router.navigate({ href });
    await refreshing;
    await settle();
  };
  return { go, goDuringRefresh, page, refresh };
};

// The failures a router records outlive it, by match, so each test opens its own
// System, and the first load runs before any refresh fails.
test('a first load whose layout reads fail leaves the counts out and keeps the layout up', async () => {
  down.layout = true;
  const { page } = await layoutAt('/hosts/laptop-1');
  down.layout = false;

  expect(page.querySelector('nav')).not.toBeNull();
  expect(page.textContent).not.toContain('Services down');
  expect(page.textContent).not.toContain('Couldn’t refresh this page');
});

test('a refresh whose layout reads fail, while the page’s succeed, keeps the Services badge and dates it', async () => {
  const { page, refresh } = await layoutAt('/hosts/server-1');
  expect(page.textContent).toContain('2 Services down');
  down.layout = true;

  await refresh();
  down.layout = false;

  expect(page.textContent).toContain('2 Services down');
  expect(page.textContent).toContain('Couldn’t refresh this page');
  expect(page.textContent).toMatch(/Last updated at \d\d:\d\d/u);
});

test('opening another System during an outage fails that page inside the layout, not the layout', async () => {
  const { go, page } = await layoutAt('/hosts/workstation-1');
  Object.assign(down, { layout: true, page: true });

  await go('/hosts/gateway-1');
  Object.assign(down, { layout: false, page: false });

  expect(page.querySelector('nav')).not.toBeNull();
  expect(page.textContent).toContain('2 Services down');
  expect(page.textContent).toContain('Couldn’t load this page');
  expect(page.textContent).not.toContain('workstation-1 readings');
});

test('opening another System as a refresh fails keeps the layout and its badge up', async () => {
  const { goDuringRefresh, page } = await layoutAt('/hosts/build-2');
  Object.assign(down, { layout: true, page: true });

  await goDuringRefresh('/hosts/gateway-1');
  Object.assign(down, { layout: false, page: false });

  expect(page.querySelector('nav')).not.toBeNull();
  expect(page.textContent).toContain('2 Services down');
  expect(page.textContent).toContain('Couldn’t load this page');
});

test('a page opened once a failed refresh’s outage ends reads the layout again and drops the line', async () => {
  const { go, page, refresh } = await layoutAt('/hosts/backup-1');
  Object.assign(down, { layout: true, page: true });
  await refresh();
  expect(page.textContent).toContain('Couldn’t refresh this page');
  Object.assign(down, { layout: false, page: false });

  await go('/hosts/media-1');

  expect(page.textContent).toContain('media-1 readings');
  expect(page.textContent).not.toContain('Couldn’t refresh this page');
});

test('on a Hub settings address the footer’s Hub status link is not the current page', async () => {
  const { page } = await layoutAt('/hub/settings/limits');
  const hub = page.querySelector('footer a[href="/hub"]');
  expect(hub).not.toBeNull();
  expect(hub?.getAttribute('aria-current')).toBeNull();
});
