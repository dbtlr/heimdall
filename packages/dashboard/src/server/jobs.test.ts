import { describe, expect, test } from 'bun:test';

import { NOW, report, startHub, storeReport, timeline } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';

import { countingSql } from './counting-sql.ts';
import { readJobs } from './jobs.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const { addCondition } = timeline(NOW);
const at = (ms: number) => new Date(ms);
const daysAgo = (days: number) => NOW - days * DAY - 9 * HOUR;
const kinds = (strip: { kind: string }[] | undefined) => strip?.map(({ kind }) => kind);

const addSystem = async (h: Hub, system: string) => {
  await storeReport(h.db.sql, {
    onWarn: (message) => h.warnings.push(message),
    receivedAt: NOW,
    report: report(system, [NOW]),
    token: system === 'server-1' ? 'server-token' : 'laptop-token',
  });
  await h.db.sql`UPDATE systems SET time_zone = 'UTC' WHERE name = ${system}`;
};

const recordJob = async (
  h: Hub,
  system: string,
  name: string,
  {
    graceMinutes,
    mirroredDaysAgo = 3,
    schedule = [{ hour: 3, minute: 0 }],
  }: {
    graceMinutes?: number;
    mirroredDaysAgo?: number;
    schedule?: Record<string, number>[];
  } = {},
) => {
  const record = JSON.stringify({
    label: name,
    name,
    schedule,
    scheduler: 'launchd',
    ...(graceMinutes === undefined ? {} : { graceMinutes }),
  });
  await h.db.sql`
    INSERT INTO mirrored_records (system, kind, name, record)
    VALUES (${system}, 'job', ${name}, ${record}::text::jsonb)
  `;
  await h.db.sql`
    INSERT INTO records_first_mirrored (system, kind, name, first_mirrored_at)
    VALUES (${system}, 'job', ${name}, ${at(NOW - mirroredDaysAgo * DAY)})
  `;
};

const storeRun = (
  h: Hub,
  system: string,
  job: string,
  started: number,
  exitStatus = 0,
  receivedAt = NOW,
) =>
  h.db.sql`
    INSERT INTO job_runs (system, job, started_at, finished_at, exit_status, sent_at, received_at)
    VALUES (${system}, ${job}, ${at(started)}, ${at(started + MINUTE)}, ${exitStatus},
      ${at(receivedAt)}, ${at(receivedAt)})
  `;

const addRun = (h: Hub, system: string, job: string, days: number, exitStatus = 0) =>
  storeRun(h, system, job, daysAgo(days), exitStatus);

const mirrorRun = (h: Hub, system: string, job: string, started: number, exitStatus = 0) => {
  const run = JSON.stringify({
    exitStatus,
    finished: at(started + MINUTE).toISOString(),
    started: at(started).toISOString(),
  });
  return h.db.sql`
    INSERT INTO mirrored_runs (system, job, latest_run)
    VALUES (${system}, ${job}, ${run}::text::jsonb)
    ON CONFLICT (system, job) DO UPDATE SET latest_run = excluded.latest_run
  `;
};

