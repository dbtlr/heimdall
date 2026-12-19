import { afterAll, beforeAll, expect, mock, test } from 'bun:test';

import { NOW, push, report, startHub, timeline, unpair } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import type { SQL } from 'bun';
import { renderToStaticMarkup } from 'react-dom/server';

import { fleetSearch } from '../lib/fleet-search.ts';
import { keepReadingsOf } from '../lib/kept-readings.ts';
import { getFleetBoard } from '../server/fleet-board-fn.ts';
import { readFleetBoard } from '../server/fleet-board.ts';
import type { FleetInput } from '../server/fleet-board.ts';
import { getHome } from '../server/home-fn.ts';
import { readHome } from '../server/home.ts';
import type { Route as AppRoot } from './__root.tsx';

type RootData = (typeof AppRoot)['types']['loaderData'];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// The database the page's server functions read: each test's own Hub.
let database: SQL | undefined;
const hubDatabase = () => {
  if (database === undefined) {
    throw new Error('No test Hub');
  }
  return database;
};

beforeAll(async () => {
  await mock.module('../server/home-fn.ts', () => ({
    getHome: ({ data }: { data: { timeZone?: string; unpaired: boolean } }) =>
      readHome(hubDatabase(), { ...data, now: NOW }),
  }));
  await mock.module('../server/fleet-board-fn.ts', () => ({
    getFleetBoard: ({ data }: { data: Omit<FleetInput, 'now'> }) =>
      readFleetBoard(hubDatabase(), { ...data, now: NOW }),
  }));
});

afterAll(async () => {
  await mock.module('../server/home-fn.ts', () => ({ getHome }));
  await mock.module('../server/fleet-board-fn.ts', () => ({ getFleetBoard }));
});

// The landing route, loader included, under a bare root, beside the pages
// its links lead to.
const routerAt = async (...path: [string, ...string[]]) => {
  const { Route } = await import('./index.tsx');
  const root = createRootRoute({
    component: Outlet,
    loader: async (_load): Promise<RootData> => {
      await Promise.resolve();
      return { count: 0, fleet: undefined, hubVersion: undefined };
    },
  });
  const { component, loader, loaderDeps, validateSearch } = Route.options;
  if (
    component === undefined ||
    loader === undefined ||
    loaderDeps === undefined ||
    validateSearch === undefined
  ) {
    throw new Error('The landing route lost an option this test mounts.');
  }
  const landing = createRoute({
    component,
    getParentRoute: () => root,
    loader,
    loaderDeps,
    path: '/',
    validateSearch,
  });
  const others = [
    '/activity',
    '/agents',
    '/hub',
    '/jobs',
    '/projects/$name',
    '/systems/$name',
    '/systems/$name/conditions/$id',
    '/systems/$name/services/$service',
  ].map((other) =>
    createRoute({ component: () => <p>Elsewhere</p>, getParentRoute: () => root, path: other }),
  );
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: path, initialIndex: path.length - 1 }),
    routeTree: root.addChildren([landing, ...others]),
  });
  await router.load();
  return router;
};

const html = (router: Awaited<ReturnType<typeof routerAt>>) =>
  renderToStaticMarkup(<RouterProvider router={router} />);

// The phone briefing and the Fleet board, as the page's two layouts hold them.
const layouts = (markup: string) => {
  const desktopAt = markup.indexOf('<div class="hidden lg:block">');
  const phoneAt = markup.indexOf('<div class="lg:hidden">');
  expect(phoneAt).toBeGreaterThanOrEqual(0);
  expect(desktopAt).toBeGreaterThan(phoneAt);
  return { desktop: markup.slice(desktopAt), phone: markup.slice(phoneAt, desktopAt) };
};

const runAt = (exitStatus: number, ago: number) =>
  JSON.stringify({
    exitStatus,
    finished: new Date(NOW - ago).toISOString(),
    started: new Date(NOW - ago - MINUTE).toISOString(),
  });

