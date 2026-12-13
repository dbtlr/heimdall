import { expect, test } from 'bun:test';

import { startHub } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import {
  StatisticsDailyReadSchema,
  StatisticsPassesReadSchema,
  StatisticsReadSchema,
} from '@heimdall/schema';

import { Route as DailyRoute } from '../routes/api.v1.statistics_.daily.ts';
import { Route as PassesRoute } from '../routes/api.v1.statistics_.passes.ts';
import { STATISTICS } from './scale-types.ts';
import { statisticsAnswer, statisticsDailyAnswer, statisticsPassesAnswer } from './statistics.ts';

const RUN = '5f0c8e9a-3b7d-4c1e-9a2f-6d8b1e4c7a90';

const rethrow = (error: unknown) => {
  throw error;
};

const json = async (response: Response) => {
  expect(response.status).toBe(200);
  return response.json();
};

const latest = async (h: Hub, now: number) =>
  StatisticsReadSchema.parse(
    await json(
      await statisticsAnswer({
        database: () => Promise.resolve(h.db.sql),
        now,
        onError: rethrow,
      }),
    ),
  );

const daily = async (h: Hub, query: string) =>
  StatisticsDailyReadSchema.parse(
    await json(
      await statisticsDailyAnswer({
        database: () => Promise.resolve(h.db.sql),
        onError: rethrow,
        url: new URL(`http://dashboard.test/api/v1/statistics/daily${query}`),
      }),
    ),
  );

const passes = async (h: Hub, query: string) =>
  StatisticsPassesReadSchema.parse(
    await json(
      await statisticsPassesAnswer({
        database: () => Promise.resolve(h.db.sql),
        onError: rethrow,
        url: new URL(`http://dashboard.test/api/v1/statistics/passes${query}`),
      }),
    ),
  );

test('latest lists every statistic with its own newest reading, and says how far the Hub has summarized', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  const empty = await latest(h, Date.UTC(2026, 11, 13, 12));
  expect(empty.summarizedThrough).toBeNull();
  expect(empty.statistics.every((s) => s.latest === null)).toBe(true);

  await sql`INSERT INTO scale_daily
    (day, statistic, observed_at, quality, value, unit, warning_limit, alert_limit, level,
     level_since, level_observed_at, changed_from) VALUES
    ('2026-12-11','max_requests','2026-12-12 00:05Z','complete',12480,'requests',10000,30000,
     'warning','2026-12-12 00:05Z','2026-12-12 00:05Z','clear'),
    ('2026-12-12','max_requests','2026-12-13 00:05Z','unknown',null,'requests',10000,30000,
     'warning','2026-12-12 00:05Z','2026-12-12 00:05Z',null),
    ('2026-12-11','sessions','2026-12-12 00:05Z','complete',812,'sessions',null,null,
     'unevaluated',null,null,null),
    ('2026-12-12','success','2026-12-13 00:05Z','complete',5700,'passes',null,null,
     'unevaluated',null,null,null),
    ('2026-12-12','trailing','2026-12-13 00:05Z','complete',1,'passes',null,null,
     'unevaluated',null,null,null)`;

  const read = await latest(h, Date.UTC(2026, 11, 13, 12));
  expect(read.statistics.map((s) => s.statistic)).toEqual([...STATISTICS]);
  expect(read).toMatchObject({
    expectedThrough: '2026-12-12',
    pending: false,
    summarizedThrough: '2026-12-12',
  });
  const of = (name: string) => read.statistics.find((s) => s.statistic === name)?.latest;
  expect(of('max_requests')).toEqual({
    alertLimit: 30000,
    changedFrom: null,
    day: '2026-12-12',
    level: 'warning',
    levelObservedAt: '2026-12-12T00:05:00.000Z',
    levelSince: '2026-12-12T00:05:00.000Z',
    observedAt: '2026-12-13T00:05:00.000Z',
    quality: 'unknown',
    statistic: 'max_requests',
    unit: 'requests',
    value: null,
    warningLimit: 10000,
  });
  // A missed point sample keeps the statistic's own last reading.
  expect(of('sessions')).toMatchObject({ day: '2026-12-11', value: 812 });
  expect(of('requests')).toBeNull();

  // Before tonight's first chance, yesterday is not yet due.
  expect(await latest(h, Date.UTC(2026, 11, 14, 0, 30))).toMatchObject({
    expectedThrough: '2026-12-12',
    pending: true,
  });
  expect(await latest(h, Date.UTC(2026, 11, 14, 2))).toMatchObject({
    expectedThrough: '2026-12-13',
    pending: false,
    summarizedThrough: '2026-12-12',
  });
});