describe('readJobs', () => {
  test('orders failing, overdue, then ok, builds strips, merges newer mirrored runs, and computes nextDue/wasDueAt', async () => {
    await using h = await startHub();
    await addSystem(h, 'server-1');
    for (const name of ['backup', 'rotate', 'sync']) {
      // oxlint-disable-next-line no-await-in-loop -- fixture rows.
      await recordJob(h, 'server-1', name);
    }
    // `backup` failed today in mirror only (history lags).
    await addRun(h, 'server-1', 'backup', 2);
    await addRun(h, 'server-1', 'backup', 1);
    await mirrorRun(h, 'server-1', 'backup', daysAgo(0), 1);
    await addCondition(h.db.sql, {
      kind: 'job_failing',
      raisedAt: -8 * 3600,
      subject: 'backup',
      system: 'server-1',
    });
    // `rotate` overdue since 3 days ago.
    await addRun(h, 'server-1', 'rotate', 3);
    await mirrorRun(h, 'server-1', 'rotate', daysAgo(3));
    await addCondition(h.db.sql, {
      kind: 'job_overdue',
      raisedAt: -5 * 3600,
      subject: 'rotate',
      system: 'server-1',
    });
    // `sync` failed at 03:00, then reran ok at 11:00 in mirror.
    await addRun(h, 'server-1', 'sync', 1);
    await addRun(h, 'server-1', 'sync', 0, 1);
    await mirrorRun(h, 'server-1', 'sync', NOW - HOUR);

    const { jobs } = await readJobs(h.db.sql, { now: NOW });
    expect(jobs.map(({ name, state }) => [name, state])).toEqual([
      ['backup', 'failing'],
      ['rotate', 'overdue'],
      ['sync', 'ok'],
    ]);
    expect(jobs.map(({ strip }) => kinds(strip))).toEqual([
      ['ok', 'ok', 'failed'],
      ['ok', 'missed', 'missed', 'missed'],
      ['missed', 'ok', 'failed', 'ok'],
    ]);
    expect(jobs.map(({ nextDue }) => nextDue)).toEqual(Array(3).fill(Date.UTC(2026, 9, 7, 3)));
    expect(jobs[1]?.wasDueAt).toBe(Date.UTC(2026, 9, 6, 3));
  });

  test('ignores gaps before re-recording a forgotten job, while showing gaps inside a job’s first Report', async () => {
    await using h = await startHub();
    await addSystem(h, 'server-1');
    await recordJob(h, 'server-1', 'forgotten', { mirroredDaysAgo: 1 });
    for (const days of [9, 8, 7]) {
      // oxlint-disable-next-line no-await-in-loop -- fixture rows.
      await storeRun(h, 'server-1', 'forgotten', daysAgo(days), 0, daysAgo(days));
    }
    await addRun(h, 'server-1', 'forgotten', 0);

    await recordJob(h, 'server-1', 'first-report', { mirroredDaysAgo: 2 });
    for (const days of [5, 4, 2, 1, 0]) {
      // oxlint-disable-next-line no-await-in-loop -- fixture rows.
      await storeRun(h, 'server-1', 'first-report', daysAgo(days), 0, NOW - 2 * DAY);
    }

    const { jobs } = await readJobs(h.db.sql, { now: NOW });
    expect(kinds(jobs.find(({ name }) => name === 'forgotten')?.strip)).toEqual([
      'ok',
      'ok',
      'ok',
      'ok',
    ]);
    expect(kinds(jobs.find(({ name }) => name === 'first-report')?.strip)).toEqual([
      'ok',
      'ok',
      'missed',
      'ok',
      'ok',
      'ok',
    ]);
  });

  test('does not fabricate misses before the Collector’s 90-day window for weekly/monthly jobs, even with an older kept success', async () => {
    await using h = await startHub();
    await addSystem(h, 'server-1');
    await recordJob(h, 'server-1', 'weekly', {
      mirroredDaysAgo: 365,
      schedule: [{ hour: 3, minute: 0, weekday: 2 }],
    });
    await recordJob(h, 'server-1', 'monthly', {
      mirroredDaysAgo: 730,
      schedule: [{ day: 1, hour: 3, minute: 0 }],
    });
    for (let week = 0; week < 12; week += 1) {
      // oxlint-disable-next-line no-await-in-loop -- fixture rows.
      await addRun(h, 'server-1', 'weekly', 7 * week, 1);
    }
    await addRun(h, 'server-1', 'weekly', 203);
    for (const month of [7, 8, 9]) {
      // oxlint-disable-next-line no-await-in-loop -- fixture rows.
      await storeRun(h, 'server-1', 'monthly', Date.UTC(2026, month, 1, 3));
    }

    const { jobs } = await readJobs(h.db.sql, { now: NOW });
    expect(kinds(jobs.find(({ name }) => name === 'weekly')?.strip)).toEqual([
      'ok',
      'missed',
      ...Array(12).fill('failed'),
    ]);
    expect(kinds(jobs.find(({ name }) => name === 'monthly')?.strip)).toEqual(['ok', 'ok', 'ok']);
  });

  test('handles due jobs, no-history Systems, custom graceMinutes, and overdue wasDueAt outside grace', async () => {
    await using h = await startHub();
    await addSystem(h, 'server-1');
    await addSystem(h, 'laptop-1');
    await recordJob(h, 'server-1', 'grace-long', { graceMinutes: 600 });
    await recordJob(h, 'server-1', 'prune', { mirroredDaysAgo: 2 });
    await recordJob(h, 'server-1', 'hourly', { schedule: [{ minute: 0 }] });
    await addRun(h, 'server-1', 'grace-long', 1);
    await mirrorRun(h, 'server-1', 'grace-long', daysAgo(1));
    await addRun(h, 'server-1', 'hourly', 0);
    await mirrorRun(h, 'server-1', 'hourly', daysAgo(0));
    await addCondition(h.db.sql, {
      kind: 'job_overdue',
      raisedAt: -2 * 3600,
      subject: 'hourly',
      system: 'server-1',
    });
    await recordJob(h, 'laptop-1', 'sync');
    await mirrorRun(h, 'laptop-1', 'sync', daysAgo(0));

    const { jobs } = await readJobs(h.db.sql, { now: NOW + 10 * MINUTE });
    expect(jobs.find(({ name }) => name === 'grace-long')).toMatchObject({ graceMinutes: 600 });
    expect(kinds(jobs.find(({ name }) => name === 'grace-long')?.strip)).toEqual(['missed', 'ok']);
    expect(jobs.find(({ name }) => name === 'prune')).toMatchObject({ state: 'due' });
    expect(kinds(jobs.find(({ name }) => name === 'prune')?.strip)).toEqual(['missed', 'missed']);
    expect(jobs.find(({ name }) => name === 'hourly')?.wasDueAt).toBe(NOW - HOUR);
    expect(jobs.find(({ name }) => name === 'sync')).toMatchObject({
      state: 'ok',
      strip: undefined,
    });
  });

  test('reads paired Systems only and caps strips at the newest 14 runs', async () => {
    await using h = await startHub();
    await addSystem(h, 'server-1');
    await addSystem(h, 'gone-1');
    await recordJob(h, 'server-1', 'backup');
    await recordJob(h, 'gone-1', 'backup');
    for (let hours = 0; hours < 20; hours += 1) {
      // oxlint-disable-next-line no-await-in-loop -- fixture rows.
      await storeRun(h, 'server-1', 'backup', NOW - hours * HOUR);
    }
    await mirrorRun(h, 'server-1', 'backup', NOW);

    const { jobs } = await readJobs(h.db.sql, { now: NOW });
    expect(jobs.map(({ system }) => system)).toEqual(['server-1']);
    expect(jobs[0]?.strip).toHaveLength(14);
    expect(jobs[0]?.strip?.at(-1)?.at).toBe(NOW);
  });
});

