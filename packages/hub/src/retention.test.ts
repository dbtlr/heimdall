import { expect, test } from 'bun:test';

import { sample } from '@heimdall/schema/testing';
import { SQL } from 'bun';

import { recordRefusal } from './change-records.ts';
import { MIGRATIONS } from './migrations.ts';
import { prunePass } from './prune-pass.ts';
import { pruneApprovals, pruneServiceStops, pruneVitals } from './retention.ts';
import {
  approveDevice,
  failure,
  issueApproval,
  lockWaits,
  NOW,
  push,
  report,
  startHub,
  timeline,
  unpair,
  purgeSystem,
} from './testing/hub.ts';

const DAY = 86_400_000;
const BUILTIN = { rawVitalsDays: 14, rollupDays: 365 };
const prune = (sql: SQL, options: Partial<Parameters<typeof pruneVitals>[1]> = {}) =>
  pruneVitals(sql, { now: NOW, windows: () => BUILTIN, ...options });

const store = async (h: Awaited<ReturnType<typeof startHub>>, times: number[]) => {
  const response = await push(h.hub, report('laptop-1', times), { token: 'laptop-token' });
  expect(response.status).toBe(200);
};

const sampleTimes = async (sql: SQL) => {
  const rows: { t: Date }[] = await sql`SELECT t FROM vitals_samples ORDER BY t`;
  return rows.map((row) => row.t.getTime());
};

const vitalsBuckets = async (sql: SQL) => {
  const rows: { bucket: Date }[] = await sql`SELECT bucket FROM vitals_rollups ORDER BY bucket`;
  return rows.map((row) => row.bucket.getTime());
};

const diskBuckets = async (sql: SQL) => {
  const rows: { bucket: Date }[] =
    await sql`SELECT DISTINCT bucket FROM disk_rollups ORDER BY bucket`;
  return rows.map((row) => row.bucket.getTime());
};

test('pruning deletes raw samples older than 14 days and keeps the rest', async () => {
  await using h = await startHub();
  const cutoff = NOW - 14 * DAY;
  await store(h, [cutoff - DAY, cutoff - 1, cutoff, cutoff + 1, NOW]);

  const { pruned } = await prune(h.db.sql);

  expect(pruned.samples).toBe(2);
  expect(await sampleTimes(h.db.sql)).toEqual([cutoff, cutoff + 1, NOW]);
});

test('pruning leaves the rollups of samples it deletes within the year', async () => {
  await using h = await startHub();
  await store(h, [NOW - 20 * DAY, NOW]);

  await prune(h.db.sql);

  expect(await sampleTimes(h.db.sql)).toEqual([NOW]);
  expect(await vitalsBuckets(h.db.sql)).toEqual([NOW - 20 * DAY, NOW]);
  expect(await diskBuckets(h.db.sql)).toEqual([NOW - 20 * DAY, NOW]);
});

test('pruning deletes Vitals and disk rollups older than a year and keeps the rest', async () => {
  await using h = await startHub();
  const cutoff = NOW - 365 * DAY;
  // The cutoff is on a bucket boundary, so a sample just before it is in the
  // bucket before, and a sample at it starts the bucket the prune keeps.
  await store(h, [cutoff - 2 * DAY, cutoff - 1, cutoff, cutoff + DAY, NOW]);

  const { pruned } = await prune(h.db.sql);

  expect(pruned.vitalsRollups).toBe(2);
  expect(pruned.diskRollups).toBe(2 * sample(NOW).disks.length);
  expect(await vitalsBuckets(h.db.sql)).toEqual([cutoff, cutoff + DAY, NOW]);
  expect(await diskBuckets(h.db.sql)).toEqual([cutoff, cutoff + DAY, NOW]);
});

test('pruning an empty database deletes nothing', async () => {
  await using h = await startHub();

  expect(await prune(h.db.sql)).toEqual({
    finished: true,
    pruned: { diskRollups: 0, processRollups: 0, processSamples: 0, samples: 0, vitalsRollups: 0 },
  });
});