test('daily readings page in day and code-unit order, filter by statistic and days, and leave gaps', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  // 40 days of every statistic: 520 readings, so two pages.
  await sql`INSERT INTO scale_daily (day, statistic, observed_at, quality, value)
    SELECT d::date, s, d + interval '1 day 5 minutes', 'complete', 1
    FROM generate_series('2026-11-01'::timestamptz, '2026-12-10', interval '1 day') d,
      unnest(${[...STATISTICS]}::text[]) s`;
  await sql`DELETE FROM scale_daily WHERE day = '2026-11-20' AND statistic = 'sessions'`;

  const first = await daily(h, '?unknown=&unknown=x');
  expect(first.readings).toHaveLength(500);
  expect(first.readings.slice(0, 3).map((r) => r.statistic)).toEqual([
    'abort',
    'eligible',
    'longest_pressure_run',
  ]);
  expect(first.next).not.toBeNull();
  const second = await daily(h, `?after=${first.next}`);
  expect(second.next).toBeNull();
  const keys = [...first.readings, ...second.readings].map((r) => `${r.day}.${r.statistic}`);
  expect(keys).toHaveLength(519);
  expect(new Set(keys).size).toBe(519);
  expect(keys).toEqual(keys.toSorted());

  const sessions = await daily(h, '?statistic=sessions&from=2026-11-19&to=2026-11-21');
  expect(sessions.readings.map((r) => r.day)).toEqual(['2026-11-19', '2026-11-21']);
  expect(sessions.next).toBeNull();
  // Every day that exists is a day, the years 0 to 99 included.
  expect((await daily(h, '?statistic=sessions&from=0050-01-01')).readings).toHaveLength(39);
});

test('passes read a bounded range in execution order, a page at a time', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  // 1,001 passes 15 s apart from noon, plus one just before and one at `to`.
  await sql`INSERT INTO scale_passes
    (hub_run, ordinal, finished_at, elapsed_ms, budget_ms, outcome, eligible, set_aside, pending_ranges)
    SELECT ${RUN}::uuid, n, '2026-12-12 12:00Z'::timestamptz + n * interval '15 seconds',
      10012.5, 10000, CASE WHEN n = 1 THEN 'session_failure' ELSE 'success' END, 37, 1, 0
    FROM generate_series(-1, 1001) n`;
  const range = '?from=2026-12-12T12:00:00Z&to=2026-12-12T16:10:15Z';

  const first = await passes(h, range);
  expect(first.passes).toHaveLength(1000);
  expect(first.passes[1]).toEqual({
    budgetMs: 10000,
    elapsedMs: 10012.5,
    eligible: 37,
    finishedAt: '2026-12-12T12:00:15.000Z',
    hubRun: RUN,
    ordinal: 1,
    outcome: 'session_failure',
    pendingRanges: 0,
    setAside: 1,
  });
  const second = await passes(h, `${range}&after=${first.next}`);
  expect(second.next).toBeNull();
  expect([...first.passes, ...second.passes].map((p) => p.ordinal)).toEqual(
    Array.from({ length: 1001 }, (_, n) => n),
  );
});

// A database no refused request may reach.
const unread = () => Promise.reject(new Error('read'));

test('bad parameters answer 400 in plain text before reading the database', async () => {
  const refused = {
    daily: [
      '?statistic=trailing',
      '?statistic=sessions&statistic=requests',
      '?from=',
      '?from=2026-02-30',
      '?to=2026-12-1',
      '?from=2026-12-02&to=2026-12-01',
      '?after=2026-02-30.sessions',
      '?after=2026-12-01.trailing',
      '?after=2026-12-01',
    ],
    passes: [
      '',
      '?from=2026-12-12T00:00Z',
      '?from=2026-12-12&to=2026-12-13',
      '?from=2026-12-12T00:00Z&to=2026-12-12T00:00Z',
      '?from=2026-12-01T00:00Z&to=2026-12-15T00:00:01Z',
      '?from=2026-12-12T00:00Z&to=2026-12-13T00:00Z&after=0',
      '?from=2026-12-12T00:00Z&to=2026-12-13T00:00Z&after=01',
      '?from=2026-12-12T00:00Z&to=2026-12-13T00:00Z&after=9223372036854775808',
    ],
  };
  const answers = await Promise.all([
    ...refused.daily.map(async (query) => {
      const url = new URL(`http://dashboard.test/api/v1/statistics/daily${query}`);
      return [
        query,
        await statisticsDailyAnswer({ database: unread, onError: rethrow, url }),
      ] as const;
    }),
    ...refused.passes.map(async (query) => {
      const url = new URL(`http://dashboard.test/api/v1/statistics/passes${query}`);
      return [
        query,
        await statisticsPassesAnswer({ database: unread, onError: rethrow, url }),
      ] as const;
    }),
  ]);
  for (const [query, response] of answers) {
    expect([query, response.status]).toEqual([query, 400]);
    expect(response.headers.get('content-type')).toContain('text/plain');
  }
});

const ask = (Route: typeof DailyRoute | typeof PassesRoute, path: string) => {
  const handlers = Route.options.server?.handlers;
  const handler = typeof handlers === 'object' ? handlers.GET : undefined;
  return (handler as (ctx: { request: Request }) => Promise<Response>)({
    request: new Request(`http://dashboard.test/api/v1/statistics/${path}`),
  });
};

test('routes pass the request query to their answers', async () => {
  const responses = await Promise.all([
    ask(DailyRoute, 'daily?from=x'),
    ask(PassesRoute, 'passes'),
  ]);
  expect(responses.map((response) => response.status)).toEqual([400, 400]);
});

test('a database that cannot be read answers 503 and reaches the error log', async () => {
  const errors: unknown[] = [];
  const response = await statisticsAnswer({
    database: () => Promise.reject(new Error('No database URL')),
    now: Date.UTC(2026, 11, 13),
    onError: (error) => errors.push(error),
  });
  expect(response.status).toBe(503);
  expect(await response.text()).toBe('The dashboard cannot answer right now; try again later.');
  expect(errors).toEqual([new Error('No database URL')]);
});