// server-1 reporting with one Service up and a backup whose latest run failed.
const withFailedBackup = async () => {
  const h = await startHub();
  h.clock.now = NOW;
  const heard = await push(
    h.hub,
    {
      ...report('server-1', [NOW]),
      checks: {
        services: [
          { check: 'supervisor', detail: 'x', service: 'web', since: NOW - HOUR, state: 'up' },
        ],
      },
      records: {
        records: [
          {
            kind: 'service',
            name: 'web',
            record: { name: 'web', supervisor: 'systemd', unit: 'web.service' },
          },
        ],
        unreadable: [],
      },
    },
    { token: 'server-token' },
  );
  expect(heard.status).toBe(200);
  const job = JSON.stringify({
    name: 'backup',
    schedule: [{ hour: 3, minute: 0 }],
    scheduler: 'cron',
  });
  await h.db.sql`
    INSERT INTO mirrored_records (system, kind, name, record)
    VALUES ('server-1', 'job', 'backup', ${job}::text::jsonb)
  `;
  await h.db.sql`
    INSERT INTO run_sets (system, sent_at, received_at)
    VALUES ('server-1', ${new Date(NOW)}, ${new Date(NOW)}) ON CONFLICT DO NOTHING
  `;
  await h.db.sql`
    INSERT INTO mirrored_runs (system, job, latest_run, latest_success)
    VALUES ('server-1', 'backup', ${runAt(1, HOUR)}::text::jsonb, ${runAt(0, 26 * HOUR)}::text::jsonb)
    ON CONFLICT (system, job) DO UPDATE SET latest_run = excluded.latest_run, latest_success = excluded.latest_success
  `;
  await timeline(NOW).addCondition(h.db.sql, {
    kind: 'job_failing',
    raisedAt: -3600,
    subject: 'backup',
    system: 'server-1',
  });
  database = h.db.sql;
  return h;
};

// The backup's retry passes, and the Hub clears Job failing.
const retryPasses = async (h: Hub) => {
  await h.db.sql`
    UPDATE mirrored_runs SET latest_run = ${runAt(0, MINUTE)}::text::jsonb,
      latest_success = ${runAt(0, MINUTE)}::text::jsonb
    WHERE system = 'server-1' AND job = 'backup'
  `;
  await h.db
    .sql`UPDATE conditions SET cleared_at = ${new Date(NOW - MINUTE)} WHERE kind = 'job_failing'`;
};

test('a failure counts the same on both layouts, leads to its runs, and after a retry and Back the page reads clear in the view it kept', async () => {
  await using h = await withFailedBackup();
  const router = await routerAt('/?exceptions=all');
  const failed = layouts(html(router));
  expect(failed.desktop).toContain('>Fleet</h1>');
  expect(failed.desktop).toContain('1 of 1 job failing');
  expect(failed.desktop).toMatch(
    /href="\/jobs\?job=backup&amp;system=server-1"[^>]*>[\s\S]*?Job failing backup on server-1[\s\S]*?View runs/u,
  );
  expect(failed.phone).toContain('>Home</h1>');
  expect(failed.phone).toContain('Job failing on server-1.');
  expect(failed.phone).toContain('href="/jobs?job=backup&amp;system=server-1"');

  // Opened View runs from there, the retry passes, then Back.
  const runs = await routerAt('/?exceptions=all', '/jobs?job=backup&system=server-1');
  expect(runs.state.location.pathname).toBe('/jobs');
  await retryPasses(h);
  runs.history.back();
  await runs.load();
  expect(runs.state.location.pathname).toBe('/');
  expect(runs.state.location.search).toMatchObject({ exceptions: 'all' });
  const cleared = layouts(html(runs));
  expect(cleared.desktop).toContain('1 of 1 job passed');
  expect(cleared.desktop).not.toContain('fleet-exceptions');
  expect(cleared.desktop).toMatch(/href="\/jobs\?job=backup&amp;system=server-1"[\s\S]*?Passed/u);
  expect(cleared.phone).toContain('Everything is healthy.');
});

test('crossing 1024 px while reads fail fails the layout never read, rather than showing it empty', async () => {
  await using _h = await withFailedBackup();
  for (const [from, to] of [
    [false, true],
    [true, false],
  ] as const) {
    let desktop = from;
    Object.defineProperty(globalThis, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: desktop }),
    });
    try {
      // oxlint-disable-next-line no-await-in-loop -- each width's page reads in turn.
      const router = await routerAt('/');
      keepReadingsOf(router);
      const outageFrom = database;
      database = undefined;
      desktop = to;

      // oxlint-disable-next-line no-await-in-loop -- as above.
      await router.invalidate({ filter: (match) => match.routeId === '/' });

      expect(router.state.matches.find((match) => match.routeId === '/')?.status).toBe('error');
      database = outageFrom;
    } finally {
      Reflect.deleteProperty(globalThis, 'matchMedia');
    }
  }
});

