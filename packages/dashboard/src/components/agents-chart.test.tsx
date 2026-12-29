import { expect, test } from 'bun:test';

import { renderToStaticMarkup } from 'react-dom/server';

import type { CostCell, PeriodOverview } from '../server/agents-overview-types.ts';
import { CostPlot } from './agents-chart.tsx';
import { AgentsFigures } from './agents-headline.tsx';

const HOUR = 3_600_000;
const MIDNIGHT = Date.UTC(2026, 11, 18);

const cell = (more: Partial<CostCell>): CostCell => ({
  bucket: 0,
  harness: 'claude-code',
  model: 'opus',
  pricedCostUsd: 0,
  project: 'api',
  requests: 1,
  system: 'server-1',
  unpricedRequests: 0,
  ...more,
});

const totals = { pricedCostUsd: 0.4, requests: 5, unpricedRequests: 4 };

// Today at 03:30: an hour with no price, one partly priced across two
// Harnesses, one with no request, and the current one, fully priced.
const OVERVIEW: PeriodOverview = {
  breakdown: {
    harness: [
      { ...totals, key: 'claude-code' },
      { key: 'codex', pricedCostUsd: 0, requests: 1, unpricedRequests: 1 },
    ],
    model: [],
    project: [],
    system: [],
  },
  chart: {
    buckets: [0, 1, 2, 3].map((hour) => ({
      end: MIDNIGHT + (hour + 1) * HOUR,
      start: MIDNIGHT + hour * HOUR,
    })),
    cells: [
      cell({ requests: 2, unpricedRequests: 2 }),
      cell({ bucket: 1, pricedCostUsd: 0.4 }),
      cell({ bucket: 1, harness: 'codex', unpricedRequests: 1 }),
      cell({ bucket: 3, pricedCostUsd: 0.25 }),
    ],
    unit: 'hour',
  },
  from: MIDNIGHT,
  now: MIDNIGHT + 3.5 * HOUR,
  range: 'today',
  running: [],
  sessionCount: 1,
  systemCount: 1,
  table: { page: 1, running: 0, sessions: [], total: 0 },
  timeZone: 'UTC',
  totals,
  usualByNow: undefined,
};

test('a bar names a missing list price in its title and in words, and only an hour without requests cost $0.00', () => {
  const html = renderToStaticMarkup(<CostPlot by="harness" overview={OVERVIEW} pick={undefined} />);
  expect([...html.matchAll(/ title="([^"]*)"/gu)].map(([, title]) => title)).toEqual([
    '00:00: No list price',
    '01:00: At least $0.40',
    '02:00: $0.00',
    '03:00 (so far): $0.25',
  ]);
  expect(html).toContain(
    'aria-label="Cost per hour by Harness: 00:00 No list price (Claude Code No list price); 01:00 At least $0.40 (Claude Code $0.40, Codex No list price); 02:00 $0.00; 03:00 (so far) $0.25 (Claude Code $0.25)"',
  );
  // A Harness with no priced request has no amount to draw.
  expect(html.match(/min-h-px/gu)).toHaveLength(2);
});

test('a bar that mixes requests priced at $0 with unpriced ones reads "At least $0.00", as the headline over them does', () => {
  const today = { pricedCostUsd: 0, requests: 3, unpricedRequests: 1 };
  const overview = {
    ...OVERVIEW,
    chart: {
      ...OVERVIEW.chart,
      cells: [
        cell({ bucket: 1, requests: 2 }),
        cell({ bucket: 1, harness: 'codex', unpricedRequests: 1 }),
      ],
    },
    today,
    totals: today,
  };
  const plot = renderToStaticMarkup(<CostPlot by="harness" overview={overview} pick={undefined} />);
  expect(plot).toContain('title="01:00: At least $0.00"');
  expect(plot).toContain('01:00 At least $0.00 (Claude Code $0.00, Codex No list price)');
  expect(renderToStaticMarkup(<AgentsFigures overview={overview} />)).toContain('>At least $0.00<');
});
