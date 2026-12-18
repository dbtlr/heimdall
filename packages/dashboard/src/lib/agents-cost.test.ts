import { expect, test } from 'bun:test';

import type { AgentsOverview, CostCell, KeyTotals } from '../server/agents-overview-types.ts';
import { breakdownRows, foldRows } from './agents-breakdown.ts';
import { binAmountText, keySeries } from './agents-chart.ts';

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

const cell = (
  bucket: number,
  model: string,
  pricedCostUsd: number,
  unpricedRequests = 0,
): CostCell => ({
  bucket,
  harness: 'claude-code',
  model,
  pricedCostUsd,
  project: 'api',
  system: 'server-1',
  unpricedRequests,
});

test('every model takes its cost per bar from the same cells, on one scale', () => {
  const cells = [cell(0, 'a', 1), cell(0, 'a', 2), cell(2, 'a', 1), cell(1, 'b', 6)];
  const series = keySeries(cells, 3, 'model');
  expect(series.values.get('a')).toEqual([3, 0, 1]);
  expect(series.values.get('b')).toEqual([0, 6, 0]);
  expect(series.most).toBe(6);
});

test('a bar whose requests lack a list price says so rather than $0, and a partly priced one is a lower bound', () => {
  const series = keySeries(
    [cell(0, 'new', 0, 2), cell(1, 'new', 1.5, 1), cell(2, 'new', 1)],
    3,
    'model',
  );
  const words = [0, 1, 2].map((bin) =>
    binAmountText(series.values.get('new')?.[bin] ?? 0, series.unpriced.get('new')?.[bin] ?? 0),
  );
  expect(words).toEqual(['No list price', 'At least $1.50', '$1.00']);
});
