import { afterAll, beforeAll, expect, mock, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { renderToStaticMarkup } from 'react-dom/server';

import { getServiceDetail } from '../server/service-detail-fn.ts';
import type { ServiceDetail } from '../server/service-detail-types.ts';
import type { Route as AppRoot } from './__root.tsx';

type RootData = (typeof AppRoot)['types']['loaderData'];

// A Service the Hub knows by name alone.
const DETAIL: ServiceDetail = {
  downs: [],
  existedSince: undefined,
  installed: { missingApplication: undefined, upstream: null, version: null },
  installs: [],
  note: undefined,
  now: Date.UTC(2026, 11, 18, 12),
  recorded: undefined,
  reported: [],
  selection: undefined,
  service: 'ollama',
  stops: [],
  system: 'server-1',
  unit: undefined,
  update: { failure: undefined, status: undefined },
  updates: [],
};

beforeAll(async () => {
  await mock.module('../server/service-detail-fn.ts', () => ({
    getServiceDetail: async () => {
      await Promise.resolve();
      return DETAIL;
    },
  }));
});

afterAll(async () => {
  await mock.module('../server/service-detail-fn.ts', () => ({ getServiceDetail }));
});

// The Service page's own route under a bare root, beside the pages it links to.
const renderAt = async (search: string) => {
  const { Route } = await import('./systems.$name_.services.$service.tsx');
  const { component, loader, loaderDeps, validateSearch } = Route.options;
  if (
    component === undefined ||
    loader === undefined ||
    loaderDeps === undefined ||
    validateSearch === undefined
  ) {
    throw new Error('The Service route lost an option this test mounts.');
  }
  const root = createRootRoute({
    component: Outlet,
    loader: async (_load): Promise<RootData> => {
      await Promise.resolve();
      return { count: 0, fleet: undefined, hubVersion: undefined };
    },
  });
  const service = createRoute({
    component,
    getParentRoute: () => root,
    loader,
    loaderDeps,
    path: '/systems/$name/services/$service',
    validateSearch,
  });
  const stub = (path: string) =>
    createRoute({ component: () => null, getParentRoute: () => root, path });
  const router = createRouter({
    history: createMemoryHistory({
      initialEntries: [`/systems/server-1/services/ollama${search}`],
    }),
    routeTree: root.addChildren([
      service,
      stub('/maintenance'),
      stub('/services'),
      stub('/systems/$name'),
    ]),
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
};

test('a Service opened from Maintenance leads back to Maintenance', async () => {
  const html = await renderAt('?from=maintenance');

  expect(html).toMatch(/<a[^>]*href="\/maintenance"[^>]*>‹ Maintenance<\/a>/u);
  expect(html).not.toContain('‹ Services');
});

test('a Service page never calls the link to its System the current page', async () => {
  const html = await renderAt('');

  expect(html).toMatch(/<a[^>]*href="\/systems\/server-1"[^>]*>server-1<\/a>/u);
  expect(html).not.toContain('aria-current');
});
