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
import { AgentsBreakdownSwitch, AgentsLegend } from './agents-breakdown.tsx';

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

test('a legend key keeps a long name whole and wraps it', async () => {
  const html = await render(<AgentsLegend pick={undefined} rows={[row(LONG), row('api')]} />);
  expect(html).toContain(LONG);
  expect(html).not.toContain('truncate');
  expect(html).toContain('wrap-anywhere');
});

test('a key with no list price says so, and a picked key is marked', async () => {
  const html = await render(
    <AgentsLegend pick="api" rows={[row('api'), row('local', { pricing: 'none' })]} />,
  );
  expect(html).toContain('No list price');
  expect(html).toMatch(/aria-current="true"[^>]*>(?:<[^>]+>)*[^<]*api/u);
});

test('keys past the fold sit behind a named button', async () => {
  const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((key) => row(key));
  const html = await render(<AgentsLegend pick={undefined} rows={rows} />);
  expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>2 more<\/button>/u);
  // A native disclosure: the page loads no UI SDK code for it.
  expect(html).toMatch(/<button[^>]*type="button"[^>]*>2 more/u);
  expect(html).not.toMatch(/<button[^>]*\btext-link\b/u);
  expect(html).toContain('min-h-11');
});
