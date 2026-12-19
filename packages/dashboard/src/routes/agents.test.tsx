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
import { getAgentsOverview } from '../server/agents-overview-fn.ts';
import type { AgentsRange, SessionsQuery } from '../server/agents-overview-types.ts';
import { readAgentsOverview } from '../server/agents-overview.ts';
import type { Route as AppRoot } from './__root.tsx';

type RootData = (typeof AppRoot)['types']['loaderData'];

// The database and clock the page's server function reads: each test's own.
let database: SQL | undefined;
let now = NOW;

beforeAll(async () => {
  await mock.module('../server/agents-overview-fn.ts', () => ({
    getAgentsOverview: ({
      data: { range, timeZone, ...table },
    }: {
      data: SessionsQuery & { range: AgentsRange; timeZone: string };
    }) => {
      if (database === undefined) {
        throw new Error('No test Hub');
      }
      return readAgentsOverview(database, { now, range, table, timeZone });
    },
  }));
  // The browser's zone, which a server render does not know.
  await mock.module('../lib/use-time-zone.ts', () => ({ useTimeZone: () => 'UTC' }));
});

afterAll(async () => {
  await mock.module('../server/agents-overview-fn.ts', () => ({ getAgentsOverview }));
  await mock.module('../lib/use-time-zone.ts', () => ({ useTimeZone }));
});

const start = async () => {
  const h = await startHub();
  await h.db.sql`INSERT INTO systems (name) VALUES ('server-1'), ('laptop-1')`;
  await h.db.sql`
    INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
    VALUES ('test-model', '2020-01-01', 'bundled', 1, 0, 2000000),
           ('other-model', '2020-01-01', 'bundled', 1, 0, 2000000)
  `;
  database = h.db.sql;
  return h;
};

// The Agents route, loader included, under a bare root, beside a Session page.
// Each address carries the search the page fills in, since the router
// redirects an address without it.
const routerAt = async (...path: [string, ...string[]]) => {
  const { Route } = await import('./agents.tsx');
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
    throw new Error('The Agents route lost an option this test mounts.');
  }
  const agents = createRoute({
    component,
    getParentRoute: () => root,
    loader,
    loaderDeps,
    path: '/agents',
    validateSearch,
  });
  const session = createRoute({
    component: () => <p>Session</p>,
    getParentRoute: () => root,
    path: '/systems/$name/sessions/$harness/$source/$sessionId',
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: path, initialIndex: path.length - 1 }),
    routeTree: root.addChildren([agents, session]),
  });
  await router.load();
  return router;
};

const html = (router: Awaited<ReturnType<typeof routerAt>>) =>
  renderToStaticMarkup(<RouterProvider router={router} />);

const expensive = { inputTokens: 1_000_000, outputTokens: 0 };

test('with nothing running the page says so and shows no running strip', async () => {
  await using h = await start();
  now = NOW;
  await timeline(NOW).addSession(h.db.sql, { id: 'done', requests: [-3600], system: 'server-1' });
  const page = html(await routerAt('/agents?by=project&range=today&zone=UTC'));
  expect(page).toContain('1 Session on 1 System today · None running');
  expect(page).not.toContain('agents-running-heading');
  expect(page).toMatch(/Sessions <span[^>]*>1 · 0 running/u);
});

test('just after midnight a Session from before it still runs, with its lifetime cost and last hour of requests', async () => {
  await using h = await start();
  now = Date.UTC(2026, 9, 7, 0, 2);
  await timeline(now).addSession(h.db.sql, {
    ...expensive,
    id: 'late',
    model: 'test-model',
    requests: [-7200, -600, -180],
    system: 'laptop-1',
  });
  const page = html(await routerAt('/agents?by=project&range=today&zone=UTC'));
  expect(page).toContain('1 running Session');
  // Lifetime: all three requests, though Today has none of them.
  expect(page).toMatch(/agents-running-heading[\s\S]*?\$3\.00/u);
  expect(page).toContain('Requests per 5 minutes: 23:05 0,');
  expect(page).toContain('23:50 1, 23:55 1, 00:00 0.');
  expect(page).toContain('No requests in this period.');
});

