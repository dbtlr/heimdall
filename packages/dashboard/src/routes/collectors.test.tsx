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

import type { CollectorRow, CollectorsRead } from '../server/collectors-types.ts';
import { Route as CollectorsRoute } from './collectors.tsx';

const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const MINUTE = 60_000;

const row = (name: string, over: Partial<CollectorRow> = {}): CollectorRow => ({
  arch: 'arm64',
  clockOffsetAt: NOW - 20_000,
  clockOffsetMs: 200,
  firstReport: { at: NOW - 60 * MINUTE, kind: 'at' },
  lastReportAt: NOW - 20_000,
  lastSeenAt: NOW - 20_000,
  name,
  pairedAt: NOW - 60 * MINUTE,
  platform: 'linux',
  rejected: undefined,
  replacementExpiresAt: undefined,
  sleeps: false,
  spool: { bytes: 0, oldestAt: undefined },
  stale: undefined,
  version: '0.19.0',
  ...over,
});

const DATA: CollectorsRead = {
  collectors: [
    row('server-1', { replacementExpiresAt: NOW + 8 * MINUTE }),
    row('pi-1', {
      firstReport: { kind: 'pending' },
      lastReportAt: undefined,
      rejected: {
        id: '7',
        latestAt: NOW - 2 * MINUTE,
        level: 'alert',
        raisedAt: NOW - 2 * MINUTE,
        reason: 'unsupported version 0.21.0',
      },
    }),
  ],
  newSystemCodes: ['nas-1', 'laptop-2', 'server-3', 'media-2'].map((system, i) => ({
    expiresAt: NOW + (9 - i) * MINUTE,
    system,
  })),
  now: NOW,
};

// The Collectors page at `url`, reading `data` instead of the Hub.
const renderCollectors = async (url: string, data = DATA) => {
  const { component, validateSearch } = CollectorsRoute.options;
  if (component === undefined) {
    throw new Error('The Collectors route lost its component.');
  }
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({
    component,
    getParentRoute: () => root,
    loader: () => data,
    path: '/collectors',
    validateSearch,
  });
  const others = ['/more', '/hub', '/systems/$name'].map((path) =>
    createRoute({ getParentRoute: () => root, path }),
  );
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [url] }),
    routeTree: root.addChildren([page, ...others]),
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
};

const linkTo = (html: string, href: string) =>
  [...html.matchAll(/<a[^>]*>/gu)]
    .map(([tag]) => tag)
    .find((tag) => tag.includes(`href="${href}"`));

test('every Pairing code for a new System is listed by name and expiry, with no value', async () => {
  const html = await renderCollectors('/collectors');
  for (const system of ['nas-1', 'laptop-2', 'server-3', 'media-2']) {
    expect(html).toContain(`>${system}<`);
  }
  expect(html).toContain('expires in 6 min');
  expect(html).not.toMatch(/[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}/u);
  expect(linkTo(html, '/collectors?system=nas-1')).toBeUndefined();
});

test('with no selection the first Collector of the first group is selected, and the phone keeps the list', async () => {
  const html = await renderCollectors('/collectors');
  expect(linkTo(html, '/collectors?system=pi-1')).toContain('aria-current="true"');
  expect(linkTo(html, '/collectors?system=server-1')).not.toContain('aria-current');
  // The inspector is desktop-only until a Collector is chosen.
  expect(html).toMatch(/class="max-lg:hidden"><section aria-labelledby="collector-heading-pi-1"/u);
});

test('a selection in the URL selects its row and opens it on a phone, with a way back to its row', async () => {
  const html = await renderCollectors('/collectors?system=server-1');
  expect(linkTo(html, '/collectors?system=server-1')).toContain('aria-current="page"');
  expect(linkTo(html, '/collectors?system=pi-1')).not.toContain('aria-current');
  expect(linkTo(html, '/collectors#collector-server-1')).toBeDefined();
  expect(linkTo(html, '/systems/server-1')).toBeDefined();
  expect(html).toContain('Replacement code waiting');
  expect(html).toContain('The current token works until the code is redeemed.');
});

test('a Collector awaiting its first Report gives the rejection’s reason and a way to the Hub’s intake', async () => {
  const html = await renderCollectors('/collectors?system=pi-1');
  expect(html).toContain('Report rejected 2 min ago: unsupported version 0.21.0.');
  expect(linkTo(html, '/hub')).toBeDefined();
  expect(html).toContain('None yet');
});

test('with nothing paired and no code waiting, the page is first setup', async () => {
  const html = await renderCollectors('/collectors', {
    collectors: [],
    newSystemCodes: [],
    now: NOW,
  });
  expect(html).toContain('Welcome to Heimdall');
  expect(html).toMatch(/<h1[^>]*>Collectors<\/h1>/u);
});