test('pruning goes by the windows it is given', async () => {
  await using h = await startHub();
  const [raw, rollup] = [NOW - 7 * DAY, NOW - 90 * DAY];
  await store(h, [rollup - 1, rollup, raw - 1, raw, NOW]);

  await prune(h.db.sql, { windows: () => ({ rawVitalsDays: 7, rollupDays: 90 }) });

  expect(await sampleTimes(h.db.sql)).toEqual([raw, NOW]);
  expect(await vitalsBuckets(h.db.sql)).toEqual([rollup, raw - 5 * 60_000, raw, NOW]);
});

test('small batches delete the same rows, of every System, as one statement would', async () => {
  await using h = await startHub();
  const cutoff = NOW - 14 * DAY;
  const old = Array.from({ length: 7 }, (_, index) => cutoff - 1 - (6 - index) * 60_000);
  await store(h, [...old, cutoff, NOW]);
  await push(h.hub, report('server-1', [...old, NOW]), { token: 'server-token' });

  const { finished, pruned } = await prune(h.db.sql, { batchRows: 3 });

  expect([finished, pruned.samples]).toEqual([true, 14]);
  expect(await sampleTimes(h.db.sql)).toEqual([cutoff, NOW, NOW]);
});

test('a pass that runs out of time says so, and the next one goes on from there', async () => {
  await using h = await startHub();
  const cutoff = NOW - 14 * DAY;
  await store(h, [cutoff - 3, cutoff - 2, cutoff - 1, cutoff]);
  let clock = 0;
  const elapsed = () => {
    clock += 1;
    return clock;
  };

  const cut = await prune(h.db.sql, { batchRows: 1, budgetMs: 3, elapsed });
  expect(cut).toMatchObject({ finished: false, pruned: { samples: 2 } });
  expect(await sampleTimes(h.db.sql)).toEqual([cutoff - 1, cutoff]);

  expect(await prune(h.db.sql)).toMatchObject({ finished: true, pruned: { samples: 1 } });
});

test('a window made longer while a pass runs keeps what is left', async () => {
  await using h = await startHub();
  const cutoff = NOW - 7 * DAY;
  await store(h, [cutoff - 3, cutoff - 2, cutoff - 1, cutoff]);
  let reads = 0;
  const windows = () => {
    reads += 1;
    return { rawVitalsDays: reads < 3 ? 7 : 14, rollupDays: 365 };
  };

  await prune(h.db.sql, { batchRows: 1, windows });

  expect(await sampleTimes(h.db.sql)).toEqual([cutoff - 2, cutoff - 1, cutoff]);
});

test('pruning Service stops deletes only ended stops strictly older than 90 days', async () => {
  await using h = await startHub();
  const cutoff = NOW - 90 * DAY;
  await h.db.sql`INSERT INTO systems (name) VALUES ('laptop-1') ON CONFLICT DO NOTHING`;
  for (const [time, ongoing] of [
    [cutoff - 1, false],
    [cutoff - DAY, true],
    [cutoff, false],
    [NOW, false],
  ] satisfies [number, boolean][]) {
    // oxlint-disable-next-line no-await-in-loop -- four retention boundaries.
    await h.db.sql`
      INSERT INTO service_stops (system, service, stopped_at, ongoing, restarts, sent_at, received_at)
      VALUES ('laptop-1', 'web', ${new Date(time)}, ${ongoing}, 0, ${new Date(NOW)}, ${new Date(NOW)})
    `;
  }

  expect(await pruneServiceStops(h.db.sql, NOW)).toBe(1);
  const kept: { stopped_at: Date }[] = await h.db
    .sql`SELECT stopped_at FROM service_stops ORDER BY stopped_at`;
  expect(kept.map((row) => row.stopped_at.getTime())).toEqual([cutoff - DAY, cutoff, NOW]);
});

