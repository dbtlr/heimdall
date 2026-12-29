import { expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { renderToStaticMarkup } from 'react-dom/server';

import type { AgentsSession, PeriodTotals } from '../server/agents-overview-types.ts';
import { AgentsCard } from './home-agents.tsx';
import { HomeVerdictCard } from './home-verdict.tsx';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 18, 12);
const TODAY = Date.UTC(2026, 11, 18);

const NONE: PeriodTotals = { pricedCostUsd: 0, requests: 0, unpricedRequests: 0 };
const UNPRICED: PeriodTotals = { pricedCostUsd: 0, requests: 3, unpricedRequests: 3 };
const PARTLY: PeriodTotals = { pricedCostUsd: 1.5, requests: 3, unpricedRequests: 1 };
// A price override of $0 on two of the three requests.
const PARTLY_FREE: PeriodTotals = { pricedCostUsd: 0, requests: 3, unpricedRequests: 1 };

const running = (totals: PeriodTotals): AgentsSession => ({
  ...totals,
  branch: undefined,
  firstRequestAt: NOW - 60_000,
  harness: 'codex',
  lastRequestAt: NOW,
  models: ['local'],
  project: 'api',
  sessionId: 'one',
  source: 'codex',
  system: 'server-1',
  topModel: 'local',
});

// Home's card on a day that cost `today`, after a day without requests, with
// one Session running that cost the same.
const card = async (today: PeriodTotals) => {
  const root = createRootRoute({
    component: () => (
      <AgentsCard
        agents={{
          days: [
            { ...NONE, start: TODAY - DAY },
            { ...today, start: TODAY },
          ],
          latestRequestAt: undefined,
          running: [running(today)],
          timeZone: 'UTC',
          today,
          usualByNow: undefined,
        }}
        now={NOW}
      />
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/'] }),
    routeTree: root,
  });
  await router.load();
  const html = renderToStaticMarkup(<RouterProvider router={router} />);
  return {
    bars: [...html.matchAll(/ title="([^"]*)"/gu)].map(([, title]) => title),
    label: /aria-label="(Cost per day[^"]*)"/u.exec(html)?.[1],
    text: html.replaceAll(/<[^>]+>/gu, '|').replaceAll(/\|+/gu, '|'),
  };
};

test('a day and a running Session with no priced request say "No list price", with no amount and no "At least"', async () => {
  const { bars, label, text } = await card(UNPRICED);
  expect(text).toContain('|No list price|today|');
  expect(text).toMatch(/\|api\|No list price\|/u);
  expect(text).not.toMatch(/at least|\$/iu);
  // The day without requests cost nothing.
  expect(bars).toEqual(['Thu: $0.00', 'Today: No list price']);
  expect(label).toBe('Cost per day over the last 7 days: Thu $0.00, today No list price');
});

for (const [name, totals, amount] of [
  ['partly priced', PARTLY, '$1.50'],
  ['partly priced at $0', PARTLY_FREE, '$0.00'],
] as const) {
  test(`a ${name} day and running Session keep "At least" apart from the amount`, async () => {
    const { bars, text } = await card(totals);
    expect(text).toContain(`|At least|${amount}|today|`);
    expect(text).toContain(`|api|at least |${amount}|`);
    expect(bars.at(-1)).toBe(`Today: At least ${amount}`);
  });
}

// The "agents today" figure of Home's top card.
const agentsToday = (today: PeriodTotals) =>
  /agents today<\/dt><dd[^>]*>(.*?)<\/dd>/u
    .exec(
      renderToStaticMarkup(
        <HomeVerdictCard
          agents={{ running: 1, today }}
          figures={{ awake: 1, services: 0, servicesUnknown: 0, servicesUp: 0, systems: 1 }}
          verdict={{ level: 'healthy', sentence: 'Everything is healthy.', support: [] }}
        />,
      ),
    )?.[1]
    ?.replaceAll(/<[^>]+>/gu, '');

test('the top card says "No list price" for a day with no priced request, and rounds the lower bound of a partly priced one down', () => {
  expect(agentsToday(UNPRICED)).toBe('No list price');
  expect(agentsToday(PARTLY)).toBe('at least $1');
  expect(agentsToday(NONE)).toBe('$0');
});
