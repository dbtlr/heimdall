import { beforeAll, describe, expect, test } from 'bun:test';

import { NOW, push, report, startHub, storeToken, timeline, unpair } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';

import { rowStatus } from '../lib/fleet-board.ts';
import { tileOrder, tileStatus } from '../lib/fleet-tile.ts';
import { homeFigures, homeVerdict } from '../lib/home.ts';
import { countingSql } from './counting-sql.ts';
import { readFleetBoard } from './fleet-board.ts';
import { readHome } from './home.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const GIB = 1024 ** 3;

const { addCondition, addSession } = timeline(NOW);
const at = (ms: number) => new Date(ms);
const tokenOf = (system: string) => `${system.split('-')[0] ?? system}-token`;
const pair = (h: Hub, system: string) =>
  storeToken(h.db.sql, { pairedAt: NOW, system, token: tokenOf(system) });
const board = (h: Hub, { timeZone = 'Europe/Berlin' }: { timeZone?: string | null } = {}) =>
  readFleetBoard(h.db.sql, { now: NOW, timeZone: timeZone ?? undefined, unpaired: false });

beforeAll(async () => {
  await using _h = await startHub();
}, 60_000);

const check = (service: string, state: string) => ({
  check: 'supervisor',
  detail: 'Observed supervisor or health state',
  service,
  since: NOW - HOUR,
  state,
});

const hear = async (
  h: Hub,
  system: string,
  { down = [], times = [NOW], up = [] }: { down?: string[]; times?: number[]; up?: string[] } = {},
) => {
  h.clock.now = NOW;
  const response = await push(
    h.hub,
    {
      ...report(system, times),
      checks: {
        services: [
          ...up.map((name) => check(name, 'up')),
          ...down.map((name) => check(name, 'stopped')),
        ],
      },
      records: {
        records: [...up, ...down].map((name) => ({
          kind: 'service',
          name,
          record: { name, supervisor: 'systemd', unit: `${name}.service` },
        })),
        unreadable: [],
      },
    },
    { token: tokenOf(system) },
  );
  expect(response.status).toBe(200);
};

// A request each minute from `from` to `to`, in seconds from NOW.
const minutes = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => (from + index) * 60);

const runAt = (exitStatus: number, ago: number) =>
  JSON.stringify({
    exitStatus,
    finished: new Date(NOW - ago).toISOString(),
    started: new Date(NOW - ago - MINUTE).toISOString(),
  });

// A job record, and, with `runs`, its latest run and latest success.
const recordJob = async (
  h: Hub,
  system: string,
  name: string,
  runs?: { latest: number; success?: number },
) => {
  const record = JSON.stringify({ name, schedule: [{ hour: 3, minute: 0 }], scheduler: 'cron' });
  await h.db.sql`
    INSERT INTO mirrored_records (system, kind, name, record)
    VALUES (${system}, 'job', ${name}, ${record}::text::jsonb)
  `;
  if (runs === undefined) {
    return;
  }
  await h.db.sql`
    INSERT INTO run_sets (system, sent_at, received_at)
    VALUES (${system}, ${at(NOW)}, ${at(NOW)}) ON CONFLICT DO NOTHING
  `;
  await h.db.sql`
    INSERT INTO mirrored_runs (system, job, latest_run, latest_success)
    VALUES (${system}, ${name}, ${runAt(runs.latest === 0 ? 0 : 1, HOUR)}::text::jsonb,
      ${runs.success === undefined ? null : runAt(0, runs.success)}::text::jsonb)
  `;
};

const addPrice = (h: Hub) => h.db.sql`
  INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
  VALUES ('test-model', '2020-01-01', 'bundled', 1, 2, 2000000)
`;