const read = (h: Hub, selection?: { job: string; system: string }) =>
  readJobs(h.db.sql, { now: NOW, selection });

describe('readJobs with a selected job', () => {
  test('returns the selected System’s actual runs, newest first, keeping a failure after its retry succeeds', async () => {
    await using h = await startHub();
    await addSystem(h, 'server-1');
    await addSystem(h, 'laptop-1');
    await recordJob(h, 'server-1', 'backup');
    await recordJob(h, 'laptop-1', 'backup');
    await storeRun(h, 'server-1', 'backup', daysAgo(2));
    // Yesterday's 03:00 went unanswered; today's failed and its retry passed.
    await storeRun(h, 'server-1', 'backup', daysAgo(0), 1);
    await mirrorRun(h, 'server-1', 'backup', daysAgo(0) + 40 * MINUTE);
    await storeRun(h, 'laptop-1', 'backup', daysAgo(0), 2);

    const { selection, jobs } = await read(h, { job: 'backup', system: 'server-1' });
    expect(selection).toEqual({
      found: true,
      job: 'backup',
      runs: [
        { exitStatus: 0, finished: daysAgo(0) + 41 * MINUTE, started: daysAgo(0) + 40 * MINUTE },
        { exitStatus: 1, finished: daysAgo(0) + MINUTE, started: daysAgo(0) },
        { exitStatus: 0, finished: daysAgo(2) + MINUTE, started: daysAgo(2) },
      ],
      system: 'server-1',
    });
    // The miss stays in the strip only, with no run to give it an exit or duration.
    expect(kinds(jobs.find(({ system }) => system === 'server-1')?.strip)).toEqual([
      'ok',
      'missed',
      'failed',
      'ok',
    ]);
  });

  test('tells a System that sends no history from a job with no runs yet, and a disappeared job from both', async () => {
    await using h = await startHub();
    await addSystem(h, 'server-1');
    await addSystem(h, 'laptop-1');
    await recordJob(h, 'server-1', 'backup');
    await recordJob(h, 'server-1', 'prune');
    await addRun(h, 'server-1', 'backup', 1);
    await recordJob(h, 'laptop-1', 'sync');
    await mirrorRun(h, 'laptop-1', 'sync', daysAgo(0));

    expect((await read(h, { job: 'prune', system: 'server-1' })).selection).toMatchObject({
      found: true,
      runs: [],
    });
    expect((await read(h, { job: 'sync', system: 'laptop-1' })).selection).toMatchObject({
      found: true,
      runs: undefined,
    });
    expect((await read(h, { job: 'sync', system: 'server-1' })).selection).toEqual({
      found: false,
      job: 'sync',
      system: 'server-1',
    });
  });

  test('caps the runs at 14 with a newer mirrored run, and adds them to the list without another statement', async () => {
    await using h = await startHub();
    await addSystem(h, 'server-1');
    await recordJob(h, 'server-1', 'backup', { schedule: [{ minute: 0 }] });
    await recordJob(h, 'server-1', 'rotate');
    for (let hours = 1; hours <= 20; hours += 1) {
      // oxlint-disable-next-line no-await-in-loop -- fixture rows.
      await storeRun(h, 'server-1', 'backup', NOW - hours * HOUR);
    }
    await mirrorRun(h, 'server-1', 'backup', NOW);
    await addRun(h, 'server-1', 'rotate', 1);
    await mirrorRun(h, 'server-1', 'rotate', daysAgo(1));

    const plain = countingSql(h.db.sql);
    const bare = await readJobs(plain.sql, { now: NOW });
    const selected = countingSql(h.db.sql);
    const { selection, ...list } = await readJobs(selected.sql, {
      now: NOW,
      selection: { job: 'backup', system: 'server-1' },
    });

    // Five statements, and the two fragments that one of them is built from.
    expect([plain.statements(), selected.statements()]).toEqual([7, 7]);
    expect(bare).toEqual(list);
    const runs = selection?.found === true ? selection.runs : undefined;
    expect(runs?.map(({ started }) => (NOW - started) / HOUR)).toEqual([...Array(14).keys()]);
    // A mirrored run the history already holds is listed once.
    expect((await read(h, { job: 'rotate', system: 'server-1' })).selection).toMatchObject({
      runs: [{ started: daysAgo(1) }],
    });
  });
});
