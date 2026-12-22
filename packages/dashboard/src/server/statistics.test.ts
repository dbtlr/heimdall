import { expect, test } from 'bun:test';

import { startHub } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import {
  HubRefreshPassesReadSchema,
  HubStatisticsDailyReadSchema,
  StatisticsDailyReadSchema,
  StatisticsPassesReadSchema,
  StatisticsReadSchema,
} from '@heimdall/schema';

import { Route as DailyRoute } from '../routes/api.v1.statistics_.daily.ts';
import { Route as PassesRoute } from '../routes/api.v1.statistics_.passes.ts';
import { connectTo, textOf } from './mcp-testing.ts';
import { STATISTICS } from './scale-types.ts';
import { readScale } from './scale.ts';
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
  await using mcp = await connectTo(h, Date.UTC(2026, 11, 11, 12));
  const continued = await mcp.client.callTool({
    arguments: { after: first.next },
    name: 'hub_statistics_daily',
  });
  expect(continued.structuredContent).toMatchObject({
    next: null,
    omitted: { readings: 0 },
    readings: second.readings,
  });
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
  await using mcp = await connectTo(h);
  const continued = await mcp.client.callTool({
    arguments: { after: first.next, from: '2026-12-12T12:00:00Z', to: '2026-12-12T16:10:15Z' },
    name: 'hub_refresh_passes',
  });
  expect(continued.structuredContent).toMatchObject({
    next: null,
    omitted: { passes: 0 },
    passes: second.passes,
    summary: { passes: 1001 },
  });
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

test('hub_statistics shares Doctor and the API’s latest evidence while collection is pending', async () => {
  await using h = await startHub();
  const now = Date.UTC(2026, 11, 14, 0, 30);
  await h.db.sql`INSERT INTO scale_daily (day, statistic, observed_at, quality, value, unit)
    VALUES ('2026-12-12','peak_ms','2026-12-13 00:05Z','lower_bound',12000,'ms')`;
  await using mcp = await connectTo(h, now);
  const result = await mcp.client.callTool({ arguments: {}, name: 'hub_statistics' });
  const doctor = await readScale(h.db.sql, { now, range: '7d', statistic: 'peak_ms' });
  expect(result.structuredContent).toEqual({
    ...(await latest(h, now)),
    now: new Date(now).toISOString(),
  });
  expect(JSON.parse(textOf(result))).toEqual(result.structuredContent);
  expect(result.structuredContent).toMatchObject({ expectedThrough: '2026-12-12', pending: true });
  expect(doctor?.latest).toMatchObject([{ quality: 'lower_bound', unit: 'ms', value: 12000 }]);
});

test('daily gaps start with Doctor’s first day across statistics and skip pending days', async () => {
  await using h = await startHub();
  const now = Date.UTC(2026, 11, 14, 0, 30);
  await using mcp = await connectTo(h, now);
  const query = { from: '2026-01-01', statistic: 'sessions', to: '2026-12-13' };
  const read = async () =>
    (await mcp.client.callTool({ arguments: query, name: 'hub_statistics_daily' }))
      .structuredContent;
  expect(await read()).toMatchObject({ gaps: [], readings: [] });
  await h.db.sql`INSERT INTO scale_daily (day, statistic, observed_at, quality, value) VALUES
    ('2026-12-08','requests','2026-12-09 00:05Z','complete',20),
    ('2026-12-10','sessions','2026-12-11 00:05Z','complete',1),
    ('2026-12-12','sessions','2026-12-13 00:05Z','unknown',null)`;
  const doctor = await readScale(h.db.sql, { now, range: '7d', statistic: 'sessions' });
  expect(doctor?.from).toBe(Date.UTC(2026, 11, 8));
  expect(await read()).toEqual({
    ...(await daily(h, '?statistic=sessions')),
    expectedThrough: '2026-12-12',
    gaps: [
      { from: '2026-12-08', statistic: 'sessions', to: '2026-12-09' },
      { from: '2026-12-11', statistic: 'sessions', to: '2026-12-11' },
    ],
    now: new Date(now).toISOString(),
    omitted: { gaps: 0, readings: 0 },
    pending: true,
    summarizedThrough: '2026-12-12',
  });
});