describe('readFleetBoard', () => {
  test('counts match phone Home on the same fixture and clock: asleep, quiet, never seen, restart note', async () => {
    await using h = await startHub();
    await hear(h, 'server-1', { down: ['api'], up: ['web', 'db'] });
    await hear(h, 'laptop-1', { up: ['web'] });
    await pair(h, 'edge-1');
    await h.db
      .sql`UPDATE systems SET sleeps = true, last_seen_at = ${at(NOW - 3 * HOUR)} WHERE name = 'laptop-1'`;
    await addCondition(h.db.sql, {
      kind: 'service_down',
      raisedAt: -HOUR / 1000,
      subject: 'api',
      system: 'server-1',
    });
    await addCondition(h.db.sql, {
      kind: 'service_restarted',
      level: 'note',
      raisedAt: -60,
      subject: 'web',
      system: 'server-1',
    });

    const home = await readHome(h.db.sql, { now: NOW, timeZone: 'Europe/Berlin', unpaired: false });
    const fleet = await board(h);
    const figures = homeFigures(home);

    expect(fleet.summary.systems).toEqual({
      asleep: 1,
      neverSeen: 1,
      paired: 3,
      reporting: figures.awake,
      stale: 0,
    });
    expect(fleet.summary.services).toMatchObject({
      down: 1,
      lastKnown: 1,
      restarted: 1,
      total: figures.services,
      unknown: figures.servicesUnknown,
      up: figures.servicesUp,
    });
    expect(homeVerdict(home).level).toBe('alert');
    expect(fleet.summary.open).toEqual({ alert: 1, note: 1, warning: 0 });
    const server = fleet.systems.find(({ name }) => name === 'server-1');
    expect(server?.services).toEqual({
      down: 1,
      lastKnown: 0,
      restarted: 1,
      total: 3,
      unknown: 0,
      up: 2,
    });
    expect(fleet.systems.find(({ name }) => name === 'laptop-1')).toMatchObject({
      asleep: true,
      services: { lastKnown: 1, up: 1 },
    });
  });

  test('a quiet System that does not sleep is stale, its Vitals are not current, and its Services are unknown, not up', async () => {
    await using h = await startHub();
    await hear(h, 'server-1', { up: ['web'] });
    await h.db
      .sql`UPDATE systems SET sleeps = false, last_seen_at = ${at(NOW - 3 * HOUR)} WHERE name = 'server-1'`;

    const fleet = await board(h);
    const row = fleet.systems.find(({ name }) => name === 'server-1');
    expect(fleet.summary.systems).toMatchObject({ neverSeen: 1, reporting: 0, stale: 1 });
    expect(row?.latest?.current).toBe(false);
    expect(row?.services).toMatchObject({ unknown: 1, up: 0 });
  });

  test('a recent contact without new Vitals leaves the same old reading on Fleet and Home', async () => {
    await using h = await startHub();
    await hear(h, 'server-1', { times: [NOW - 3 * HOUR] });
    const row = (await board(h)).systems.find(({ name }) => name === 'server-1');
    expect(row?.lastSeenAt).toBe(NOW);
    expect(row?.latest).toMatchObject({ current: false, t: NOW - 3 * HOUR });
    const home = await readHome(h.db.sql, { now: NOW, unpaired: false });
    const tile = tileOrder(home.lanes, home.attention, NOW).find(
      ({ lane }) => lane.name === 'server-1',
    );
    if (tile === undefined || row === undefined) {
      throw new Error('Expected server-1 in both views');
    }
    expect(tileStatus(tile, NOW)).toEqual(rowStatus(row));
  });

  test('no paired System gives an empty board, not zeros read as health', async () => {
    await using h = await startHub();
    await unpair(h.db.sql, 'server-1');
    await unpair(h.db.sql, 'laptop-1');
    const fleet = await board(h);
    expect(fleet.systems).toEqual([]);
    expect(fleet.summary.systems.paired).toBe(0);
    expect(fleet.exceptions).toEqual({ omitted: 0, shown: [] });
    expect(fleet.disks.outlook).toEqual([]);
  });

  test('unpaired history stays out of every count and exception, and is listed only when asked', async () => {
    await using h = await startHub();
    await hear(h, 'server-1', { up: ['web'] });
    await hear(h, 'laptop-1', { down: ['api'] });
    await addCondition(h.db.sql, {
      kind: 'service_down',
      raisedAt: -60,
      subject: 'api',
      system: 'laptop-1',
    });
    await unpair(h.db.sql, 'laptop-1');

    const without = await board(h);
    expect(without.unpaired).toEqual([]);
    expect(without.unpairedCount).toBe(1);
    expect(without.exceptions.shown).toEqual([]);
    expect(without.summary.services).toMatchObject({ down: 0, total: 1 });

    const withIt = await readFleetBoard(h.db.sql, {
      now: NOW,
      timeZone: 'Europe/Berlin',
      unpaired: true,
    });
    expect(withIt.unpaired.map(({ name }) => name)).toEqual(['laptop-1']);
    expect(withIt.systems.map(({ name }) => name)).toEqual(['server-1']);
    expect(withIt.exceptions.shown).toEqual([]);
  });

  test('a failing job shows its latest success, or says it never succeeded, or that no runs were sent', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await recordJob(h, 'server-1', 'backup', { latest: 1, success: 5 * HOUR });
    await recordJob(h, 'server-1', 'prune', { latest: 1 });
    await hear(h, 'laptop-1');
    await recordJob(h, 'laptop-1', 'sync');
    for (const [system, subject] of [
      ['server-1', 'backup'],
      ['server-1', 'prune'],
      ['laptop-1', 'sync'],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- sequential fixture setup.
      await addCondition(h.db.sql, { kind: 'job_failing', raisedAt: -3600, subject, system });
    }

    const { exceptions } = await board(h);
    const success = (job: string) =>
      exceptions.shown.find(({ item }) => item.subject === job)?.lastSuccess;
    expect(success('backup')).toEqual({ at: NOW - 5 * HOUR - MINUTE, kind: 'at' });
    expect(success('prune')).toEqual({ kind: 'never' });
    expect(success('sync')).toEqual({ kind: 'unreported' });
  });

  test('runs over budget or unreadable leave a job without a held success unreported, not never', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await hear(h, 'laptop-1');
    await recordJob(h, 'server-1', 'backup');
    await recordJob(h, 'laptop-1', 'sync');
    await h.db.sql`
      INSERT INTO run_sets (system, sent_at, received_at, over_budget_bytes)
      VALUES ('server-1', ${at(NOW)}, ${at(NOW)}, 2000000)
    `;
    await h.db.sql`
      INSERT INTO run_sets (system, sent_at, received_at, unreadable)
      VALUES ('laptop-1', ${at(NOW)}, ${at(NOW)}, '["sync"]'::jsonb)
    `;

    const { jobs } = await board(h);
    const success = (job: string) => jobs.recent.find(({ name }) => name === job)?.lastSuccess;
    expect(success('backup')).toEqual({ kind: 'unreported' });
    expect(success('sync')).toEqual({ kind: 'unreported' });
  });

  test('exceptions list alerts before warnings, leave notes out, and count what the cap omits', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    for (let index = 0; index < 11; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential fixture setup.
      await addCondition(h.db.sql, {
        kind: 'low_disk',
        level: index === 0 ? 'alert' : 'warning',
        raisedAt: -index - 60,
        subject: `/m${String(index)}`,
        system: 'server-1',
      });
    }
    await addCondition(h.db.sql, {
      kind: 'pending_update',
      level: 'note',
      raisedAt: -60,
      subject: 'x',
      system: 'server-1',
    });

    const { exceptions, summary } = await board(h);
    expect(exceptions.shown).toHaveLength(8);
    expect(exceptions.omitted).toBe(3);
    expect(exceptions.shown[0]?.item.level).toBe('alert');
    expect(exceptions.shown.map(({ item }) => item.level)).toEqual([
      'alert',
      ...Array<'warning'>(7).fill('warning'),
    ]);
    expect(summary.open).toEqual({ alert: 1, note: 1, warning: 10 });
  });

  test('a row colors its CPU by CPU Conditions only, and its disk by the mount a Low disk Condition names', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    const [reading] = report('laptop-1', [NOW]).samples;
    const disks = [
      { mount: '/', totalBytes: 100 * GIB, usedBytes: 50 * GIB },
      { mount: '/scratch', totalBytes: 100 * GIB, usedBytes: 70 * GIB },
    ];
    const heard = await push(
      h.hub,
      { ...report('laptop-1', []), samples: [{ ...reading, disks }] },
      { token: tokenOf('laptop-1') },
    );
    expect(heard.status).toBe(200);
    await addCondition(h.db.sql, {
      kind: 'job_failing',
      raisedAt: -60,
      subject: 'backup',
      system: 'server-1',
    });
    await addCondition(h.db.sql, {
      kind: 'high_cpu',
      level: 'warning',
      raisedAt: -60,
      subject: '',
      system: 'laptop-1',
    });
    await addCondition(h.db.sql, {
      kind: 'low_disk',
      level: 'alert',
      raisedAt: -60,
      subject: '/',
      system: 'laptop-1',
    });

    const { systems } = await board(h);
    const row = (name: string) => systems.find((system) => system.name === name);
    expect(row('server-1')?.levels).toEqual({});
    expect(row('server-1')?.open).toEqual({ alert: 1, warning: 0 });
    expect(row('laptop-1')?.levels).toEqual({ cpu: 'warning', disk: 'alert' });
    expect(row('laptop-1')?.disk?.mount).toBe('/');
  });

  test('asked for every exception or disk outlook, the board lifts that cap alone', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await h.db.sql`DELETE FROM disk_rollups`;
    for (let index = 0; index < 11; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential fixture setup.
      await addCondition(h.db.sql, {
        kind: 'low_disk',
        level: 'warning',
        raisedAt: -index - 60,
        subject: `/m${String(index)}`,
        system: 'server-1',
      });
      // oxlint-disable-next-line no-await-in-loop -- sequential fixture setup.
      await h.db.sql`INSERT INTO disk_rollups (system, mount, bucket, total_max, used_max)
        VALUES ('server-1', ${`/m${String(index)}`}, ${at(NOW)}, ${100 * GIB}, ${10 * GIB})`;
    }
    const read = (all: { disks?: boolean; exceptions?: boolean }) =>
      readFleetBoard(h.db.sql, { all, now: NOW, timeZone: 'Europe/Berlin', unpaired: false });

    const capped = await read({});
    expect([capped.exceptions.shown.length, capped.exceptions.omitted]).toEqual([8, 3]);
    expect([capped.disks.outlook.length, capped.disks.omitted]).toEqual([6, 5]);
    const exceptions = await read({ exceptions: true });
    expect([exceptions.exceptions.shown.length, exceptions.exceptions.omitted]).toEqual([11, 0]);
    expect(exceptions.disks.omitted).toBe(5);
    const disks = await read({ disks: true });
    expect([disks.disks.outlook.length, disks.disks.omitted]).toEqual([11, 0]);
    expect(disks.exceptions.omitted).toBe(3);
  });

  test("today's cost by project keeps unpriced requests visible and sums the omitted projects", async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await addPrice(h);
    const dollar = { inputTokens: 1_000_000, model: 'test-model', outputTokens: 0 };
    await addSession(h.db.sql, {
      ...dollar,
      firstCwd: '/work/alpha',
      id: 'a',
      requests: [-3600],
      system: 'server-1',
    });
    await addSession(h.db.sql, {
      ...dollar,
      firstCwd: '/work/beta',
      id: 'b',
      requests: [{ at: -3000, model: 'unpriced-model' }],
      system: 'server-1',
    });
    for (let index = 0; index < 6; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential fixture setup.
      await addSession(h.db.sql, {
        ...dollar,
        firstCwd: `/work/p${String(index)}`,
        id: `p${String(index)}`,
        requests: [-1200 - index],
        system: 'server-1',
      });
    }

    const { agents } = await board(h);
    expect(agents?.projects).toHaveLength(6);
    expect(agents?.omitted.projects).toBe(2);
    const all = [...(agents?.projects ?? [])];
    const requests =
      all.reduce((sum, p) => sum + p.requests, 0) + (agents?.omitted.totals.requests ?? 0);
    expect(requests).toBe(agents?.today.requests ?? -1);
    const beta = all.find(({ project }) => project === 'beta') ?? { unpricedRequests: 0 };
    expect(
      beta.unpricedRequests === 1 || (agents?.omitted.totals.unpricedRequests ?? 0) === 1,
    ).toBe(true);
    expect(agents?.today.unpricedRequests).toBe(1);
  });

  test('a running Session names its project on its System and no time zone leaves agents out', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await hear(h, 'laptop-1');
    await addSession(h.db.sql, {
      firstCwd: '/work/alpha',
      id: 'live',
      requests: [-3600, -30],
      system: 'server-1',
    });

    const fleet = await board(h);
    expect(fleet.systems.find(({ name }) => name === 'server-1')?.projects).toEqual({
      names: ['alpha'],
      omitted: 0,
    });
    expect(fleet.systems.find(({ name }) => name === 'laptop-1')?.projects).toEqual({
      names: [],
      omitted: 0,
    });
    expect(fleet.summary.running).toBe(1);
    const noZone = await board(h, { timeZone: null });
    expect(noZone.agents).toBeUndefined();
    expect(noZone.summary.running).toBeUndefined();
    expect(noZone.systems.find(({ name }) => name === 'server-1')?.projects.names).toEqual([
      'alpha',
    ]);
  });

  test('disk outlook is an estimate from the Hub limits, and says why a mount has none', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await h.db.sql`DELETE FROM disk_rollups`;
    const rows = Array.from({ length: 4 * 24 + 1 }, (_, hour) => ({
      bucket: new Date(NOW - 4 * DAY + hour * HOUR),
      mount: '/data',
      system: 'server-1',
      total_max: 100 * GIB,
      used_max: Math.round((50 + (hour / 24) * 2) * GIB),
    }));
    await h.db.sql`INSERT INTO disk_rollups ${h.db.sql(rows)}`;
    await h.db.sql`INSERT INTO disk_rollups (system, mount, bucket, total_max, used_max)
      VALUES ('server-1', '/new', ${at(NOW)}, ${100 * GIB}, ${10 * GIB})`;

    const { disks } = await board(h);
    const [data, fresh] = disks.outlook;
    expect(data).toMatchObject({ mount: '/data', system: 'server-1' });
    expect(data?.forecast.kind).toBe('growing');
    expect(fresh).toMatchObject({
      forecast: { kind: 'none', reason: 'few-readings' },
      mount: '/new',
    });
    expect(disks.withoutForecast).toBe(1);
  });

  test("a reporting System's outlook counts from now, though its newest rollup bucket began minutes ago", async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await h.db.sql`DELETE FROM disk_rollups`;
    const rows = Array.from({ length: 3 * 24 }, (_, hour) => ({
      bucket: new Date(NOW - 4 * MINUTE - (3 * 24 - 1 - hour) * HOUR),
      mount: '/data',
      system: 'server-1',
      total_max: 100 * GIB,
      used_max: Math.round((50 + hour / 24) * GIB),
    }));
    await h.db.sql`INSERT INTO disk_rollups ${h.db.sql(rows)}`;

    const [data] = (await board(h)).disks.outlook;
    expect(data).toMatchObject({ asOf: NOW, fromNewestReading: false, mount: '/data' });
  });

  test('Trends reads paired Session stretches over the six hours in the same snapshot, and Systems reads none', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    // A continuous stretch can start more than a day before the left edge.
    const start = -32 * 60;
    await addSession(h.db.sql, {
      id: 'crossing',
      requests: minutes(start, -340),
      system: 'server-1',
    });
    await addSession(h.db.sql, {
      harness: 'codex',
      id: 'inside',
      requests: minutes(-60, -50),
      system: 'server-1',
    });
    await addSession(h.db.sql, { id: 'before', requests: minutes(-500, -490), system: 'server-1' });
    await addSession(h.db.sql, { id: 'elsewhere', requests: minutes(-60, -50), system: 'build-1' });

    const systems = await board(h);
    expect(systems.systems.map(({ name }) => name)).toEqual(['laptop-1', 'server-1']);
    expect(systems.systems.filter(({ stretches }) => stretches !== undefined)).toEqual([]);

    const trends = await readFleetBoard(h.db.sql, {
      now: NOW,
      timeZone: 'Europe/Berlin',
      unpaired: false,
      view: 'trends',
    });
    const [laptop, server] = trends.systems;
    expect(laptop?.stretches).toEqual([]);
    expect(server?.stretches).toEqual([
      { endedAt: NOW - 340 * MINUTE, harness: 'claude-code', startedAt: NOW + start * MINUTE },
      { endedAt: NOW - 50 * MINUTE, harness: 'codex', startedAt: NOW - 60 * MINUTE },
    ]);
    // The summary and exceptions beside the chart are the Systems view's.
    expect(trends.summary).toEqual(systems.summary);
    expect(trends.exceptions).toEqual(systems.exceptions);
  });

  test('executes a constant number of SQL statements regardless of fleet size', async () => {
    await using h = await startHub();
    const populate = async (system: string) => {
      await hear(h, system, { down: ['api'], up: ['web'] });
      await recordJob(h, system, 'backup', { latest: 1, success: 5 * HOUR });
      await addSession(h.db.sql, { id: `${system}-now`, requests: [-DAY / 1000, -30], system });
      await h.db.sql`INSERT INTO disk_rollups (system, mount, bucket, total_max, used_max)
        VALUES (${system}, '/', ${at(NOW - 2 * DAY)}, ${100 * GIB}, ${10 * GIB}),
               (${system}, '/', ${at(NOW)}, ${100 * GIB}, ${14 * GIB})`;
      await addCondition(h.db.sql, {
        kind: 'job_failing',
        raisedAt: -60,
        subject: 'backup',
        system,
      });
    };
    const statementsFor = async (view: 'systems' | 'trends' = 'systems') => {
      const counted = countingSql(h.db.sql);
      await readFleetBoard(counted.sql, {
        now: NOW,
        timeZone: 'Europe/Berlin',
        unpaired: false,
        view,
      });
      return counted.statements();
    };

    await populate('server-1');
    await populate('laptop-1');
    const two = await statementsFor();
    const twoTrends = await statementsFor('trends');
    for (const system of ['edge-1', 'db-1', 'build-1', 'mini-1']) {
      // oxlint-disable-next-line no-await-in-loop -- sequential fixture setup.
      await pair(h, system);
      // oxlint-disable-next-line no-await-in-loop -- sequential fixture setup.
      await populate(system);
    }
    expect((await board(h)).systems).toHaveLength(6);
    expect(await statementsFor()).toBe(two);
    expect(two).toBeGreaterThan(0);
    // Trends adds one statement for every System's stretches, not one each.
    expect(twoTrends).toBe(two + 1);
    expect(await statementsFor('trends')).toBe(twoTrends);
  });

  test("Home's tile and Fleet's row give a quiet System the same status when it stops reporting or a Service has no check", async () => {
    await using h = await startHub();
    h.clock.now = NOW;
    const response = await push(
      h.hub,
      {
        ...report('server-1', [NOW]),
        checks: { services: [] },
        records: {
          records: [
            {
              kind: 'service',
              name: 'web',
              record: { name: 'web', supervisor: 'systemd', unit: 'web.service' },
            },
          ],
          unreadable: [],
        },
      },
      { token: tokenOf('server-1') },
    );
    expect(response.status).toBe(200);
    const statuses = async () => {
      const home = await readHome(h.db.sql, { now: NOW, unpaired: false });
      const tile = tileOrder(home.lanes, home.attention, NOW).find(
        ({ lane }) => lane.name === 'server-1',
      );
      const row = (await board(h)).systems.find(({ name }) => name === 'server-1');
      return {
        row: row === undefined ? undefined : rowStatus(row),
        tile: tile === undefined ? undefined : tileStatus(tile, NOW),
      };
    };

    const unchecked = { mark: 'unknown', words: '1 Service unknown' } as const;
    expect(await statuses()).toEqual({ row: unchecked, tile: unchecked });

    await h.db.sql`UPDATE systems SET sleeps = false, last_seen_at = ${at(NOW - 5 * MINUTE)}
      WHERE name = 'server-1'`;
    const quiet = { mark: 'unknown', words: 'Not reporting' } as const;
    expect(await statuses()).toEqual({ row: quiet, tile: quiet });
  });
});
