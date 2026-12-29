import { expect, test } from 'bun:test';

import { NOW, refreshSessionInsight, startHub, timeline } from '@heimdall/hub/testing';
import type { SQL } from 'bun';

import { breakdownRows } from '../lib/agents-breakdown.ts';
import { barStacks } from '../lib/agents-chart.ts';
import { readCostChart } from './agents-costs.ts';
import { readAgentsOverview, readSessionDetails, todayPeriod } from './agents-overview.ts';

const HOUR_S = 3600;
const DAY_MS = 86_400_000;
const { addSession } = timeline(NOW);
const dollar = { inputTokens: 1_000_000, model: 'test-model', outputTokens: 0 };

const start = async () => {
  const h = await startHub();
  await h.db.sql`INSERT INTO systems (name) VALUES ('server-1'), ('laptop-1')`;
  await h.db.sql`
    INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
    VALUES ('test-model', '2020-01-01', 'bundled', 1, 2, 2000000)
  `;
  return h;
};

test('7d charts per local day and key, sums to total, and reports Today separately from local midnight', async () => {
  await using h = await start();
  await addSession(h.db.sql, {
    ...dollar,
    id: 'resumed',
    lastCwd: '/srv/work/api',
    requests: [-8 * 24 * HOUR_S, -20 * HOUR_S, -HOUR_S],
    system: 'server-1',
  });
  await addSession(h.db.sql, {
    ...dollar,
    harness: 'codex',
    id: 'other',
    lastCwd: '/srv/work/fleet',
    requests: [-30 * HOUR_S, { at: -2 * HOUR_S, model: 'unknown' }],
    system: 'laptop-1',
  });

  const { chart, today, totals } = await readAgentsOverview(h.db.sql, {
    now: NOW,
    range: '7d',
    timeZone: 'UTC',
  });

  expect(chart.unit).toBe('day');
  expect(chart.buckets).toHaveLength(8);
  expect(chart.cells).toHaveLength(4);
  expect(chart.cells.reduce((sum, cell) => sum + cell.pricedCostUsd, 0)).toBe(totals.pricedCostUsd);
  expect(totals).toEqual({ pricedCostUsd: 3, requests: 4, unpricedRequests: 1 });
  expect(today).toEqual({ pricedCostUsd: 1, requests: 2, unpricedRequests: 1 });
});

