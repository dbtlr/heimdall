import { beforeAll, describe, expect, test } from 'bun:test';

import {
  lockWaits,
  NOW,
  parseConditionLimits,
  pruneVitals,
  push,
  report,
  startHub,
  storeConditionLimits,
  timeline,
  unpair,
} from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import { filesRecordDigest } from '@heimdall/schema';
import { sample } from '@heimdall/schema/testing';

import {
  parseDetailInput,
  parseSampleInput,
  readSample,
  readSystemDetail,
  readSystemPage,
  readSystemRecords,
} from './system-detail.ts';

// The first database in a process starts PostgreSQL and migrates the template, which takes
// seconds on a busy machine. It happens here, so no test's own limit pays for it.
beforeAll(async () => {
  await using _h = await startHub();
}, 60_000);

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const BUCKET = 5 * MINUTE;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const GIB = 1024 ** 3;

const { addCondition, addProcess, addSession } = timeline(NOW);

const every15s = (from: number, to: number) =>
  Array.from({ length: Math.floor((to - from) / 15) }, (_, i) => NOW + (from + i * 15) * SECOND);

const hear = async (
  h: Hub,
  system: string,
  { times = [NOW], ...sections }: { times?: number[]; [section: string]: unknown } = {},
) => {
  h.clock.now = NOW;
  const response = await push(
    h.hub,
    { ...report(system, times), ...sections },
    { token: `${system.split('-')[0]}-token` },
  );
  expect(response.status).toBe(200);
};

const price = (h: Hub) => h.db.sql`
  INSERT INTO model_prices (
    model, valid_from, source, input_per_mtok, output_per_mtok, context_window
  )
  VALUES ('priced-model', '2020-01-01', 'bundled', 1000000, 2000000, 100000)
`;

const detail = async (h: Hub, name = 'server-1', range: '12h' | '24h' | '6h' | '7d' = '12h') => {
  const found = await readSystemDetail(h.db.sql, { name, now: NOW, range });
  if (found === undefined) {
    throw new Error(`no detail for ${name}`);
  }
  return found;
};

const inspect = async (h: Hub, at: number | undefined) => {
  const found = await readSample(h.db.sql, { at, name: 'server-1' });
  if (found === undefined) {
    throw new Error('no sample');
  }
  return found;
};

const rollup = (h: Hub, system: string, mount: string, daysAgo: number, usedGiB: number) =>
  h.db.sql`
    INSERT INTO disk_rollups (system, bucket, mount, used_max, total_max)
    VALUES (${system}, ${new Date(NOW - daysAgo * DAY)}, ${mount}, ${usedGiB * GIB}, ${100 * GIB})
  `;

const conditionLevels = (page: Awaited<ReturnType<typeof readSystemPage>>) =>
  page?.activity.events.flatMap((event) => (event.kind === 'condition' ? [event.level] : []));

describe('input parsing', () => {
  test('parseDetailInput and parseSampleInput apply defaults and reject invalid values', () => {
    expect(parseDetailInput({ name: 'server-1' })).toEqual({
      name: 'server-1',
      range: '12h',
      timeZone: undefined,
    });
    expect(
      parseDetailInput({ name: 'server-1', range: '1y', timeZone: 'America/Los_Angeles' }),
    ).toEqual({ name: 'server-1', range: '1y', timeZone: 'America/Los_Angeles' });
    expect(() => parseDetailInput({ range: '12h' })).toThrow('System');
    expect(() => parseDetailInput({ name: 'server-1', range: '3d' })).toThrow('3d');

    expect(parseSampleInput({ at: 5, name: 'server-1' })).toEqual({ at: 5, name: 'server-1' });
    expect(parseSampleInput({ name: 'server-1' })).toEqual({ at: undefined, name: 'server-1' });
    expect(() => parseSampleInput({ at: 'noon', name: 'server-1' })).toThrow('noon');
  });
});

