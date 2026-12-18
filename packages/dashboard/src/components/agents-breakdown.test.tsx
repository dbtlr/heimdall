import { expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { BreakdownRow } from '../lib/agents-breakdown.ts';
import { AgentsBreakdownSwitch, BreakdownList } from './agents-breakdown.tsx';
import type { RowMeasure } from './agents-breakdown.tsx';

const LONG = 'a-project-with-a-name-long-enough-to-wrap-on-a-phone';

const row = (key: string, more: Partial<BreakdownRow> = {}): BreakdownRow => ({
  color: 'var(--series-1)',
  key,
  name: key,
  percent: 25,
  pricedCostUsd: 1.5,
  pricing: 'exact',
  requests: 4,
  unpricedRequests: 0,
  ...more,
});

const SHARE: RowMeasure = { kind: 'share', most: 1.5 };

const list = (rows: BreakdownRow[], pick?: string) => (
  <BreakdownList by="project" measure={SHARE} pick={pick} rows={rows} />
);

const render = async (node: ReactNode) => {
  const root = createRootRoute({ component: () => node });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/agents'] }),
    routeTree: root,
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
};

test('the breakdown switch is a row of links in the compact choice look', async () => {
  const html = await render(<AgentsBreakdownSwitch current="model" />);
  expect(html).toContain('aria-label="Break down by"');
  expect(html.match(/<a /gu)).toHaveLength(4);
  expect(html).toMatch(/aria-current="page"[^>]*>(?:<[^>]+>)*Model/u);
  expect(html).toContain('h-[26px]');
  expect(html).toContain('min-h-11');
});

test('a breakdown row keeps a long name whole and wraps it', async () => {
  const html = await render(list([row(LONG), row('api')]));
  expect(html).toContain(LONG);
  expect(html).not.toContain('truncate');
  expect(html).toContain('wrap-anywhere');
});

test('a row with no list price says so, and a picked row is marked', async () => {
  const html = await render(
    list([row('api'), row('local', { pricing: 'none', unpricedRequests: 4 })], 'api'),
  );
  expect(html).toContain('No list price');
  expect(html).toMatch(/aria-current="true"[^>]*>(?:<[^>]+>)*[^<]*api/u);
});

test('rows past the fold sit behind a named button that says what they cost', async () => {
  const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((key) => row(key));
  const html = await render(list(rows));
  expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>[\s\S]*?2 more[\s\S]*?\$3\.00/u);
  // A native disclosure: the page loads no UI SDK code for it.
  expect(html).toMatch(/<button[^>]*type="button"/u);
  expect(html).toContain('min-h-11');
});
