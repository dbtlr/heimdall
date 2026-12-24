import { beforeAll, expect, test } from 'bun:test';

import { tempHome } from '@heimdall/service/testing';
import { SQL } from 'bun';

import { collectScale, refreshWithHistory, summarizePasses } from './scale-history.ts';
import type { RefreshPass } from './scale-history.ts';
import { configArgs, hubConfig, invoke } from './testing/cli.ts';
import { purgeSystem } from './testing/hub.ts';
import { migratedDatabase, startTestServer } from './testing/postgres.ts';
import { timeline } from './testing/timeline.ts';
import { deleteTranscripts } from './transcripts.ts';

beforeAll(startTestServer, 60_000);

test('only a continuous wait starting at the third failure has a set-aside time', async () => {
  await using db = await migratedDatabase();
  const { sql } = db;
  await sql`INSERT INTO stale_sessions (harness,system,source,session_id,stretches,totals,attempts)
    VALUES ('codex','laptop-1','codex','s',true,true,2)`;
  const [third] =
    await sql`UPDATE stale_sessions SET attempts = attempts + 1 RETURNING set_aside_at`;
  expect(third.set_aside_at).toBeInstanceOf(Date);
  expect(await sql`UPDATE stale_sessions SET attempts = 4 RETURNING set_aside_at`).toEqual([third]);
  await sql`SELECT mark_sessions_stale(ARRAY['codex'],ARRAY['laptop-1'],ARRAY['codex'],ARRAY['s'],true,true)`;
  expect(await sql`SELECT attempts, set_aside_at FROM stale_sessions`).toEqual([
    { attempts: 0, set_aside_at: null },
  ]);
});

const midnight = Date.parse('2026-12-12T00:00:00Z');
const { addSession } = timeline(midnight);

test('archive volume follows visible requests across conversations, moves, re-derivation and purge before refresh', async () => {
  await using db = await migratedDatabase();
  const { sql } = db;
  await sql`INSERT INTO systems (name,last_seen_at) VALUES ('laptop-1',now())`;
  await addSession(sql, { id: 'a', requests: [1, 2], subagentRequests: [3, 4] });
  await addSession(sql, { id: 'b', requests: [5] });
  const volume = () => sql`SELECT requests, max_requests FROM scale_request_volume`;
  expect(await volume()).toEqual([{ max_requests: 4, requests: 5 }]);
  await sql`UPDATE projected_requests SET session_id='b' WHERE agent_id IS NOT NULL`;
  expect(await volume()).toEqual([{ max_requests: 3, requests: 5 }]);
  await sql`INSERT INTO rederiving_sessions VALUES ('claude-code','laptop-1','claude-code','b')`;
  expect(await volume()).toEqual([{ max_requests: 2, requests: 2 }]);
  await sql`DELETE FROM rederiving_sessions`;
  await sql`UPDATE current_parsers SET version = 2`;
  expect(await volume()).toEqual([{ max_requests: 0, requests: 0 }]);
  await purgeSystem(sql, { system: 'laptop-1', transcripts: true });
  expect(await sql`SELECT session_id FROM projected_request_counts`).toEqual([]);
});

test('a failed observation warns and leaves a gap without undoing refresh work', async () => {
  await using db = await migratedDatabase({ fresh: true });
  await using home = await tempHome();
  const { sql } = db;
  const warnings: string[] = [];
  const refresh = refreshWithHistory(sql, (message) => warnings.push(message), home.path);
  await refresh();
  await sql`ALTER VIEW scale_queue RENAME TO unavailable_queue`;
  await sql`INSERT INTO stale_sessions (harness,system,source,session_id,stretches,totals)
    VALUES ('codex','laptop-1','codex','gone',true,true)`;
  await refresh();
  expect(await sql`SELECT * FROM stale_sessions`).toEqual([]);
  expect(warnings).toHaveLength(1);
  await sql`ALTER VIEW unavailable_queue RENAME TO scale_queue`;
  await sql`ALTER FUNCTION pick_stale_sessions(jsonb,integer) RENAME TO unavailable`;
  const restarted = refreshWithHistory(sql, (message) => warnings.push(message), home.path);
  expect(await restarted().catch((error: unknown) => error)).toBeInstanceOf(Error);
  expect(
    await sql`SELECT id::int,ordinal,outcome,budget_ms,eligible FROM scale_passes ORDER BY id`,
  ).toEqual([
    { budget_ms: 10000, eligible: 0, id: 1, ordinal: 1, outcome: 'success' },
    { budget_ms: 10000, eligible: 0, id: 3, ordinal: 1, outcome: 'abort' },
  ]);
});