describe('readSystemPage', () => {
  test('navigation lists paired Systems with Hub health, retains current unpaired System, and scopes Activity', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await hear(h, 'laptop-1');
    await addCondition(h.db.sql, {
      kind: 'low_disk',
      level: 'note',
      raisedAt: -60,
      subject: '/',
      system: 'laptop-1',
    });
    await addCondition(h.db.sql, {
      kind: 'low_disk',
      level: 'alert',
      raisedAt: -60,
      subject: '/',
      system: 'server-1',
    });

    const page = await readSystemPage(h.db.sql, { name: 'server-1', now: NOW, range: '12h' });
    expect(page?.navigation).toEqual([
      { level: undefined, name: 'laptop-1', status: 'up' },
      { level: 'alert', name: 'server-1', status: 'needs_you' },
    ]);
    expect(page?.activity.events.map(({ system }) => system)).toEqual(['server-1']);

    await unpair(h.db.sql, 'server-1');
    const retained = await readSystemPage(h.db.sql, { name: 'server-1', now: NOW, range: '12h' });
    expect(retained?.navigation).toEqual([
      { level: undefined, name: 'laptop-1', status: 'up' },
      { level: 'alert', name: 'server-1', status: 'unpaired' },
    ]);
    const other = await readSystemPage(h.db.sql, { name: 'laptop-1', now: NOW, range: '12h' });
    expect(other?.navigation.map(({ name }) => name)).toEqual(['laptop-1']);
  });

  test('keeps health, history, and attention in one repeatable-read snapshot during a concurrent level change', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    const occurrence = await addCondition(h.db.sql, {
      kind: 'low_disk',
      level: 'note',
      raisedAt: -600,
      subject: '/',
      system: 'server-1',
    });
    const writer = await h.db.sql.reserve();
    await writer.unsafe('BEGIN');
    await writer.unsafe('LOCK TABLE vitals_rollups IN ACCESS EXCLUSIVE MODE');
    let writing = true;
    const input = { name: 'server-1', now: NOW, range: '12h' as const };
    const pending = readSystemPage(h.db.sql, input);
    try {
      let blocked = false;
      const deadline = Date.now() + 3000;
      while (!blocked && Date.now() < deadline) {
        // oxlint-disable-next-line no-await-in-loop -- observe the real reader reaching the gate.
        const rows: { blocked: boolean }[] = await h.db.sql`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND query LIKE '%FROM vitals_rollups%'
          ) AS blocked
        `;
        blocked = rows[0]?.blocked === true;
        if (!blocked) {
          // oxlint-disable-next-line no-await-in-loop -- bounded wait for another connection.
          await Bun.sleep(10);
        }
      }
      expect(blocked).toBe(true);
      await writer`SELECT 1 FROM systems WHERE name = 'server-1' FOR UPDATE`;
      await writer`UPDATE conditions SET level = 'alert', latest_reason = '90% used' WHERE id = ${occurrence}`;
      await writer`
        INSERT INTO condition_transitions (condition, action, level, previous_level, at, reason)
        VALUES (${occurrence}, 'level_changed', 'alert', 'note', ${new Date(NOW)}, '90% used')
      `;
      await writer.unsafe('COMMIT');
      writing = false;

      const page = await pending;
      expect(page?.detail.status).toBe('up');
      expect(page?.detail.conditions[0]?.level).toBe('note');
      expect(conditionLevels(page)).toEqual(['note']);
      expect(page?.attention[0]?.level).toBe('note');

      const fresh = await readSystemPage(h.db.sql, input);
      expect(fresh?.detail.status).toBe('needs_you');
      expect(fresh?.detail.conditions[0]?.level).toBe('alert');
      expect(conditionLevels(fresh)).toEqual(['note', 'alert']);
      expect(fresh?.attention[0]?.level).toBe('alert');
    } finally {
      if (writing) {
        await writer.unsafe('ROLLBACK');
      }
      await writer.release();
      await pending;
    }
  });
});

