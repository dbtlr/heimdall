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

import { DAY_MS } from '../server/scale-types.ts';
import type { ScaleRead, ScaleReading, Statistic } from '../server/scale-types.ts';
import { Route as DoctorRoute } from './doctor.tsx';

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
  latest: [reading('max_requests'), reading('sessions')],
  to: DAY,
};

// The Doctor page at `url`, reading DATA instead of the Hub.
const renderDoctor = async (url: string) => {
  const { component, validateSearch } = DoctorRoute.options;
  if (component === undefined) {
    throw new Error('The Doctor route lost its component.');
  }
  const root = createRootRoute({ component: Outlet });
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
  return renderToStaticMarkup(<RouterProvider router={router} />);
};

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
