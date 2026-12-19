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

import type { ServiceFilters, ServiceSummary } from '../lib/services.ts';
import { ServicesTable } from './services-table.tsx';

const NOW = Date.UTC(2026, 11, 14, 14);
const HOUR = 3_600_000;

const row = (name: string, status: ServiceSummary['status'], more: Partial<ServiceSummary> = {}) =>
  ({
    downSince: undefined,
    lastKnownAt: undefined,
    latestStopAt: undefined,
    name,
    restarted: false,
    status,
    system: 'server-1',
    update: undefined,
    version: '1.2.0',
    ...more,
  }) satisfies ServiceSummary;

// A failed check, a recovered restart, a Service without enough evidence, a
// healthy one, and one whose System sleeps on passing checks.
const FIXTURE = [
  row('api', 'down', { downSince: NOW - 3 * HOUR }),
  row('worker', 'up', { latestStopAt: NOW - HOUR / 3, restarted: true }),
  row('cache', 'unknown', { system: 'laptop-1', version: null }),
  row('web', 'up'),
  row('sync', 'up', { lastKnownAt: NOW - 9 * HOUR, system: 'laptop-1' }),
];

const render = async (filters: ServiceFilters = { status: [], system: [] }) => {
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({
    component: () => <ServicesTable filters={filters} now={NOW} rows={FIXTURE} />,
    getParentRoute: () => root,
    path: '/services',
  });
  const service = createRoute({
    getParentRoute: () => root,
    path: '/systems/$name/services/$service',
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/services'] }),
    routeTree: root.addChildren([page, service]),
  });
  await router.load();
  const html = renderToStaticMarkup(<RouterProvider router={router} />);
  // One entry per body row, keyed by the Service it links to.
  return Object.fromEntries(
    html
      .split('<tr')
      .slice(2)
      .map((part) => [/services\/([\w-]+)[?"]/u.exec(part)?.[1] ?? '', part]),
  );
};

const text = (html: string) => html.replaceAll(/<[^>]+>/gu, '');

test('each Service row says its status in words beside the shared mark', async () => {
  const rows = await render();
  expect(text(rows.api ?? '')).toContain('Down 3 h');
  expect(text(rows.worker ?? '')).toContain('Up');
  expect(text(rows.cache ?? '')).toContain('Unknown');
  expect(text(rows.web ?? '')).toContain('Up');
  // Square for down, diamond for a restart note, hollow ring for unknown,
  // solid dot for up.
  expect(rows.api).toContain('<rect');
  expect(rows.worker).toContain('<path d="M6 .5 11.5 6 6 11.5.5 6z"');
  expect(rows.cache).toMatch(
    /class="[^"]*fill-none[^"]*stroke-muted-foreground[^"]*"[^>]*><circle/u,
  );
  expect(rows.web).toMatch(/class="[^"]*fill-status-good[^"]*"[^>]*><circle/u);
});

test('a recovered restart reads up on current checks, with the restart noted beside it', async () => {
  const { worker = '' } = await render();
  expect(worker).toContain('>Up</span>');
  expect(worker).toMatch(/class="[^"]*fill-status-good[^"]*"[^>]*><circle/u);
  expect(text(worker)).toContain('Restarted');
  expect(worker).toContain('fill-status-warning');
});

test('checks held while a System sleeps read as last known, without the fresh up dot', async () => {
  const { sync = '' } = await render();
  expect(text(sync)).toContain('Last known up');
  expect(sync).not.toContain('fill-status-good');
  expect(sync).toMatch(/class="[^"]*fill-none[^"]*stroke-muted-foreground[^"]*"[^>]*><circle/u);
});

test('a down Service names its status in the alert text color', async () => {
  const { api = '' } = await render();
  expect(api).toMatch(/class="[^"]*text-status-critical-text[^"]*"[^>]*>[^<]*Down/u);
});

test('the row link names the Service and points at its status once', async () => {
  const rows = await render();
  for (const [name, html] of Object.entries(rows)) {
    expect(html).not.toContain('sr-only');
    const described = /<a [^>]*aria-describedby="([^"]+)"/u.exec(html)?.[1];
    expect(described).toBeDefined();
    expect(html).toContain(`id="${String(described)}"`);
    expect(html).toContain(`/services/${name}"`);
  }
  expect(rows.cache).toContain('href="/systems/laptop-1/services/cache"');
});

test('a long System name and version wrap on a phone instead of being cut off', async () => {
  const rows = await render();
  for (const html of Object.values(rows)) {
    expect(html).not.toContain('text-ellipsis');
    expect(html).not.toContain('whitespace-nowrap');
  }
  // A version is a literal.
  expect(rows.api).toMatch(/class="[^"]*font-mono[^"]*"[^>]*>1\.2\.0/u);
  expect(rows.cache).not.toContain('font-mono');
});

test('each row shows the action its link takes', async () => {
  const rows = await render();
  for (const html of Object.values(rows)) {
    expect(text(html)).toContain('View checks');
  }
});

test('a row opened from filtered Services carries the filters for the way back', async () => {
  const { api = '' } = await render({ status: ['down'], system: ['server-1'] });
  expect(api).toContain(
    'href="/systems/server-1/services/api?from=services&amp;status=%5B%22down%22%5D&amp;system=%5B%22server-1%22%5D"',
  );
  // Unfiltered, the usual way back already returns to every Service.
  const { web = '' } = await render();
  expect(web).toContain('href="/systems/server-1/services/web"');
});