describe('readSystemDetail', () => {
  test('reads newest Report facts, harnesses, logical core count, silences, and handles unknown or unheard Systems', async () => {
    await using h = await startHub();
    expect(
      await readSystemDetail(h.db.sql, { name: 'nobody-1', now: NOW, range: '12h' }),
    ).toBeUndefined();

    const unheard = await detail(h, 'laptop-1');
    expect(unheard).toMatchObject({
      collectorVersion: undefined,
      cpuCores: undefined,
      harnesses: undefined,
      latest: undefined,
      paired: true,
    });

    await hear(h, 'server-1', {
      harnesses: {
        installs: [
          { harness: 'codex', location: 'npm', version: '0.163.0' },
          { harness: 'claude-code', location: 'native', version: '2.4.1' },
        ],
      },
      samples: [sample(NOW - MINUTE), { ...sample(NOW), cpu: { busyPercent: 23.4, cores: 8 } }],
      times: [],
    });
    await hear(h, 'server-1', { times: [NOW] });
    await hear(h, 'laptop-1', { harnesses: { installs: [] } });

    const beforeSilence = await detail(h, 'server-1');
    expect(beforeSilence).toMatchObject({
      collectorVersion: '0.1.0',
      cpuCores: 8,
      from: NOW - 12 * HOUR,
      harnesses: [
        { harness: 'claude-code', location: 'native', version: '2.4.1' },
        { harness: 'codex', location: 'npm', version: '0.163.0' },
      ],
      lastSeenAt: NOW,
      latest: {
        cpuBusyPercent: 23.4,
        load: [1.2, 0.9, 0.7],
        memoryTotalBytes: 34_359_738_368,
        memoryUsedBytes: 12_884_901_888,
        t: NOW,
        uptimeSeconds: 86_400,
      },
      platform: { arch: 'arm64', os: 'darwin' },
      silence: undefined,
      status: 'up',
    });
    expect((await detail(h, 'laptop-1')).harnesses).toEqual([]);

    await h.db.sql`
      INSERT INTO silences (system, until, created_at)
      VALUES ('server-1', ${new Date(NOW + 2 * HOUR)}, ${new Date(NOW - HOUR)})
    `;
    const { silence, ...afterSilence } = await detail(h, 'server-1');
    const { silence: _none, ...withoutSilence } = beforeSilence;
    expect(silence?.until).toBe(NOW + 2 * HOUR);
    expect(afterSilence).toEqual(withoutSilence);
  });

  test('carries 5-minute CPU, memory, and load rollups with gaps and resolves System vs fleet limits', async () => {
    await using h = await startHub();
    await hear(h, 'server-1', {
      samples: [1, 2, 6].map((load, i) =>
        Object.assign(sample(NOW - HOUR + i * 15 * SECOND), { load: [load, 0.9, 0.7] }),
      ),
      times: [],
    });
    await hear(h, 'server-1', {
      times: every15s(-2400, 0).filter((t) => t < NOW - 30 * MINUTE || t >= NOW - 20 * MINUTE),
    });
    await hear(h, 'laptop-1');

    const beforeLimits = await detail(h, 'server-1', '6h');
    expect(beforeLimits.limitPercent).toBeUndefined();
    expect(beforeLimits.load[0]?.value).toBeCloseTo(3, 9);
    expect(beforeLimits.cpu[0]?.average).toBeCloseTo(23.4, 9);
    expect(beforeLimits.gaps).toContainEqual({ from: NOW - 30 * MINUTE, to: NOW - 20 * MINUTE });

    await h.db.sql.begin((tx) =>
      storeConditionLimits(
        tx,
        parseConditionLimits({
          cpu: { percent: 75 },
          disk: { alert: 95, note: 75, warning: 85 },
          memory: { percent: 80 },
          systems: {
            'server-1': {
              cpu: { percent: 60 },
              disk: { alert: 90, note: 60, warning: 80 },
              memory: { percent: 70 },
            },
          },
        }),
      ),
    );

    expect((await detail(h, 'server-1')).limitPercent).toEqual({
      cpu: 60,
      disk: { alert: 90, note: 60, warning: 80 },
      memory: 70,
    });
    expect((await detail(h, 'laptop-1')).limitPercent).toEqual({
      cpu: 75,
      disk: { alert: 95, note: 75, warning: 85 },
      memory: 80,
    });
  });

  test('fits 7-day disk trends per System, anchoring silent Systems to their newest reading', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await hear(h, 'laptop-1');
    await h.db.sql`DELETE FROM disk_rollups`;
    await Promise.all([
      // Active server-1: +2 GiB/day over recent 3 days; 9 days ago is outside window.
      rollup(h, 'server-1', '/', 9, 1),
      rollup(h, 'server-1', '/', 3, 44),
      rollup(h, 'server-1', '/', 2, 46),
      rollup(h, 'server-1', '/', 1, 48),
      rollup(h, 'server-1', '/', 0, 50),
      // Silent laptop-1: last heard 8 days ago (+2 GiB/day), plus a future-stamped bogus point.
      ...Array.from({ length: 15 }, (_, day) => rollup(h, 'laptop-1', '/', 22 - day, 2 * day)),
      rollup(h, 'laptop-1', '/', -1, 99),
    ]);

    expect((await detail(h, 'server-1', '6h')).diskTrends[0]?.growth?.bytesPerDay).toBeCloseTo(
      2 * GIB,
      -3,
    );
    expect((await detail(h, 'laptop-1')).diskTrends[0]?.growth?.bytesPerDay).toBeCloseTo(
      2 * GIB,
      -3,
    );
  });

  test('carries System-scoped Service changes over the requested range, excluding Conditions', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await hear(h, 'laptop-1');
    await h.db.sql`DELETE FROM service_versions`;
    await h.db.sql`
      INSERT INTO service_versions (system, service, version, upstream, first_seen_at) VALUES
        ('server-1', 'web', '1.8.1', null, ${new Date(NOW - 30 * HOUR)}),
        ('server-1', 'web', '1.8.2', null, ${new Date(NOW - 12 * HOUR)}),
        ('server-1', 'web', '1.8.3', null, ${new Date(NOW - 2 * HOUR)}),
        ('laptop-1', 'web', '1.8.1', null, ${new Date(NOW - 30 * HOUR)}),
        ('laptop-1', 'web', '1.8.2', null, ${new Date(NOW - 2 * HOUR)})
    `;
    await h.db.sql`
      INSERT INTO service_stops (system, service, stopped_at, ongoing, restarts, sent_at, received_at) VALUES
        ('server-1', 'web', ${new Date(NOW - 2 * HOUR + MINUTE)}, false, 0, ${new Date(NOW)}, ${new Date(NOW)}),
        ('server-1', 'web', ${new Date(NOW - 10 * HOUR)}, false, 0, ${new Date(NOW)}, ${new Date(NOW)}),
        ('laptop-1', 'web', ${new Date(NOW - 2 * HOUR)}, false, 0, ${new Date(NOW)}, ${new Date(NOW)})
    `;
    await addCondition(h.db.sql, {
      kind: 'drift',
      raisedAt: -3600,
      subject: '/etc/hosts',
      system: 'server-1',
    });

    const recent = (await detail(h, 'server-1', '6h')).changes.toSorted((a, b) => a.at - b.at);
    const day = (await detail(h, 'server-1', '24h')).changes.toSorted((a, b) => a.at - b.at);

    expect(recent.map(({ at, kind }) => [kind, NOW - at])).toEqual([
      ['version', 2 * HOUR],
      ['stop', 2 * HOUR - MINUTE],
    ]);
    expect(day.map(({ at, kind }) => [kind, NOW - at])).toEqual([
      ['version', 12 * HOUR],
      ['stop', 10 * HOUR],
      ['version', 2 * HOUR],
      ['stop', 2 * HOUR - MINUTE],
    ]);
    expect(day.every(({ system }) => system === 'server-1')).toBe(true);
  });

  test('computes Harness process CPU per bucket, marks single-reading buckets null, and uses linked worktree repository names', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await hear(h, 'laptop-1');
    await addProcess(h.db.sql, {
      cpuCores: 1.5,
      cwd: '/srv/trees/feature',
      end: -1000,
      pid: 10,
      repository: '/srv/work/api',
      start: -4000,
      system: 'server-1',
    });
    await addProcess(h.db.sql, {
      cpuCores: 1,
      end: -10,
      pid: 12,
      seenFrom: -600,
      seenTo: -10,
      start: -600,
      system: 'server-1',
    });
    await addProcess(h.db.sql, { end: -1000, pid: 11, start: -4000, system: 'laptop-1' });
    await h.db.sql`
      DELETE FROM harness_process_samples
      WHERE t > ${new Date(NOW - 400 * SECOND)} AND t < ${new Date(NOW - 10 * SECOND)}
    `;

    const { processes } = await detail(h);
    const p10 = processes.find((p) => p.pid === 10);
    const p12 = processes.find((p) => p.pid === 12);

    expect(processes.map(({ pid }) => pid).toSorted((a, b) => a - b)).toEqual([10, 12]);
    expect(p10).toMatchObject({ harness: 'claude-code', project: 'api' });
    expect(p10?.points[0]?.cores).toBeCloseTo(1.5, 5);
    expect(p12?.points.at(-1)).toEqual({
      cores: null,
      t: Math.floor((NOW - 10_000) / BUCKET) * BUCKET,
    });
  });

  test('charts a Harness process over 7 days from its rollup where its readings were pruned', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    const old = -3 * (DAY / SECOND);
    const start = { cpuCores: 1, readings: 'both', system: 'server-1' } as const;
    await addProcess(h.db.sql, { ...start, end: old + 300, pid: 10, start: old });
    await addProcess(h.db.sql, { ...start, end: -600, pid: 12, start: -1200 });
    const before = (await detail(h, 'server-1', '7d')).processes;
    expect(before.map(({ pid }) => pid)).toEqual([10, 12]);

    await pruneVitals(h.db.sql, {
      now: NOW,
      windows: () => ({ rawVitalsDays: 2, rollupDays: 90 }),
    });

    const { processes } = await detail(h, 'server-1', '7d');
    expect(processes.map(({ pid }) => pid)).toEqual([10, 12]);
    expect(processes[0]?.points[0]).toEqual({
      cores: expect.closeTo(0.95, 5),
      t: NOW + old * SECOND,
    });
    // A bucket that still has its readings is measured from them.
    expect(processes[1]).toEqual(before[1]);
  });

  test('stacks Sessions by source with stretches and costs, and includes Conditions open during the range', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await price(h);
    await addProcess(h.db.sql, {
      cwd: '/srv/work/api',
      end: -5000,
      pid: 10,
      start: -9000,
      system: 'server-1',
    });
    await addProcess(h.db.sql, {
      cwd: '/srv/work/api',
      end: -1000,
      pid: 12,
      start: -4000,
      system: 'server-1',
    });
    await addSession(h.db.sql, {
      gitBranch: 'feature/detail',
      id: 's1',
      lastCwd: '/srv/work/api',
      model: 'priced-model',
      requests: [-8500, -6000, -3500, -2000],
      system: 'server-1',
    });
    await addSession(h.db.sql, {
      id: 's1',
      requests: [-500, -400],
      source: 'other',
      system: 'server-1',
    });
    await addCondition(h.db.sql, {
      kind: 'drift',
      raisedAt: -2 * 86_400,
      subject: '/etc/a',
      system: 'server-1',
    });
    await addCondition(h.db.sql, {
      clearedAt: -3600,
      kind: 'service_down',
      raisedAt: -4000,
      subject: 'web',
      system: 'server-1',
    });
    await addCondition(h.db.sql, {
      clearedAt: -86_400,
      kind: 'low_disk',
      raisedAt: -90_000,
      subject: '/',
      system: 'server-1',
    });

    const found = await detail(h);
    expect(found.sessions.map(({ sessionId, source }) => [sessionId, source])).toEqual([
      ['s1', 'claude-code'],
      ['s1', 'other'],
    ]);
    expect(found.sessions[0]).toEqual({
      branch: 'feature/detail',
      costUsd: 20,
      harness: 'claude-code',
      project: 'api',
      sessionId: 's1',
      source: 'claude-code',
      stretches: [
        { endedAt: NOW - 6000_000, link: 'linked', startedAt: NOW - 8500_000 },
        { endedAt: NOW - 2000_000, link: 'linked', startedAt: NOW - 3500_000 },
      ],
    });
    expect(found.sessions[1]?.costUsd).toBeUndefined();
    expect(found.conditions).toMatchObject([
      { clearedAt: undefined, kind: 'drift', level: 'warning', subject: '/etc/a' },
      { clearedAt: NOW - HOUR, kind: 'service_down', level: 'alert', subject: 'web' },
    ]);
  });

  test('an unpaired System retains its history, Service changes, open Conditions, and unpaired Activity', async () => {
    await using h = await startHub();
    await hear(h, 'laptop-1', { times: [NOW - 10 * MINUTE, NOW - 9 * MINUTE] });
    await h.db.sql`DELETE FROM service_versions`;
    await h.db.sql`
      INSERT INTO service_versions (system, service, version, upstream, first_seen_at) VALUES
        ('laptop-1', 'web', '1.8.1', null, ${new Date(NOW - 30 * HOUR)}),
        ('laptop-1', 'web', '1.8.2', null, ${new Date(NOW - 2 * HOUR)})
    `;
    await addCondition(h.db.sql, {
      kind: 'low_disk',
      raisedAt: -3600,
      reason: 'disk 95% full',
      subject: '/',
      system: 'laptop-1',
    });
    await unpair(h.db.sql, 'laptop-1');

    const page = await readSystemPage(h.db.sql, { name: 'laptop-1', now: NOW, range: '12h' });
    expect(page?.detail).toMatchObject({
      name: 'laptop-1',
      paired: false,
      status: 'unpaired',
    });
    expect(page?.detail.cpu).toHaveLength(1);
    expect(page?.detail.changes.map(({ kind }) => kind)).toEqual(['version']);
    expect(page?.detail.conditions).toMatchObject([{ kind: 'low_disk', subject: '/' }]);
    expect(page?.activity.unpaired).toEqual(['laptop-1']);
  });
});