test('unpaired history keeps its address on both layouts', async () => {
  await using _h = await withFailedBackup();
  const { desktop, phone } = layouts(html(await routerAt('/?unpaired=true')));
  expect(desktop).toContain('Unpaired, history kept');
  expect(phone).toContain('Unpaired, history kept');
});

// A Hub whose alert delivery has failed for two hours, with the two paired
// Systems yet to report, both unpaired, or both unpaired after server-1
// reported, which leaves its history.
const deliveryFailingWith = async (fleet: 'history' | 'setup' | 'waiting') => {
  const h = await startHub();
  h.clock.now = NOW;
  if (fleet === 'history') {
    expect(
      (await push(h.hub, report('server-1', [NOW - MINUTE]), { token: 'server-token' })).status,
    ).toBe(200);
  }
  if (fleet !== 'waiting') {
    await unpair(h.db.sql, 'server-1');
    await unpair(h.db.sql, 'laptop-1');
  }
  await h.db.sql`UPDATE delivery_status SET failing_since = ${new Date(NOW - 2 * HOUR)}`;
  database = h.db.sql;
  return h;
};

for (const [fleet, scene] of [
  ['setup', 'Welcome to Heimdall'],
  ['history', 'No Systems paired'],
  ['waiting', 'Waiting for the first Report'],
] as const) {
  test(`the ${fleet} scene keeps failing alert delivery in a plain line on both layouts`, async () => {
    await using _h = await deliveryFailingWith(fleet);
    const { desktop, phone } = layouts(html(await routerAt('/')));
    for (const page of [desktop, phone]) {
      expect(page).toContain(scene);
      // The time and its words fill in in the browser, which knows the zone.
      expect(page).toMatch(/fill-status-serious[\s\S]*?href="\/hub"[^>]*>View Hub status/u);
    }
  });
}

// What Trends draws on the desktop layout: its lanes, pin lines and stretches,
// and whether the Systems table shows instead.
const drawn = (markup: string) => {
  const { desktop } = layouts(markup);
  return {
    lanes: [...desktop.matchAll(/data-trend-lane="([^"]+)"/gu)].map(([, name]) => name),
    pins: [...desktop.matchAll(/data-pin-line[^>]*style="([^"]*)"/gu)].map(([, style]) => style),
    stretches: [...desktop.matchAll(/data-stretch="[^"]*"[^>]*style="([^"]*)"/gu)].map(
      ([, style]) => style?.replace(/background-color:[^;]*;?/u, '').replace(/;$/u, ''),
    ),
    table: desktop.includes('<table'),
  };
};

test('Trends keeps its view and pin through detail, Back and a refresh, ignores a pin off its six hours, and an unknown view opens Systems', async () => {
  await using h = await withFailedBackup();
  // A Session that began before the six hours and ran into them.
  const minutes = Array.from({ length: 41 }, (_, index) => (-380 + index) * 60);
  await timeline(NOW).addSession(h.db.sql, {
    id: 'crossing',
    requests: minutes,
    system: 'server-1',
  });
  const pinAt = NOW - 3 * HOUR;
  const trends = `/?view=trends&pin=${String(pinAt)}&pinOn=server-1`;

  // Opened server-1 from Trends, then Back.
  const router = await routerAt(trends, '/systems/server-1');
  router.history.back();
  await router.load();
  expect(router.state.location.search).toMatchObject({
    pin: pinAt,
    pinOn: 'server-1',
    view: 'trends',
  });
  const expected = {
    lanes: ['laptop-1', 'server-1'],
    pins: ['left:50%', 'left:50%'],
    stretches: [`left:0%;width:${String((20 / 360) * 100)}%`],
    table: false,
  };
  expect(drawn(html(router))).toEqual(expected);

  // A refresh reads the board again in the same view, with the same pin.
  await router.invalidate();
  expect(drawn(html(router))).toEqual(expected);

  const stale = await routerAt(`/?view=trends&pin=${String(NOW - 7 * HOUR)}`);
  expect(drawn(html(stale)).pins).toEqual([]);

  // An unknown view opens the Systems rows, and only Trends keeps a pin.
  expect(fleetSearch({ pin: pinAt, view: 'timeline' })).toMatchObject({
    pin: undefined,
    view: undefined,
  });
  expect(fleetSearch({ pin: String(pinAt), pinOn: 'server-1', view: 'trends' })).toMatchObject({
    pin: pinAt,
    pinOn: 'server-1',
    view: 'trends',
  });
});