test('pruning deletes change records older than a year and expired approval codes, and keeps devices', async () => {
  await using h = await startHub();
  const cutoff = NOW - 365 * DAY;
  h.clock.now = cutoff - 1;
  await approveDevice(h, 'iPhone');
  const refusal = { id: '1', kind: 'client', name: 'agent' } as const;
  for (const now of [cutoff - 1, cutoff]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    await recordRefusal(h.db.sql, {
      actor: refusal,
      now,
      operation: 'revoke_device',
      reason: 'No.',
    });
  }
  h.clock.now = NOW - 10 * 60_000;
  await issueApproval(h);

  expect(await pruneApprovals(h.db.sql, NOW)).toEqual({ changeRecords: 2 });

  // The refusal's latest attempt is within the year, and so is the last code issued.
  expect(await h.db.sql`SELECT operation FROM change_records ORDER BY id`).toEqual([
    { operation: 'revoke_device' },
    { operation: 'issue_approval_code' },
  ]);
  expect(await h.db.sql`SELECT id FROM approval_codes`).toHaveLength(0);
  expect(await h.db.sql`SELECT name FROM approved_devices`).toEqual([{ name: 'iPhone' }]);
});

// What the kept counts say of each table, and how many rows it has.
const counted = async (sql: SQL) => {
  const rows: { kind: string; kept: number; rows: number }[] = await sql`
    SELECT kind, sum(rows)::int AS kept, CASE kind
        WHEN 'vitals_samples' THEN (SELECT count(*) FROM vitals_samples)
        WHEN 'vitals_rollups' THEN (SELECT count(*) FROM vitals_rollups)
        WHEN 'disk_rollups' THEN (SELECT count(*) FROM disk_rollups)
        WHEN 'harness_process_samples' THEN (SELECT count(*) FROM harness_process_samples)
        ELSE (SELECT count(*) FROM harness_process_rollups)
      END::int AS rows
    FROM kept_vitals GROUP BY kind ORDER BY kind`;
  return rows;
};

test('the kept counts follow every row that a Report stores, a repeat adds none, and a prune or a purge takes', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  const old = NOW - 20 * DAY;
  await store(h, [old, old + 15_000, NOW]);
  await store(h, [old, NOW]);
  await timeline(NOW).addProcess(sql, { end: 600, pid: 1, readings: 'both', start: -600 });
  const before = await counted(sql);
  expect(before).toHaveLength(5);
  expect(before.filter(({ kept, rows }) => kept !== rows)).toEqual([]);

  await prune(sql, { batchRows: 1 });
  const after = await counted(sql);
  expect(after.find(({ kind }) => kind === 'vitals_samples')).toMatchObject({ kept: 1, rows: 1 });
  expect(after.filter(({ kept, rows }) => kept !== rows)).toEqual([]);
  expect(await sql`SELECT FROM kept_vitals WHERE rows <= 0`).toHaveLength(0);

  await unpair(sql, 'laptop-1');
  await purgeSystem(sql, { system: 'laptop-1', transcripts: false });
  expect(await counted(sql)).toEqual([]);
});

test('an upgrade counts what is already there', async () => {
  await using h = await startHub({ fresh: true });
  const { sql } = h.db;
  await store(h, [NOW - DAY, NOW]);
  const kept = () => sql`SELECT * FROM kept_vitals ORDER BY system, kind, since`;
  const before = await kept();
  const { sql: upgrade } = MIGRATIONS.find(({ version }) => version === 78)!;
  await sql.unsafe(`
    DROP TABLE kept_vitals;
    DROP FUNCTION count_kept_samples, count_kept_rollups, count_kept_process_samples,
      count_kept_process_rollups CASCADE;`);
  await sql.begin((tx) => tx.unsafe(upgrade));
  expect([...(await kept())]).toEqual([...before]);
});

// The Hub's whole prune, with both windows short enough that one old reading is past each.
const pruneAll = (sql: SQL) => {
  const windows = { rawVitalsDays: 14, rollupDays: 14 };
  return prunePass({
    now: () => NOW,
    retention: {
      current: () => windows,
      inForce: () => ({ value: windows }),
      refresh: () => Promise.resolve(true),
    },
    signal: new AbortController().signal,
    sql,
    status: {
      pass: async (_name, task) => {
        await task();
      },
    },
  }).run();
};