test('Today charts hourly bars and computes median usualByNow excluding today', async () => {
  await using h = await start();
  for (const [id, hours] of [
    ['a', [28]],
    ['b', [52]],
    ['c', [76, 75.9, 75.8]],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- fixture rows.
    await addSession(h.db.sql, {
      ...dollar,
      id,
      requests: hours.map((ago) => -ago * HOUR_S),
      system: 'server-1',
    });
  }
  await addSession(h.db.sql, {
    ...dollar,
    id: 'now',
    requests: [-2.5 * HOUR_S, -1800],
    system: 'server-1',
  });

  const result = await readAgentsOverview(h.db.sql, { now: NOW, range: 'today', timeZone: 'UTC' });
  expect(result.chart.unit).toBe('hour');
  expect(result.chart.buckets).toHaveLength(13);
  expect(result.chart.cells.map(({ bucket }) => bucket).toSorted((a, b) => a - b)).toEqual([9, 11]);
  expect(result.today).toEqual(result.totals);
  expect(result.usualByNow).toBe(1);
});

test('honors period edges, bar boundaries, and clock tolerance without double-counting or leaking future requests', async () => {
  await using h = await start();
  await addSession(h.db.sql, {
    ...dollar,
    id: 'started-before',
    requests: [-(7 * 24 + 1) * HOUR_S, -(7 * 24 - 1) * HOUR_S],
    system: 'server-1',
  });
  await addSession(h.db.sql, {
    ...dollar,
    id: 'on-edge',
    requests: [-14 * HOUR_S, -12 * HOUR_S],
    system: 'server-1',
  });
  await addSession(h.db.sql, {
    ...dollar,
    id: 'clock-edge',
    requests: [-HOUR_S, 60, 270, 400],
    system: 'server-1',
  });

  const week = await readAgentsOverview(h.db.sql, { now: NOW, range: '7d', timeZone: 'UTC' });
  expect(week.totals.pricedCostUsd).toBe(6);
  expect(week.chart.cells.reduce((sum, cell) => sum + cell.pricedCostUsd, 0)).toBe(6);

  // Read 30 s before 12:00: requests at +60 and +270 (within tolerance) land in the last bar (11:00).
  const beforeNoon = await readAgentsOverview(h.db.sql, {
    now: NOW - 30_000,
    range: 'today',
    timeZone: 'UTC',
  });
  expect(beforeNoon.chart.buckets.at(-1)?.end).toBe(NOW);
  expect(
    beforeNoon.chart.cells
      .filter((c) => c.bucket === 11)
      .reduce((sum, c) => sum + c.pricedCostUsd, 0),
  ).toBe(3);
});

test('merges working directories that name one project while keeping Systems apart', async () => {
  await using h = await start();
  for (const [id, system, lastCwd] of [
    ['one', 'server-1', '/srv/one/api'],
    ['two', 'server-1', '/srv/two/api'],
    ['three', 'laptop-1', '/home/someone/api'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- fixture rows.
    await addSession(h.db.sql, { ...dollar, id, lastCwd, requests: [-HOUR_S], system });
  }

  const { chart } = await readAgentsOverview(h.db.sql, {
    now: NOW,
    range: 'today',
    timeZone: 'UTC',
  });
  expect(
    chart.cells
      .map(({ pricedCostUsd, project, system }) => ({ pricedCostUsd, project, system }))
      .toSorted((a, b) => a.system.localeCompare(b.system)),
  ).toEqual([
    { pricedCostUsd: 1, project: 'api', system: 'laptop-1' },
    { pricedCostUsd: 2, project: 'api', system: 'server-1' },
  ]);
});

test('a bar counts the same requests as the total, priced at $0 or unpriced, in Sessions inside and across bars', async () => {
  await using h = await start();
  await h.db.sql`
    INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
    VALUES ('free-model', '2020-01-01', 'bundled', 0, 0, 2000000)
  `;
  const free = { ...dollar, model: 'free-model', system: 'server-1' };
  // The bar from 10:00 holds all of the first Session and the end of the second.
  await addSession(h.db.sql, {
    ...free,
    id: 'inside',
    requests: [-1.9 * HOUR_S, { at: -1.8 * HOUR_S, model: 'unknown' }],
  });
  await addSession(h.db.sql, {
    ...free,
    id: 'across',
    requests: [-2.5 * HOUR_S, -1.7 * HOUR_S, { at: -1.6 * HOUR_S, model: 'unknown' }],
  });

  const overview = await readAgentsOverview(h.db.sql, {
    now: NOW,
    range: 'today',
    timeZone: 'UTC',
  });

  const { buckets, cells } = overview.chart;
  const stacks = barStacks(cells, buckets.length, 'model', breakdownRows(overview, 'model'));
  expect(stacks[9]?.totals).toEqual({ pricedCostUsd: 0, requests: 1, unpricedRequests: 0 });
  expect(stacks[10]?.totals).toEqual({ pricedCostUsd: 0, requests: 4, unpricedRequests: 2 });
  expect(overview.today).toEqual({ pricedCostUsd: 0, requests: 5, unpricedRequests: 2 });
});

const requestsExamined = (sql: SQL, read: (tx: SQL) => Promise<unknown>) =>
  sql.begin(async (tx) => {
    const examined = async () => {
      const [row]: { examined: number }[] = await tx`
        SELECT (sum(pg_stat_get_xact_tuples_returned(c.oid)))::int AS examined
        FROM pg_class c
        WHERE c.oid = 'projected_requests'::regclass
           OR c.oid IN (SELECT indexrelid FROM pg_index
                        WHERE indrelid = 'projected_requests'::regclass)
      `;
      return row?.examined ?? 0;
    };
    await tx`SET LOCAL enable_seqscan = off`;
    const before = await examined();
    await read(tx);
    return (await examined()) - before;
  });

test('today and 30d charts examine only in-range requests, not a resumed Session’s year-old history', async () => {
  await using h = await start();
  const HISTORY = 500;
  await addSession(h.db.sql, {
    ...dollar,
    id: 'resumed',
    requests: [-365 * 24 * HOUR_S, -HOUR_S],
    system: 'server-1',
  });
  await h.db.sql`
    INSERT INTO projected_requests (harness, parser_version, system, source, session_id,
                                    request_id, at, model, input_tokens, output_tokens,
                                    cache_read_tokens, cache_write_tokens, generation, byte_offset)
    SELECT harness, parser_version, system, source, session_id, 'history-' || n,
           at + n * interval '1 minute', model, input_tokens, output_tokens,
           cache_read_tokens, cache_write_tokens, generation, 10000 + n
    FROM projected_requests, generate_series(1, ${HISTORY}) n
    WHERE request_id = 'resumed-0'
  `;
  await refreshSessionInsight(h.db.sql, { budgetMs: Number.POSITIVE_INFINITY });
  await h.db.sql`ANALYZE projected_requests`;

  for (const range of ['today', '30d'] as const) {
    const period =
      range === 'today'
        ? todayPeriod(NOW, 'UTC')
        : { from: new Date(NOW - 30 * DAY_MS), to: new Date(NOW) };
    // oxlint-disable-next-line no-await-in-loop -- sequential stats check on one DB.
    const count = await requestsExamined(h.db.sql, (tx) =>
      readCostChart(tx, {
        now: NOW,
        period,
        range,
        timeZone: 'UTC',
        whole: readSessionDetails(tx, period).then(({ whole }) => whole),
      }),
    );
    expect(count).toBeLessThan(HISTORY / 10);
  }
});