test.each([
  ['during refresh', 'pick_stale_sessions', 2],
  ['after ID reservation', 'nextval', 1],
] as const)(
  'a loss on another Hub %s leaves the gap in the correct position',
  async (_, statement, firstId) => {
    await using db = await migratedDatabase();
    await using home = await tempHome();
    const warnings: string[] = [];
    const warn = (message: string) => warnings.push(message);
    const client = new SQL(db.url.href);
    const lose = refreshWithHistory(client, warn, home.path);
    await client.close();

    // Delay the response from PostgreSQL until the other Hub has lost a pass.
    let delayed = false;
    const afterLoss = async (rows: unknown) => {
      expect(await lose().catch((error: unknown) => error)).toBeInstanceOf(Error);
      return rows;
    };
    const overlap = new Proxy(db.sql, {
      apply: (query, receiver, args: [TemplateStringsArray, ...unknown[]]) => {
        const result = Reflect.apply(query, receiver, args);
        if (delayed || !args[0].join('').includes(statement)) {
          return result;
        }
        delayed = true;
        return Promise.resolve(result).then(afterLoss);
      },
    });
    await refreshWithHistory(overlap, warn, home.path)();
    await refreshWithHistory(db.sql, warn, home.path)();
    expect(await db.sql`SELECT id::int FROM scale_passes ORDER BY id`).toEqual([
      { id: firstId },
      { id: 3 },
    ]);
    expect(warnings).toHaveLength(1);
  },
);

test('serve recovers a pending gap once and only for the affected database', async () => {
  await using db = await migratedDatabase();
  await using other = await migratedDatabase({ fresh: true });
  await using home = await tempHome();
  const warnings: string[] = [];
  const warn = (message: string) => warnings.push(message);
  const client = new SQL(db.url.href);
  const fail = refreshWithHistory(client, warn, home.path);
  await client.close();
  expect(await fail().catch((error: unknown) => error)).toBeInstanceOf(Error);
  expect(await fail().catch((error: unknown) => error)).toBeInstanceOf(Error);

  await refreshWithHistory(other.sql, warn, home.path)();
  expect(await other.sql`SELECT id::int FROM scale_passes`).toEqual([{ id: 1 }]);
  await using config = await hubConfig(db);
  const { code } = await invoke(['serve', ...configArgs(config)], { env: { HOME: home.path } });
  expect(code).toBe(130);
  await refreshWithHistory(db.sql, warn, home.path)();
  expect(await db.sql`SELECT id::int FROM scale_passes ORDER BY id`).toEqual([
    { id: 2 },
    { id: 3 },
  ]);
  expect(warnings).toHaveLength(2);
});

// Check both midnights. The neighboring finishes establish coverage only.
const minute = 60_000;
const day = 1440 * minute;