// Runs `during` while a monitoring purge of laptop-1 has deleted its history and not
// committed, on a pool whose statements give up soon, then rolls the purge back. The
// purge waits for the Hub settings, which it takes last.
const whilePurging = async (
  h: Awaited<ReturnType<typeof startHub>>,
  during: (sql: SQL) => Promise<void>,
) => {
  const lock = await h.db.sql.reserve();
  const impatient = new SQL(h.db.url.href, { connection: { statement_timeout: 2000 } });
  await lock`BEGIN`;
  await lock`SELECT FROM hub_settings_areas FOR UPDATE`;
  const purged = failure(purgeSystem(h.db.sql, { system: 'laptop-1', transcripts: false }));
  try {
    await lockWaits(h.db.sql, 1);
    await during(impatient);
  } finally {
    await h.db.sql`
      SELECT pg_cancel_backend(pid) FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    await purged;
    await lock`ROLLBACK`;
    await lock.release();
    await impatient.close();
  }
};

test('a prune leaves out a System that is being purged, and a later one deletes its rows', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  const old = NOW - 20 * DAY;
  await store(h, [old]);
  await push(h.hub, report('server-1', [old]), { token: 'server-token' });
  for (const system of ['laptop-1', 'server-1']) {
    // oxlint-disable-next-line no-await-in-loop -- one process each.
    await timeline(NOW).addProcess(sql, {
      end: -20 * 86_400,
      pid: 1,
      readings: 'both',
      start: -20 * 86_400 - 60,
      system,
    });
    // What a pass that was cut off leaves of an hour it emptied.
    // oxlint-disable-next-line no-await-in-loop -- one row each.
    await sql`INSERT INTO kept_vitals VALUES (${system}, 'vitals_samples', ${new Date(old - DAY)}, 0)`;
    // One Service stop and one job run past their 90 days, and the 14 later runs that stay.
    // oxlint-disable-next-line no-await-in-loop -- one statement each.
    await sql`
      INSERT INTO service_stops (system, service, stopped_at, ongoing, restarts, sent_at, received_at)
      SELECT ${system}, 'web', at - interval '91 days', false, 0, at, at
      FROM (SELECT ${new Date(NOW)}::timestamptz AS at) now`;
    // oxlint-disable-next-line no-await-in-loop -- one statement each.
    await sql`
      INSERT INTO job_runs (system, job, started_at, finished_at, exit_status, sent_at, received_at)
      SELECT ${system}, 'backup', t, t, 0, t, t
      FROM generate_series(${new Date(NOW - 91 * DAY)}::timestamptz,
        ${new Date(NOW - 63 * DAY)}::timestamptz, interval '2 days') t`;
  }
  // How many rows of each table, and of the kept counts, a System has.
  const held = async (system: string) => {
    const [row]: Record<string, number>[] = await sql`
      SELECT
        (SELECT count(*)::int FROM vitals_samples WHERE system = ${system}) AS samples,
        (SELECT count(*)::int FROM vitals_rollups WHERE system = ${system}) AS vitals,
        (SELECT count(*)::int FROM disk_rollups WHERE system = ${system}) AS disks,
        (SELECT count(*)::int FROM harness_process_samples s
          JOIN harness_processes p ON p.id = s.process WHERE p.system = ${system}) AS readings,
        (SELECT count(*)::int FROM harness_process_rollups r
          JOIN harness_processes p ON p.id = r.process WHERE p.system = ${system}) AS rollups,
        (SELECT count(*)::int FROM kept_vitals WHERE system = ${system} AND rows = 0) AS emptied,
        (SELECT count(*)::int FROM service_stops WHERE system = ${system}) AS stops,
        (SELECT count(*)::int - 14 FROM job_runs WHERE system = ${system}) AS runs`;
    return Object.values(row ?? {});
  };
  await unpair(sql, 'laptop-1');
  const before = await held('laptop-1');
  expect(before.every((count) => count > 0)).toBe(true);

  await whilePurging(h, async (impatient) => {
    await pruneAll(impatient);
    expect(await held('server-1')).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });
  expect(await held('laptop-1')).toEqual(before);

  await pruneAll(sql);
  expect(await held('laptop-1')).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
});