test('daily cursors cross interfaces without moving or reordering the capped gaps', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h, Date.UTC(2026, 11, 21, 12));
  // 40 days of alternating readings and gaps for all 13 statistics.
  await h.db.sql`INSERT INTO scale_daily (day, statistic, observed_at, quality, value)
    SELECT date '2026-11-11'+d, s, now(), 'complete', 1
    FROM generate_series(0,38,2) d, unnest(${[...STATISTICS]}::text[]) s`;
  const page = async (args: Record<string, string>) =>
    HubStatisticsDailyReadSchema.parse(
      (await mcp.client.callTool({ arguments: args, name: 'hub_statistics_daily' }))
        .structuredContent,
    );
  const first = await page({});
  expect(first.omitted).toEqual({ gaps: 160, readings: 160 });
  expect(first.gaps).toHaveLength(100);
  expect(first.gaps[0]).toEqual({
    from: '2026-11-12',
    statistic: 'max_requests',
    to: '2026-11-12',
  });
  expect(first.gaps[20]?.statistic).toBe('sessions');
  const api = await daily(h, `?after=${first.next}`);
  const second = await page({ after: first.next ?? '' });
  expect(second.readings).toEqual(api.readings.slice(0, 100));
  expect(second.gaps).toEqual(first.gaps);
  expect(second.omitted).toEqual({ gaps: 160, readings: 60 });
  const last = await page({ after: second.next ?? '' });
  expect(last.readings).toEqual(api.readings.slice(100));
  expect(last.next).toBeNull();
  expect(last.omitted).toEqual({ gaps: 160, readings: 0 });
});

test('refresh pages share API cursors and count whole-window outcomes and losses across a page boundary', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h);
  const input = { from: '2026-12-12T13:00+01:00', to: '2026-12-12T13:00Z' };
  const page = async (after?: string) =>
    HubRefreshPassesReadSchema.parse(
      (await mcp.client.callTool({ arguments: { ...input, after }, name: 'hub_refresh_passes' }))
        .structuredContent,
    );
  await h.db.sql`INSERT INTO scale_passes
    (hub_run, ordinal, finished_at, elapsed_ms, budget_ms, outcome, eligible, set_aside, pending_ranges)
    SELECT CASE WHEN n=201 THEN '11111111-1111-1111-1111-111111111111'::uuid ELSE ${RUN}::uuid END,
      CASE WHEN n=201 THEN 12 WHEN n>=200 THEN n+3 ELSE n END,
      '2026-12-12 12:00Z'::timestamptz + n * interval '1 second',100,10000,
      CASE n WHEN 1 THEN 'session_failure' WHEN 200 THEN 'abort' ELSE 'success' END,1,0,0
    FROM generate_series(-1,201) n`;
  const first = await page();
  expect(first.passes).toHaveLength(200);
  expect(first.from).toBe('2026-12-12T12:00:00.000Z');
  expect(first.to).toBe('2026-12-12T13:00:00.000Z');
  expect(first.summary).toEqual({
    hubRuns: 2,
    outcomes: { abort: 1, session_failure: 1, success: 200 },
    passes: 202,
    skippedOrdinals: 3,
  });
  expect(first.omitted.passes).toBe(2);
  const second = await page(first.next ?? '');
  expect(second.summary).toEqual(first.summary);
  expect(second.omitted.passes).toBe(0);
  expect(second.next).toBeNull();
  expect(second.passes).toEqual(
    (await passes(h, `?from=2026-12-12T12:00Z&to=2026-12-12T13:00Z&after=${first.next}`)).passes,
  );
});

test('the statistics tools refuse invalid inputs with the API’s reason and refuse an unmigrated Hub', async () => {
  await using h = await startHub({ fresh: true });
  await using mcp = await connectTo(h);
  const window = { from: '2026-12-01T00:00Z', to: '2026-12-02T00:00Z' };
  const check = async (name: string, args: Record<string, string>, reason?: string) => {
    const result = await mcp.client.callTool({ arguments: args, name });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    if (reason !== undefined) {
      expect(textOf(result)).toBe(reason);
    }
  };
  const compare = async (kind: 'daily' | 'passes', args: Record<string, string>) => {
    const answer = kind === 'daily' ? statisticsDailyAnswer : statisticsPassesAnswer;
    const response = await answer({
      database: unread,
      onError: rethrow,
      url: new URL(`http://dashboard.test/?${new URLSearchParams(args)}`),
    });
    expect(response.status).toBe(400);
    await check(
      kind === 'daily' ? 'hub_statistics_daily' : 'hub_refresh_passes',
      args,
      await response.text(),
    );
  };
  await Promise.all([
    check('hub_statistics', { system: 'server-1' }),
    check('hub_statistics_daily', { statistic: 'trailing' }),
    check('hub_statistics_daily', { from: '2026-12-1' }),
    check('hub_refresh_passes', { from: window.from }),
    compare('daily', { from: '2026-02-30' }),
    compare('daily', { from: '2026-12-03', to: '2026-12-01' }),
    compare('daily', { after: 'bad' }),
    compare('daily', { after: '' }),
    compare('passes', { ...window, from: '' }),
    compare('passes', { ...window, to: '2026-12-16T00:00Z' }),
    compare('passes', { ...window, to: window.from }),
    compare('passes', { ...window, to: '2026-12-02' }),
    compare('passes', { ...window, after: '01' }),
  ]);
  await h.db.sql`ALTER TABLE scale_daily RENAME COLUMN level TO old_level`;
  const upgrade = 'The Hub has not yet migrated to record scale levels; upgrade the Hub.';
  await check('hub_statistics', {}, upgrade);
  await check('hub_statistics_daily', {}, upgrade);
  await check('hub_refresh_passes', window, upgrade);
  expect(mcp.errors).toEqual([]);
});

