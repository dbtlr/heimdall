import { expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { renderToStaticMarkup } from 'react-dom/server';

import { NavigationProgress } from '../components/navigation-progress.tsx';
import { control } from '../components/routed-dom.tsx';
import { settle, show, useDocument } from '../components/ui/test-dom.ts';
import { names } from '../lib/doctor.ts';
import { DAY_MS } from '../server/scale-types.ts';
import type { ScaleRead, ScaleReading, Statistic } from '../server/scale-types.ts';
import { Route as DoctorRoute } from './doctor.tsx';

useDocument();

const DAY = Date.UTC(2026, 11, 11);

const reading = (statistic: Statistic): ScaleReading => ({
  alertLimit: null,
  changedFrom: null,
  day: DAY,
  level: 'unevaluated',
  levelObservedAt: null,
  levelSince: null,
  observedAt: DAY + DAY_MS,
  quality: 'complete',
  statistic,
  unit: 'sessions',
  value: 120,
  warningLimit: null,
});

const DATA: ScaleRead = {
  confirmed: undefined,
  from: DAY - 6 * DAY_MS,
  history: [reading('max_requests'), reading('sessions')],
  latest: [reading('max_requests'), reading('sessions'), reading('requests')],
  to: DAY,
};

// The Doctor page at `url`, reading DATA instead of the Hub.
const routerAt = async (url: string) => {
  const { component, validateSearch } = DoctorRoute.options;
  if (component === undefined) {
    throw new Error('The Doctor route lost its component.');
  }
  const root = createRootRoute({
    component: () => (
      <NavigationProgress>
        <Outlet />
      </NavigationProgress>
    ),
  });
  const doctor = createRoute({
    component,
    getParentRoute: () => root,
    loader: () => DATA,
    path: '/doctor',
    validateSearch,
  });
  const more = createRoute({ getParentRoute: () => root, path: '/more' });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [url] }),
    routeTree: root.addChildren([doctor, more]),
  });
  await router.load();
  return router;
};

const renderDoctor = async (url: string) =>
  renderToStaticMarkup(<RouterProvider router={await routerAt(url)} />);

test('leaving a measurement returns to its row in the list, in the same range', async () => {
  const opened = await renderDoctor('/doctor?range=7d&statistic=sessions');
  const back = /<a[^>]*>‹ All measurements/u.exec(opened)?.[0] ?? '';
  expect(back).toContain('href="/doctor?range=7d#measurement-sessions"');
  expect(back).not.toContain('aria-current');
});

test('the list gives each measurement’s row the anchor its way back names as the place to return to', async () => {
  // The overview's full address: the memory router renders no page while it
  // would first add the default statistic to a bare one.
  const list = await renderDoctor('/doctor?range=7d&statistic=max_requests');
  expect(list).toMatch(
    /<a[^>]*href="\/doctor\?range=7d&amp;statistic=sessions"[^>]*id="measurement-sessions"|<a[^>]*id="measurement-sessions"[^>]*href="\/doctor\?range=7d&amp;statistic=sessions"/u,
  );
});

// The row that opens a measurement, drawn again each time the list shows.
const row = (statistic: Statistic = 'sessions') => {
  const link = document.querySelector<HTMLElement>(`#measurement-${statistic}`);
  if (link === null) {
    throw new Error(`The list has no row for ${statistic}.`);
  }
  return link;
};

const follow = async (link: HTMLElement) => {
  link.focus();
  link.click();
  await settle();
};

test('opening a measurement focuses its heading, and both ways back focus its row', async () => {
  const router = await routerAt('/doctor?range=7d&statistic=max_requests');
  show(<RouterProvider router={router} />);
  await settle();

  await follow(row());
  expect(document.activeElement?.tagName).toBe('H2');
  expect(document.activeElement?.textContent).toBe(names.sessions);

  await follow(control('‹ All measurements'));
  expect(document.activeElement === row()).toBe(true);

  await follow(row());
  control('‹ All measurements').focus();
  router.history.back();
  await settle();
  expect(document.activeElement === row()).toBe(true);
});

test('Back alone focuses the row each time a measurement is opened, with no anchor to name it', async () => {
  const router = await routerAt('/doctor?range=7d&statistic=max_requests');
  show(<RouterProvider router={router} />);
  await settle();
  const visit = async () => {
    await follow(row());
    router.history.back();
    await settle();
    return document.activeElement === row();
  };

  expect(await visit()).toBe(true);
  expect(await visit()).toBe(true);
});

test('Back focuses the row of the measurement it leaves, not of one opened before or after', async () => {
  const router = await routerAt('/doctor?range=7d&statistic=max_requests');
  show(<RouterProvider router={router} />);
  await settle();
  const back = async () => {
    router.history.back();
    await settle();
  };

  await follow(row('sessions'));
  // Leaves the row's anchor in the address of the list.
  await follow(control('‹ All measurements'));
  await follow(row('requests'));
  await back();
  expect(document.activeElement === row('requests')).toBe(true);

  await back();
  await back();
  expect(document.activeElement === row('sessions')).toBe(true);
});
