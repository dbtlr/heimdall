import { expect, test } from 'bun:test';

import type { AgentsOverview, CostCell, KeyTotals } from '../server/agents-overview-types.ts';
import { breakdownRows, foldRows } from './agents-breakdown.ts';
import { keySeries } from './agents-chart.ts';

const totals = (key: string, pricedCostUsd: number, unpricedRequests = 0): KeyTotals => ({
  key,
  pricedCostUsd,
  requests: unpricedRequests + 1,
  unpricedRequests,
});

const breakdown = (model: KeyTotals[]): Pick<AgentsOverview, 'breakdown'> => ({
  breakdown: { harness: [], model, project: [], system: [] },
});

test('the rows past the fold add up as one omitted group, so the shown rows and it reconcile to the period', () => {
  const groups = [8, 7, 6, 5, 4, 3, 2].map((cost, index) => totals(`m${String(index)}`, cost));
  groups.push(totals('unpriced', 0, 3));
  const rows = breakdownRows(breakdown(groups), 'model');

  const folded = foldRows(rows, { expanded: false, pick: undefined });
  expect(folded.shown.map(({ key }) => key)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
  expect(folded.omitted).toEqual({ count: 3, pricedCostUsd: 5, requests: 6, unpricedRequests: 3 });
  const shownCost = folded.shown.reduce((sum, row) => sum + row.pricedCostUsd, 0);
  expect(shownCost + (folded.omitted?.pricedCostUsd ?? 0)).toBe(35);

  // A pick past the fold shows every row, so the picked one is never hidden.
  expect(foldRows(rows, { expanded: false, pick: 'm6' })).toEqual({
    omitted: undefined,
    shown: rows,
  });
});

const cell = (bucket: number, model: string, pricedCostUsd: number): CostCell => ({
  bucket,
  harness: 'claude-code',
  model,
  pricedCostUsd,
  project: 'api',
  requests: 1,
  system: 'server-1',
  unpricedRequests: 0,
});

test('every model takes its cost per bar from the same cells, on one scale', () => {
  const cells = [cell(0, 'a', 1), cell(0, 'a', 2), cell(2, 'a', 1), cell(1, 'b', 6)];
  const series = keySeries(cells, 3, 'model');
  const costs = (key: string) => series.totals.get(key)?.map(({ pricedCostUsd }) => pricedCostUsd);
  expect(costs('a')).toEqual([3, 0, 1]);
  expect(costs('b')).toEqual([0, 6, 0]);
  expect(series.most).toBe(6);
});