// Refresh pass windows (HMD-419).

const OTHER_RUN = '11111111-1111-1111-1111-111111111111';

// Stores one pass per entry, in execution order.
const storePasses = async (h: Hub, stored: [ordinal: number, at: string, run?: string][]) => {
  const rows = stored.map(([ordinal, at, run = RUN]) => ({
    budget_ms: 10000,
    elapsed_ms: 100,
    eligible: 0,
    finished_at: at,
    hub_run: run,
    ordinal,
    outcome: 'success',
    pending_ranges: 0,
    set_aside: 0,
  }));
  await h.db.sql`INSERT INTO scale_passes ${h.db.sql(rows)}`;
};

type Window = { after?: string; from: string; to: string };

const callPasses = (mcp: Awaited<ReturnType<typeof connectTo>>, window: Window) =>
  mcp.client.callTool({ arguments: window, name: 'hub_refresh_passes' });

const toolPasses = async (mcp: Awaited<ReturnType<typeof connectTo>>, window: Window) =>
  HubRefreshPassesReadSchema.parse((await callPasses(mcp, window)).structuredContent);

const apiResponse = (h: Hub, window: Window) =>
  statisticsPassesAnswer({
    database: () => Promise.resolve(h.db.sql),
    onError: rethrow,
    url: new URL(`http://dashboard.test/api/v1/statistics/passes?${new URLSearchParams(window)}`),
  });

// The ordinals the API and the tool both list for a window.
const ordinalsIn = async (h: Hub, mcp: Awaited<ReturnType<typeof connectTo>>, window: Window) => {
  const api = await passes(h, `?${new URLSearchParams(window)}`);
  const tool = await toolPasses(mcp, window);
  expect(tool.passes).toEqual(api.passes);
  return api.passes.map((pass) => pass.ordinal);
};

// 12:00:01 with the fraction given.
const atOneSecond = (fraction: string) => `2026-12-12T12:00:01${fraction}Z`;

test('a pass window compares its bounds at the precision the caller wrote', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h);
  await storePasses(h, [[1, '2026-12-12T12:00:01.000Z']]);
  const read = (from: string, to: string) =>
    ordinalsIn(h, mcp, { from: atOneSecond(from), to: atOneSecond(to) });

  expect(await read('.000500', '.002')).toEqual([]);
  expect(await read('', '.000500')).toEqual([1]);
  // Finer than PostgreSQL holds: the stored instant is still before `from`.
  expect(await read('.0000001', '.002')).toEqual([]);
  expect(await read('', '.0000001')).toEqual([1]);
});

test('a pass window narrower than a millisecond returns the passes inside it', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h);
  await storePasses(h, [
    [1, '2026-12-12T12:00:01.000Z'],
    [2, '2026-12-12T12:00:01.000500Z'],
  ]);
  const window = { from: '2026-12-12T12:00:01.000100Z', to: '2026-12-12T12:00:01.000900Z' };

  expect(await ordinalsIn(h, mcp, window)).toEqual([2]);
});

test('a pass window includes from and excludes to, written with an offset', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h);
  await storePasses(h, [
    [1, '2026-12-12T12:00:00Z'],
    [2, '2026-12-12T12:00:01Z'],
  ]);
  const window = { from: '2026-12-12T13:00:00+01:00', to: '2026-12-12T13:00:01+01:00' };

  expect(await ordinalsIn(h, mcp, window)).toEqual([1]);
});

test('a pass window is at most 14 days at full precision', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h);
  const from = '2026-12-01T00:00:00.000500Z';
  const longest = { from, to: '2026-12-15T00:00:00.000500Z' };
  const tooLong = { from, to: '2026-12-15T00:00:00.000501Z' };
  const reason = 'Give a to later than from and at most 14 days after it.';

  expect(await ordinalsIn(h, mcp, longest)).toEqual([]);
  const api = await apiResponse(h, tooLong);
  expect([api.status, await api.text()]).toEqual([400, reason]);
  const tool = await callPasses(mcp, tooLong);
  expect([tool.isError, textOf(tool)]).toEqual([true, reason]);
});