describe('readSample', () => {
  test('reads the sample and its 5-minute bucket in one snapshot while a change lands', async () => {
    await using h = await startHub();
    await hear(h, 'server-1', { times: every15s(-600, 0) });
    const writer = await h.db.sql.reserve();
    await writer.unsafe('BEGIN');
    // The rollup is read after the sample, so the read stops between the two.
    await writer.unsafe('LOCK TABLE vitals_rollups IN ACCESS EXCLUSIVE MODE');
    let writing = true;
    const pending = inspect(h, undefined);
    try {
      await lockWaits(h.db.sql, 1);
      await writer`UPDATE vitals_samples SET cpu_busy_percent = 90 WHERE system = 'server-1'`;
      await writer`UPDATE vitals_rollups SET cpu_busy_max = 90 WHERE system = 'server-1'`;
      await writer.unsafe('COMMIT');
      writing = false;

      expect(await pending).toMatchObject({ bucket: { high: 23.4 }, cpuBusyPercent: 23.4 });
      expect(await inspect(h, undefined)).toMatchObject({
        bucket: { high: 90 },
        cpuBusyPercent: 90,
      });
    } finally {
      if (writing) {
        await writer.unsafe('ROLLBACK');
      }
      await writer.release();
      await pending;
    }
  });

  test('snaps to nearest sample, inspects linked and unlinked Sessions with repository names, and excludes ended/idle ones', async () => {
    await using h = await startHub();
    expect(await readSample(h.db.sql, { at: undefined, name: 'server-1' })).toBeUndefined();

    await hear(h, 'server-1', { times: every15s(-3600, 0) });
    await addProcess(h.db.sql, {
      cpuCores: 2,
      cwd: '/srv/trees/feature',
      end: -1000,
      pid: 10,
      repository: '/srv/work/api',
      rssBytes: GIB,
      start: -4000,
      system: 'server-1',
    });
    await addSession(h.db.sql, {
      gitBranch: 'main',
      id: 's1',
      lastCwd: '/srv/trees/feature',
      requests: [-3500, -2500, -2490, -2000],
      system: 'server-1',
    });
    await addSession(h.db.sql, {
      gitBranch: 'side',
      id: 's1b',
      lastCwd: '/srv/trees/feature',
      requests: [-2800, -2200],
      system: 'server-1',
    });
    for (const pid of [20, 21]) {
      // oxlint-disable-next-line no-await-in-loop -- two fixture rows.
      await addProcess(h.db.sql, {
        cwd: '/srv/trees/web-wt',
        end: -1000,
        pid,
        repository: '/srv/work/web',
        start: -4000,
        system: 'server-1',
      });
    }
    await addSession(h.db.sql, {
      firstCwd: '/srv/trees/web-wt',
      id: 's2',
      requests: [-3000, -2490, -1500],
      system: 'server-1',
    });
    await addSession(h.db.sql, { id: 's3', requests: [-1210, -1205], system: 'server-1' });

    expect((await inspect(h, NOW - 2496_000)).t).toBe(NOW - 2490_000);
    expect((await inspect(h, undefined)).t).toBe(NOW - 15_000);

    const active = await inspect(h, NOW - 2490_000);
    expect(active).toMatchObject({
      bucket: { high: 23.4 },
      cpuBusyPercent: 23.4,
      load1: 1.2,
    });
    expect(active.processes.map(({ pid }) => pid)).toEqual([10, 20, 21]);
    expect(active.processes[0]).toMatchObject({
      pid: 10,
      project: 'api',
      requests: 2,
      rssBytes: GIB,
    });
    expect(active.processes[0]?.cores).toBeCloseTo(2, 5);
    expect(active.processes[0]?.sessions.map(({ branch }) => branch).toSorted()).toEqual([
      'main',
      'side',
    ]);
    expect(active.unlinked).toEqual([
      {
        branch: undefined,
        candidates: 2,
        harness: 'claude-code',
        link: 'ambiguous',
        project: 'web',
        requests: 1,
        sessionId: 's2',
      },
    ]);

    expect((await inspect(h, NOW - 1200_000)).unlinked).toMatchObject([
      { link: 'unmatched', requests: 2, sessionId: 's3' },
    ]);

    const idle = await inspect(h, NOW - 600_000);
    expect(idle.processes).toEqual([]);
    expect(idle.unlinked).toEqual([]);
  });

  test('memoryHolders uses the newest topByMemory within 2 minutes and stops at reboots or empty lists', async () => {
    await using h = await startHub();
    const older = [{ name: 'postgres', pid: 7, rssBytes: 3 * GIB }];
    const newer = [
      { name: 'postgres', pid: 7, rssBytes: 4 * GIB },
      { name: 'bun', pid: 42, rssBytes: GIB },
    ];
    const memorySample = (seconds: number, topByMemory?: typeof older, uptimeSeconds = 86_400) => ({
      ...sample(NOW + seconds * SECOND),
      uptimeSeconds,
      ...(topByMemory && {
        processes: {
          bootId: 'boot-1',
          census: { kind: 'partial' as const },
          intervalMs: 15_000,
          top: [],
          topByMemory: topByMemory.map((holder) => ({ ...holder, start: '1' })),
        },
      }),
    });

    h.clock.now = NOW;
    const response = await push(
      h.hub,
      {
        ...report('server-1', []),
        samples: [
          memorySample(-600, newer),
          memorySample(-585),
          memorySample(-420, older),
          memorySample(-255),
          memorySample(-240, older),
          memorySample(-225, undefined, 10),
          memorySample(-120, newer),
          memorySample(-105),
          memorySample(-60, []),
          memorySample(-45),
        ],
      },
      { token: 'server-token' },
    );
    expect(response.status).toBe(200);

    expect((await inspect(h, NOW - 105_000)).memoryHolders).toEqual({
      processes: newer,
      t: NOW - 120_000,
    });
    expect((await inspect(h, NOW - 255_000)).memoryHolders).toBeUndefined();
    expect((await inspect(h, NOW - 225_000)).memoryHolders).toBeUndefined();
    expect((await inspect(h, NOW - 45_000)).memoryHolders).toBeUndefined();
  });
});

