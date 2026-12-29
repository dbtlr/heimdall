import { afterAll, beforeAll, expect, mock, test } from 'bun:test';

import { startHub, timeline } from '@heimdall/hub/testing';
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
import { parseSessionPageInput, readSessionPage } from '../server/session-period.ts';
import { getSessionView } from '../server/session-view-fn.ts';
import type { Route as AppRoot } from './__root.tsx';

type RootData = (typeof AppRoot)['types']['loaderData'];

// Half past midnight, so a Session that began before midnight crosses Today's start.
const NOW = Date.UTC(2026, 9, 7, 0, 30);

// The database the page's server function reads: each test's own Hub.
let database: SQL | undefined;

beforeAll(async () => {
  await mock.module('../server/session-view-fn.ts', () => ({
    getSessionView: async ({ data }: { data: unknown }) => {
      if (database === undefined) {
        throw new Error('No test Hub');
      }
      return readSessionPage(database, { ...parseSessionPageInput(data), now: NOW });
    },
  }));
  // The browser's zone, which a server render does not know.
  await mock.module('../lib/use-time-zone.ts', () => ({ useTimeZone: () => 'UTC' }));
});

afterAll(async () => {
  await mock.module('../server/session-view-fn.ts', () => ({ getSessionView }));
  await mock.module('../lib/use-time-zone.ts', () => ({ useTimeZone }));
});

// The Session route, loader included, under a bare root beside the pages it links back to.
const renderAt = async (path: string) => {
  const { Route } = await import('./systems.$name_.sessions.$harness.$source.$sessionId.tsx');
  const root = createRootRoute({
    component: Outlet,
    loader: async (_load): Promise<RootData> => {
      await Promise.resolve();
      return { count: 0, fleet: undefined, hubVersion: undefined };
    },
  });
  const { component, loader, loaderDeps, search, validateSearch } = Route.options;
  if (
    component === undefined ||
    loader === undefined ||
    loaderDeps === undefined ||
    search === undefined ||
    validateSearch === undefined
  ) {
    throw new Error('The Session route lost an option this test mounts.');
  }
  const session = createRoute({
    component,
    getParentRoute: () => root,
    loader,
    loaderDeps,
    path: '/systems/$name/sessions/$harness/$source/$sessionId',
    // The middleware that keeps the defaults out of the address, as the app's route does.
    search,
    validateSearch,
  });
  const stub = (address: string) =>
    createRoute({ component: () => null, getParentRoute: () => root, path: address });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: root.addChildren([
      session,
      stub('/agents'),
      stub('/projects/$name'),
      stub('/systems/$name'),
    ]),
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
};

const priced = (at: number) => ({
  at,
  inputTokens: 1_000_000,
  model: 'test-model',
  outputTokens: 0,
});

const seeded = async () => {
  const h = await startHub();
  await h.db.sql`INSERT INTO systems (name) VALUES ('server-1')`;
  await h.db.sql`
    INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
    VALUES ('test-model', '2020-01-01', 'bundled', 1, 0, 2000000)
  `;
  await timeline(NOW).addSession(h.db.sql, {
    id: 'late',
    requests: [priced(-3600), priced(-600), { at: -300, model: 'unknown-model' }],
    system: 'server-1',
  });
  database = h.db.sql;
  return h;
};

const SESSION = '/systems/server-1/sessions/claude-code/claude-code/late';

test('opened from Today, a Session crossing midnight states its lifetime and Today’s amounts and links back with the period', async () => {
  await using _h = await seeded();
  const html = await renderAt(`${SESSION}?range=today&zone=UTC`);
  const totals = /aria-label="Totals"[\s\S]*?<\/section>/u.exec(html)?.[0] ?? '';
  expect(totals).toContain('Lifetime');
  expect(totals).toContain('At least $2.00');
  expect(totals).toMatch(/Today:[^<]*<[^>]*>At least \$1\.00/u);
  expect(html).toMatch(/href="\/agents\?range=today&amp;zone=UTC"/u);
  expect(html).toMatch(/href="\/projects\/my-project\?range=today&amp;zone=UTC"/u);
});

test('opened without a period, the page states the lifetime amount alone', async () => {
  await using _h = await seeded();
  const html = await renderAt(SESSION);
  const totals = /aria-label="Totals"[\s\S]*?<\/section>/u.exec(html)?.[0] ?? '';
  expect(totals).toContain('At least $2.00');
  expect(totals).not.toContain('Today');
});

test('no link in a Session’s title is the current page', async () => {
  await using _h = await seeded();
  const html = await renderAt(SESSION);
  const title = /<h1[\s\S]*?<\/h1>/u.exec(html)?.[0] ?? '';
  expect(title).toMatch(/<a[^>]*href="\/systems\/server-1"[^>]*>server-1<\/a>/u);
  expect(title).not.toContain('aria-current');
});
