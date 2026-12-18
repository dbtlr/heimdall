import { afterAll, beforeAll, expect, mock, test } from 'bun:test';

import { NOW, push, report, startHub, timeline } from '@heimdall/hub/testing';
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
    loader: async (): Promise<RootData> => {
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

test('unpaired history keeps its address on both layouts', async () => {
  await using _h = await withFailedBackup();
  const { desktop, phone } = layouts(html(await routerAt('/?unpaired=true')));
  expect(desktop).toContain('Unpaired, history kept');
  expect(phone).toContain('Unpaired, history kept');
});
