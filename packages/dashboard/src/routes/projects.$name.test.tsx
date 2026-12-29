import { afterAll, beforeAll, expect, mock, test } from 'bun:test';

import { NOW, startHub, timeline } from '@heimdall/hub/testing';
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

import { useTimeZone } from '../lib/use-time-zone.ts';
import type { AgentsRange } from '../server/agents-overview-types.ts';
import { getProjectView } from '../server/project-view-fn.ts';
import { readProjectPage } from '../server/project-view.ts';
import type { Route as AppRoot } from './__root.tsx';

type RootData = (typeof AppRoot)['types']['loaderData'];

// The database the page's server function reads: each test's own Hub.
let database: SQL | undefined;

beforeAll(async () => {
  await mock.module('../server/project-view-fn.ts', () => ({
    getProjectView: ({
      data,
    }: {
      data: { name: string; range: AgentsRange; timeZone: string };
    }) => {
      if (database === undefined) {
        throw new Error('No test Hub');
      }
      return readProjectPage(database, { ...data, now: NOW });
    },
  }));
  // The browser's zone, which a server render does not know.
  await mock.module('../lib/use-time-zone.ts', () => ({ useTimeZone: () => 'UTC' }));
});

afterAll(async () => {
  await mock.module('../server/project-view-fn.ts', () => ({ getProjectView }));
  await mock.module('../lib/use-time-zone.ts', () => ({ useTimeZone }));
});

// The page's real route, loader included, under a bare root. The path carries
// the search the page fills in, since the router redirects a path without it.
const renderAt = async (path: string, search = 'by=harness&range=30d') => {
  const { Route } = await import('./projects.$name.tsx');
  // A bare root with the app root's loader type, which the page's route types expect.
  const root = createRootRoute({
    component: Outlet,
    loader: async (_load): Promise<RootData> => {
      await Promise.resolve();
      return { count: 0, fleet: undefined, hubVersion: undefined };
    },
  });
  const { component, loader, loaderDeps, notFoundComponent, validateSearch } = Route.options;
  if (
    component === undefined ||
    loader === undefined ||
    loaderDeps === undefined ||
    notFoundComponent === undefined ||
    validateSearch === undefined
  ) {
    throw new Error('The project route lost an option this test mounts.');
  }
  const route = createRoute({
    component,
    getParentRoute: () => root,
    loader,
    loaderDeps,
    notFoundComponent,
    path: '/projects/$name',
    validateSearch,
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [`${path}?${search}`] }),
    routeTree: root.addChildren([route]),
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
};

const seeded = async () => {
  const h = await startHub();
  await h.db.sql`INSERT INTO systems (name) VALUES ('laptop-1')`;
  await timeline(NOW).addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    id: 'one',
    requests: [-60],
  });
  database = h.db.sql;
  return h;
};

test('an unknown project reaches the page’s not-found, not an error', async () => {
  await using _h = await seeded();
  const html = await renderAt('/projects/unknown');
  expect(html).toContain('The Hub holds no such project.');
  expect(html).not.toContain('Something went wrong');
});

test('a known project opens its page', async () => {
  await using _h = await seeded();
  const html = await renderAt('/projects/notes-app');
  expect(html).toContain('>notes-app</h1>');
  expect(html).not.toContain('no such project');
});

const query = (html: string, pattern: RegExp) =>
  new URLSearchParams(pattern.exec(html)?.[1]?.split('?')[1]?.replaceAll('&amp;', '&'));

test('opened from Agents, the page keeps its period and view, links Sessions on the period, and leads back to them', async () => {
  await using h = await seeded();
  // From 23:00 yesterday to a minute ago: it crosses Today's start.
  await timeline(NOW).addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    id: 'late',
    requests: [-13 * 3600, -60],
  });
  const from = 'by=project&pick=notes-app&range=today&sort=cost&zone=UTC';
  const html = await renderAt('/projects/notes-app', from);
  expect(query(html, /href="([^"]*)"[^>]*>‹ Agents/u)).toEqual(new URLSearchParams(from));
  expect(html).toContain(
    'href="/systems/laptop-1/sessions/claude-code/claude-code/late?range=today&amp;zone=UTC"',
  );
  expect(html).toContain('Cost today');
  // On a phone, the Session's last request is dated, since it falls on another day than its start.
  expect(html).toMatch(
    /Yesterday 23:00<\/time>[^<]*<\/a><p[^>]*>[^<]* · Last request Today 11:59/u,
  );
});

test('the cost a day is left out while no request in the period has a list price', async () => {
  await using h = await seeded();
  const unpriced = await renderAt('/projects/notes-app');
  expect(unpriced).toContain('>30 days · 1 unpriced<');

  await h.db.sql`
    INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
    VALUES ('test-model', '2020-01-01', 'bundled', 30, 0, 2000000)
  `;
  await timeline(NOW).addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    id: 'priced',
    inputTokens: 1_000_000,
    model: 'test-model',
    outputTokens: 0,
    requests: [-60],
  });
  expect(await renderAt('/projects/notes-app')).toContain(
    '>30 days · at least $1.00 a day · 1 unpriced<',
  );
});