test('a loss before ID allocation survives restart and breaks coverage on both sides of midnight', async () => {
  await using db = await migratedDatabase();
  await using home = await tempHome();
  const { sql } = db;
  const warnings: string[] = [];
  const warn = (message: string) => warnings.push(message);
  // Surround the restart with continuous one-minute observations, including
  // the neighboring finishes that establish coverage at the outer boundaries.
  const fill = (start: number, count: number) => sql`
    INSERT INTO scale_passes (hub_run,ordinal,finished_at,elapsed_ms,budget_ms,outcome,eligible,set_aside,pending_ranges)
    SELECT ${crypto.randomUUID()}, i+1, ${new Date(start)}::timestamptz + i*interval '1 minute',
           10000,10000,'success',1,0,0
    FROM generate_series(0,${count - 1}::int) i ORDER BY i`;
  await fill(midnight - day - 30000, 1440);
  const client = new SQL(db.url.href);
  const first = refreshWithHistory(client, warn, home.path);
  await first();
  await client.close();
  expect(await first().catch((error: unknown) => error)).toBeInstanceOf(Error);
  expect(warnings).toHaveLength(1);
  await refreshWithHistory(sql, warn, home.path)();
  await sql`UPDATE scale_passes SET finished_at = ${new Date(midnight)}::timestamptz
    + CASE WHEN id=1441 THEN -interval '30 seconds' ELSE interval '30 seconds' END WHERE id>=1441`;
  await fill(midnight + 90000, 1440);
  await collectScale(sql, midnight + day + 2 * minute, warn);
  expect(
    await sql`
    SELECT day::text, value, quality FROM scale_daily
    WHERE statistic='abort' AND day>='2026-12-11' ORDER BY day`,
  ).toEqual([
    { day: '2026-12-11', quality: 'lower_bound', value: 0 },
    { day: '2026-12-12', quality: 'lower_bound', value: 0 },
  ]);
  expect(
    await sql`
    SELECT statistic, value, quality FROM scale_daily WHERE day='2026-12-12'
    AND statistic IN ('longest_pressure_run','sessions','success') ORDER BY statistic`,
  ).toEqual([
    { quality: 'lower_bound', statistic: 'longest_pressure_run', value: 1439 },
    { quality: 'complete', statistic: 'sessions', value: 0 },
    { quality: 'lower_bound', statistic: 'success', value: 1440 },
  ]);
});

const passes = (): RefreshPass[] =>
  Array.from({ length: 1442 }, (_, i) => ({
    budget_ms: 10000,
    elapsed_ms: 10000,
    eligible: 1,
    finished_at: new Date(midnight + i * minute - 30000),
    hub_run: 'one',
    id: i + 1,
    ordinal: i + 1,
    outcome: 'success' as const,
  }));

test('a restart at 70 seconds preserves coverage but ends a pressure run carried across midnight', () => {
  const rows = passes();
  for (const [index, row] of rows.slice(721).entries()) {
    row.hub_run = 'two';
    row.ordinal = index + 1;
    row.finished_at = new Date(row.finished_at.getTime() + 10000);
  }
  expect(summarizePasses(midnight, rows, 7)).toMatchObject({
    complete: true,
    longest: 727,
    success: 1440,
    trailing: 720,
  });
  const gap = rows.map((p, i) =>
    i === 721 ? { ...p, finished_at: new Date(p.finished_at.getTime() + 1) } : p,
  );
  expect(summarizePasses(midnight, gap, 7).complete).toBe(false);
  expect(summarizePasses(midnight, rows.slice(1), 7)).toMatchObject({
    complete: false,
    longest: 720,
  });
  expect(summarizePasses(midnight, rows.slice(0, -1), 7).complete).toBe(false);
});

test('a clock reversal across midnight counts each finish once and breaks pressure on both days', () => {
  const rows = passes();
  const boundary = midnight + day;
  rows.push({
    budget_ms: 10000,
    elapsed_ms: 10000,
    eligible: 1,
    finished_at: new Date(boundary - 5000),
    hub_run: 'one',
    id: 1443,
    ordinal: 1443,
    outcome: 'abort',
  });
  const next = passes();
  for (const row of next.slice(1)) {
    row.finished_at = new Date(row.finished_at.getTime() + day);
    row.id += 1442;
    row.ordinal += 1442;
    rows.push(row);
  }
  const first = summarizePasses(midnight, rows, 0);
  expect(first).toMatchObject({
    abort: 1,
    covered: false,
    longest: 1440,
    success: 1440,
    trailing: 1,
  });
  expect(summarizePasses(boundary, rows, first.trailing)).toMatchObject({
    abort: 0,
    covered: false,
    // The measured abort after the clock step starts a fresh run across midnight.
    longest: 1441,
    success: 1441,
  });
});