test('hub_refresh_passes states the window it applied, to the millisecond unless finer', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h);

  expect(
    await toolPasses(mcp, { from: '2026-12-12T13:00+01:00', to: '2026-12-12T13:00:00.5Z' }),
  ).toMatchObject({ from: '2026-12-12T12:00:00.000Z', to: '2026-12-12T13:00:00.500Z' });
  expect(
    await toolPasses(mcp, {
      from: '2026-12-12T13:00:00.0005+01:00',
      to: '2026-12-12T13:00:00.1234561Z',
    }),
  ).toMatchObject({ from: '2026-12-12T12:00:00.000500Z', to: '2026-12-12T13:00:00.123457Z' });
});

test('a stored pass outside the window is not counted as skipped, and an absent one is', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h);
  // The clock stepped back before ordinal 2 and forward again after it.
  await storePasses(h, [
    [1, '2026-12-12T12:00:01Z'],
    [2, '2026-12-12T11:58:00Z'],
    [3, '2026-12-12T12:00:03Z'],
  ]);
  const window = { from: '2026-12-12T12:00Z', to: '2026-12-12T13:00Z' };

  expect(await ordinalsIn(h, mcp, window)).toEqual([1, 3]);
  expect((await toolPasses(mcp, window)).summary.skippedOrdinals).toBe(0);
  await h.db.sql`DELETE FROM scale_passes WHERE ordinal = 2`;
  expect((await toolPasses(mcp, window)).summary.skippedOrdinals).toBe(1);
});

test('skipped ordinals are counted within each Hub run and summed', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h);
  await storePasses(h, [
    [1, '2026-12-12T12:00:01Z'],
    [4, '2026-12-12T12:00:02Z'],
    [2, '2026-12-12T12:00:03Z', OTHER_RUN],
    [5, '2026-12-12T12:00:04Z', OTHER_RUN],
  ]);

  const read = await toolPasses(mcp, { from: '2026-12-12T12:00Z', to: '2026-12-12T13:00Z' });
  expect(read.summary).toMatchObject({ hubRuns: 2, skippedOrdinals: 4 });
});

test('paging a pass window returns each pass once with one summary', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h);
  // 450 passes a second apart; the clock was behind the window for every 100th.
  await h.db.sql`INSERT INTO scale_passes
    (hub_run, ordinal, finished_at, elapsed_ms, budget_ms, outcome, eligible, set_aside, pending_ranges)
    SELECT ${RUN}::uuid, n,
      '2026-12-12 12:00Z'::timestamptz + n * interval '1 second'
        - CASE WHEN n % 100 = 0 THEN interval '1 hour' ELSE interval '0' END,
      100, 10000, 'success', 0, 0, 0
    FROM generate_series(1, 450) n`;
  const window = { from: '2026-12-12T12:00Z', to: '2026-12-12T13:00Z' };

  const first = await toolPasses(mcp, window);
  const second = await toolPasses(mcp, { ...window, after: first.next ?? '' });
  const third = await toolPasses(mcp, { ...window, after: second.next ?? '' });

  expect(third.next).toBeNull();
  expect([first, second, third].flatMap((page) => page.passes.map((p) => p.ordinal))).toEqual(
    Array.from({ length: 450 }, (_, n) => n + 1).filter((n) => n % 100 !== 0),
  );
  expect([first, second, third].map((page) => page.omitted.passes)).toEqual([246, 46, 0]);
  expect(first.summary).toMatchObject({ passes: 446, skippedOrdinals: 0 });
  expect(second.summary).toEqual(first.summary);
  expect(third.summary).toEqual(first.summary);
});

test('a 14-day window over 50,000 passes reads in under a second', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h);
  // Ten Hub runs of 5,000 passes, 24 s apart, filling the retained 14 days.
  await h.db.sql`INSERT INTO scale_passes
    (hub_run, ordinal, finished_at, elapsed_ms, budget_ms, outcome, eligible, set_aside, pending_ranges)
    SELECT md5((n / 5000)::text)::uuid, n % 5000,
      '2026-12-01Z'::timestamptz + n * interval '24 seconds', 100, 10000, 'success', 0, 0, 0
    FROM generate_series(0, 49999) n`;
  await h.db.sql`ANALYZE scale_passes`;
  const window = { from: '2026-12-01T00:00Z', to: '2026-12-15T00:00Z' };

  const start = performance.now();
  const read = await toolPasses(mcp, window);
  const elapsed = performance.now() - start;

  expect(read.summary).toMatchObject({ hubRuns: 10, passes: 50_000, skippedOrdinals: 0 });
  expect(elapsed).toBeLessThan(1000);
}, 30_000);