test('Back from a Session restores Compare models, the model pick and the sort, and the amounts still span every model', async () => {
  await using h = await start();
  now = NOW;
  await timeline(NOW).addSession(h.db.sql, {
    ...expensive,
    id: 'mixed',
    model: 'test-model',
    requests: [-7200, { at: -3600, model: 'other-model' }],
    system: 'server-1',
  });
  await timeline(NOW).addSession(h.db.sql, {
    ...expensive,
    id: 'single',
    model: 'test-model',
    requests: [-1800],
  });
  const address = '/agents?by=project&pick=other-model&range=today&sort=cost&view=models&zone=UTC';
  const router = await routerAt(
    address,
    '/systems/server-1/sessions/claude-code/claude-code/mixed',
  );
  router.history.back();
  await router.load();
  expect(router.state.location.search).toMatchObject({
    pick: 'other-model',
    sort: 'cost',
    view: 'models',
  });
  const page = html(router);
  expect(page).toMatch(/aria-current="page"[^>]*>(?:<[^>]+>)*Compare models/u);
  expect(page).toMatch(/Sessions <span[^>]*>1 of 2 · 0 running/u);
  expect(page).toContain('Session costs include all models.');
  // The mixed Session's amount is both its models' requests.
  expect(page).toMatch(
    /href="\/systems\/server-1\/sessions\/claude-code\/claude-code\/mixed\?[^"]*"[\s\S]*?\$2\.00/u,
  );
});

test('a Session opens on the Agents period, and the project opens on it with the view to return to', async () => {
  await using h = await start();
  now = NOW;
  await timeline(NOW).addSession(h.db.sql, { id: 'one', requests: [-3600], system: 'server-1' });
  const page = html(
    await routerAt('/agents?by=project&pick=my-project&range=7d&sort=cost&zone=UTC'),
  );
  expect(page).toContain(
    'href="/systems/server-1/sessions/claude-code/claude-code/one?range=7d&amp;zone=UTC"',
  );
  // None of its requests has a list price, and its row says so.
  expect(/<tbody>[\s\S]*<\/tbody>/u.exec(page)?.[0]).toContain('No list price');
  const open = /href="(\/projects\/my-project\?[^"]*)"[^>]*>Open my-project/u.exec(page)?.[1];
  expect(new URLSearchParams(open?.split('?')[1]?.replaceAll('&amp;', '&'))).toEqual(
    new URLSearchParams('by=project&pick=my-project&range=7d&sort=cost&zone=UTC'),
  );
});

test('leaving Compare models keeps a model pick on the default project split', async () => {
  await using h = await start();
  now = NOW;
  await timeline(NOW).addSession(h.db.sql, {
    id: 'other',
    model: 'other-model',
    requests: [-1800],
  });
  const page = html(
    await routerAt('/agents?by=project&pick=other-model&range=today&view=models&zone=UTC'),
  );
  const links = [
    ...page.matchAll(/href="([^"]*)"[^>]*>(?:<[^>]+>)*(Spend over time|Compare models)/gu),
  ].map(([, href, label]) => [label, (href ?? '').replaceAll('&amp;', '&')]);
  expect(Object.fromEntries(links)).toEqual({
    'Compare models': expect.stringMatching(
      /by=model.*pick=other-model.*view=models|pick=other-model.*view=models/u,
    ),
    'Spend over time': expect.stringMatching(/by=model&pick=other-model/u),
  });
});

test('the cost view already shown keeps the address as it is, filter and page included', async () => {
  await using h = await start();
  now = NOW;
  await timeline(NOW).addSession(h.db.sql, { id: 'one', requests: [-1800] });
  const page = html(
    await routerAt('/agents?by=harness&page=2&pick=claude-code&range=today&zone=UTC'),
  );
  const [, href] = /href="([^"]*)"[^>]*>(?:<[^>]+>)*Spend over time/u.exec(page) ?? [];
  expect(href?.replaceAll('&amp;', '&')).toBe(
    '/agents?by=harness&page=2&pick=claude-code&range=today&zone=UTC',
  );
});