test('a measured abort qualifies on budget and backlog but makes pressure incomplete', () => {
  const rows = passes();
  for (const row of rows.slice(4)) {
    row.eligible = 0;
  }
  const abort = (ms: number) => {
    const pass = rows[2];
    if (!pass) {
      throw new Error('Missing pass');
    }
    return rows.with(2, { ...pass, elapsed_ms: ms, outcome: 'abort' });
  };
  expect(summarizePasses(midnight, abort(30000), 0)).toMatchObject({
    abort: 1,
    complete: false,
    longest: 3,
    peak_ms: 30000,
    trailing: 0,
  });
  expect(summarizePasses(midnight, abort(10), 0).longest).toBe(1);
  const lost = passes();
  for (const row of lost.slice(3)) {
    row.ordinal += 1;
  }
  for (const row of lost.slice(4)) {
    row.eligible = 0;
  }
  expect(summarizePasses(midnight, lost, 0)).toMatchObject({ complete: false, longest: 2 });
  expect(summarizePasses(midnight, [], 5)).toMatchObject({
    complete: false,
    longest: 0,
    trailing: 0,
  });
});

test('catch-up carries runs oldest first and samples the archive only once for the latest night', async () => {
  await using db = await migratedDatabase();
  const { sql } = db;
  await sql`INSERT INTO systems (name,last_seen_at) VALUES ('laptop-1',now())`;
  await addSession(sql, { id: 's', requests: [1, 2], subagentRequests: [3] });
  await sql`INSERT INTO parse_progress (harness,parser_version,generation,session_id,parsed_through,held_seen) VALUES ('claude-code',1,1,'s',0,0)`;
  await sql`INSERT INTO scale_passes (hub_run,ordinal,finished_at,elapsed_ms,budget_ms,outcome,eligible,set_aside,pending_ranges)
    SELECT '00000000-0000-4000-8000-000000000001',i,${new Date(midnight)}::timestamptz + (i-3)*interval '30 seconds',10000,10000,'session_failure',1,0,0
    FROM generate_series(1,4) i`;
  const now = midnight + day + 2 * minute;
  const collect = (time: number) =>
    collectScale(sql, time, (message) => {
      throw new Error(message);
    });
  await collect(now);
  expect(
    await sql`SELECT day::text, value,quality FROM scale_daily WHERE statistic='longest_pressure_run' ORDER BY day`,
  ).toEqual([
    { day: '2026-12-11', quality: 'lower_bound', value: 2 },
    { day: '2026-12-12', quality: 'lower_bound', value: 4 },
  ]);
  await deleteTranscripts(sql, { now, system: 'laptop-1' });
  await collect(now + minute);
  await collect(now + day);
  expect(
    await sql`SELECT day::text,value,observed_at FROM scale_daily WHERE statistic='requests' ORDER BY day`,
  ).toEqual([
    { day: '2026-12-12', observed_at: new Date(now), value: 3 },
    { day: '2026-12-13', observed_at: new Date(now + day), value: 0 },
  ]);
  // A long outage also stopped pruning. Summarize surviving evidence first.
  await sql`INSERT INTO scale_passes (hub_run,ordinal,finished_at,elapsed_ms,budget_ms,outcome,eligible,set_aside,pending_ranges)
    VALUES ('00000000-0000-4000-8000-000000000002',1,'2026-12-14T12:00Z',12000,10000,'success',8,0,0)`;
  await collect(now + 17 * day);
  expect(
    await sql`SELECT value FROM scale_daily WHERE day='2026-12-14' AND statistic='peak_eligible'`,
  ).toEqual([{ value: 8 }]);
  expect(await sql`SELECT id FROM scale_passes`).toEqual([]);
  expect(
    await sql`SELECT value FROM scale_daily WHERE day='2026-12-12' AND statistic='max_requests'`,
  ).toEqual([{ value: 3 }]);
  await collect(now + 365 * day);
  expect(await sql`SELECT min(day)::text AS oldest FROM scale_daily`).toEqual([
    { oldest: '2026-12-13' },
  ]);
});