describe('readSystemRecords', () => {
  const DOTFILES = {
    files: [
      { path: '/home/someone/.gitconfig', sha256: 'a'.repeat(64) },
      { path: '/home/someone/.zshrc', sha256: 'b'.repeat(64) },
      { path: '/home/someone/.vimrc', sha256: 'c'.repeat(64) },
    ],
    name: 'dotfiles',
  };
  const records = {
    records: [
      {
        kind: 'service',
        name: 'web',
        record: { name: 'web', supervisor: 'systemd', unit: 'web.service' },
      },
      {
        kind: 'job',
        name: 'backup',
        record: {
          name: 'backup',
          schedule: [{ hour: 3, minute: 30 }],
          scheduler: 'systemd-timer',
          unit: 'backup.timer',
        },
      },
      { kind: 'files', name: 'dotfiles', record: DOTFILES },
      {
        kind: 'application',
        name: 'neovim',
        record: {
          name: 'neovim',
          provenance: { by: 'fleet', revision: 'a1b2c3d' },
          source: 'mise',
          version: '0.12.1',
        },
      },
    ],
    unreadable: [],
  };

  test('reads Services with checks, versions, and updates (including unpaired), jobs with schedules/Conditions, and applications', async () => {
    await using h = await startHub();
    await hear(h, 'server-1', {
      checks: {
        services: [
          {
            check: 'supervisor',
            detail: 'ActiveState=active',
            service: 'web',
            since: NOW - DAY,
            state: 'up',
          },
          {
            check: 'health',
            detail: 'HTTP 503',
            service: 'web',
            since: NOW - HOUR,
            state: 'unhealthy',
          },
        ],
      },
      records,
      runs: {
        jobs: [
          {
            job: 'backup',
            latestRun: {
              exitStatus: 2,
              finished: '2026-10-06T03:31:00Z',
              started: '2026-10-06T03:30:00Z',
            },
            latestSuccess: null,
          },
        ],
        unreadable: [],
      },
    });
    await h.db.sql`DELETE FROM service_versions`;
    await h.db.sql`
      INSERT INTO service_versions (system, service, version, upstream, first_seen_at) VALUES
        ('server-1', 'web', '1.0', 'github:owner/web', ${new Date(NOW)})
    `;
    await h.db.sql`
      INSERT INTO upstream_checks (upstream, releases, checked_at, succeeded_at, failure, next_check_at) VALUES
        ('github:owner/web', '{"":"2.0"}', ${new Date(NOW)}, ${new Date(NOW)}, null, ${new Date(NOW)})
    `;
    await addCondition(h.db.sql, {
      kind: 'job_failing',
      raisedAt: -3600,
      subject: 'backup',
      system: 'server-1',
    });
    await h.db.sql`UPDATE systems SET time_zone = 'UTC' WHERE name = 'server-1'`;

    const { recorded } = await readSystemRecords(h.db.sql, { name: 'server-1', now: NOW });
    expect(recorded.services).toEqual([
      {
        checks: [
          { check: 'supervisor', detail: 'ActiveState=active', since: NOW - DAY, state: 'up' },
          { check: 'health', detail: 'HTTP 503', since: NOW - HOUR, state: 'unhealthy' },
        ],
        name: 'web',
        supervisor: 'systemd',
        update: '2.0',
        version: '1.0',
      },
    ]);
    expect(recorded.jobs).toEqual([
      {
        latestRun: {
          exitStatus: 2,
          finished: Date.parse('2026-10-06T03:31:00Z'),
          started: Date.parse('2026-10-06T03:30:00Z'),
        },
        name: 'backup',
        nextRunAt: Date.UTC(2026, 9, 7, 3, 30),
        open: ['job_failing'],
        schedule: [{ hour: 3, minute: 30 }],
      },
    ]);
    expect(recorded.applications).toEqual([
      {
        name: 'neovim',
        provenance: { by: 'fleet', revision: 'a1b2c3d' },
        source: 'mise',
        version: '0.12.1',
      },
    ]);

    await unpair(h.db.sql, 'server-1');
    expect(
      (await readSystemRecords(h.db.sql, { name: 'server-1', now: NOW })).recorded.services[0]
        ?.version,
    ).toBe('1.0');
  });

  test('reads files records with digest match status and issues, and returns empty lists when none sent', async () => {
    await using h = await startHub();
    await hear(h, 'laptop-1');
    expect((await readSystemRecords(h.db.sql, { name: 'laptop-1', now: NOW })).recorded).toEqual({
      applications: [],
      files: [],
      jobs: [],
      services: [],
    });

    await hear(h, 'server-1', {
      checks: {
        fileRecords: [{ digest: await filesRecordDigest(DOTFILES), record: 'dotfiles' }],
        files: [
          { path: '/home/someone/.zshrc', record: 'dotfiles', since: NOW - HOUR, state: 'drifted' },
          { path: '/elsewhere', record: 'other', since: NOW - HOUR, state: 'missing' },
        ],
      },
      records,
    });
    expect(
      (await readSystemRecords(h.db.sql, { name: 'server-1', now: NOW })).recorded.files,
    ).toEqual([
      {
        checked: true,
        count: 3,
        issues: [{ path: '/home/someone/.zshrc', since: NOW - HOUR, state: 'drifted' }],
        name: 'dotfiles',
      },
    ]);

    // Mismatched digest or cleared check_sets marks checked: false.
    await h.db.sql`DELETE FROM check_sets`;
    expect(
      (await readSystemRecords(h.db.sql, { name: 'server-1', now: NOW })).recorded.files[0]
        ?.checked,
    ).toBe(false);
  });
});