test('unknown waits give an age floor and a missing request sample leaves other statistics intact', async () => {
  await using db = await migratedDatabase({ fresh: true });
  const { sql } = db;
  await sql`INSERT INTO stale_sessions (harness,system,source,session_id,stretches,totals,attempts)
    SELECT 'codex','laptop-1','codex',id,true,true,3 FROM unnest(ARRAY['old','dated']) id`;
  await sql`UPDATE stale_sessions SET set_aside_at=CASE WHEN session_id='dated' THEN ${new Date(midnight)}::timestamptz END`;
  await sql`DROP VIEW scale_request_volume`;
  const warnings: string[] = [];
  await collectScale(sql, midnight + day + minute * 2, (message) => warnings.push(message));
  expect(warnings).toHaveLength(1);
  expect(
    await sql`SELECT statistic,value,quality FROM scale_daily WHERE statistic IN ('set_aside','oldest_wait_ms','sessions','requests') ORDER BY statistic`,
  ).toEqual([
    { quality: 'lower_bound', statistic: 'oldest_wait_ms', value: 86520000 },
    { quality: 'unknown', statistic: 'requests', value: null },
    { quality: 'complete', statistic: 'sessions', value: 0 },
    { quality: 'complete', statistic: 'set_aside', value: 2 },
  ]);
});

test('nightly levels survive retries, missing samples and expiry of the original crossing', async () => {
  await using db = await migratedDatabase({ fresh: true });
  const { sql } = db;
  const now = midnight + 2 * minute;
  const warnings: string[] = [];
  const collect = (at: number) => collectScale(sql, at, (message) => warnings.push(message));
  await sql`CREATE OR REPLACE VIEW scale_request_volume AS SELECT 30000::float8 AS requests, 30000::float8 AS max_requests`;
  await collect(now);
  await sql`DROP VIEW scale_request_volume`;
  await collect(now + minute);
  expect(warnings).toEqual([]);
  expect(
    await sql`SELECT unit, warning_limit, alert_limit, level, changed_from FROM scale_daily WHERE statistic='max_requests'`,
  ).toEqual([
    {
      alert_limit: 30000,
      changed_from: 'unknown',
      level: 'alert',
      unit: 'requests',
      warning_limit: 10000,
    },
  ]);
  await collect(now + 366 * day);
  expect(warnings).toHaveLength(1);
  expect(
    await sql`SELECT value,quality,level,changed_from,level_since,level_observed_at FROM scale_daily WHERE statistic='max_requests'`,
  ).toEqual([
    {
      changed_from: null,
      level: 'alert',
      level_observed_at: new Date(now),
      level_since: new Date(now),
      quality: 'unknown',
      value: null,
    },
  ]);
  await sql`CREATE VIEW scale_request_volume AS SELECT 10000::float8 AS requests, 10000::float8 AS max_requests`;
  await collect(now + 367 * day);
  expect(
    await sql`SELECT level,changed_from,level_since FROM scale_daily WHERE statistic='max_requests' ORDER BY day DESC LIMIT 1`,
  ).toEqual([{ changed_from: 'alert', level: 'warning', level_since: new Date(now + 367 * day) }]);
});

test('the next UTC day confirms the level even with German database dates', async () => {
  await using db = await migratedDatabase({ fresh: true });
  await using sql = new SQL({ max: 1, url: db.url.href });
  await sql`SET DateStyle = 'German, DMY'`;
  const now = midnight + 2 * day + 2 * minute;
  const collect = (at: number) =>
    collectScale(sql, at, (message) => {
      throw new Error(message);
    });
  await collect(now);
  await collect(now + day);
  expect(
    await db.sql`SELECT level, level_since, level_observed_at, changed_from FROM scale_daily
    WHERE statistic='max_requests' AND day='2026-12-14'`,
  ).toEqual([
    {
      changed_from: null,
      level: 'clear',
      level_observed_at: new Date(now + day),
      level_since: new Date(now),
    },
  ]);
});
