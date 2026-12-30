// The System page over 30 d and 1 y: Vitals re-binned from the 5-minute
// rollups, Harness process CPU from their rollups, cost per bucket, reboots,
// and the bucket the inspector reads.

import { describe, expect, test } from 'bun:test';

import { NOW, push, report, startHub, timeline } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';

import { localDays } from '../lib/home-agents.ts';
import { readCostChart } from './agents-costs.ts';
import { agentsPeriod, readSessionDetails, sessionsPeriod } from './agents-overview.ts';
import { readDayCosts } from './day-costs.ts';
import { parseBucketInput, readBucket, readSystemDetail } from './system-detail.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const BUCKET = 5 * MINUTE;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const GIB = 1024 ** 3;

const { addCondition, addProcess, addSession } = timeline(NOW);
const TODAY = NOW - 12 * HOUR;
const offset = (t: number) => (t - NOW) / 1000;

const failure = async (read: Promise<unknown>): Promise<string | undefined> => {
  try {
    await read;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return undefined;
};

const hear = async (h: Hub, system = 'server-1') => {
  h.clock.now = NOW;
  const response = await push(h.hub, report(system, [NOW]), {
    token: `${system.split('-')[0]}-token`,
  });
  expect(response.status).toBe(200);
};

type Rollup = {
  cpu: [number, number, number];
  load: [number, number, number];
  memory: [number, number, number];
  samples: number;
  t: number;
  uptimeMin?: number;
};

const storeRollups = async (h: Hub, rollups: readonly Rollup[]) => {
  for (const { cpu, load, memory, samples, t, uptimeMin = 86_400 } of rollups) {
    // oxlint-disable-next-line no-await-in-loop -- a handful of fixture rows.
    await h.db.sql`
      INSERT INTO vitals_rollups (
        system, bucket, samples, cpu_busy_min, cpu_busy_sum, cpu_busy_max, memory_used_min,
        memory_used_sum, memory_used_max, memory_total_max, load_1_min, load_1_sum, load_1_max,
        uptime_min, collector_cpu_sum, collector_cpu_max, collector_rss_sum, collector_rss_max
      )
      VALUES ('server-1', ${new Date(t)}, ${samples}, ${cpu[0]}, ${cpu[1]}, ${cpu[2]},
              ${memory[0] * GIB}, ${memory[1] * GIB}, ${memory[2] * GIB}, ${32 * GIB},
              ${load[0]}, ${load[1]}, ${load[2]}, ${uptimeMin}, 0, 0, 0, 0)
      ON CONFLICT (system, bucket) DO UPDATE SET uptime_min = excluded.uptime_min
    `;
  }
};

const flat = (t: number, uptimeMin?: number): Rollup => ({
  cpu: [10, 200, 10],
  load: [1, 20, 1],
  memory: [8, 160, 8],
  samples: 20,
  t,
  ...(uptimeMin === undefined ? {} : { uptimeMin }),
});

const price = (h: Hub) => h.db.sql`
  INSERT INTO model_prices (
    model, valid_from, source, input_per_mtok, output_per_mtok, context_window
  )
  VALUES ('priced-model', '2020-01-01', 'bundled', 1000000, 2000000, 100000)
`;

const detail = async (
  h: Hub,
  range: '30d' | '1y' | '7d',
  { now = NOW, timeZone = 'UTC' }: { now?: number; timeZone?: string } = {},
) => {
  const found = await readSystemDetail(h.db.sql, { name: 'server-1', now, range, timeZone });
  if (found === undefined) {
    throw new Error('no detail for server-1');
  }
  return found;
};

const agentsCosts = async (h: Hub, timeZone: string, system = 'server-1', now = NOW) => {
  const period = sessionsPeriod(agentsPeriod({ now, range: '30d', timeZone }), now);
  const chart = await readCostChart(h.db.sql, {
    now,
    period,
    range: '30d',
    timeZone,
    whole: readSessionDetails(h.db.sql, period).then(({ whole }) => whole),
  });
  const byStart = new Map<number, number>();
  for (const cell of chart.cells.filter((found) => found.system === system)) {
    const start = chart.buckets[cell.bucket]?.start ?? 0;
    byStart.set(start, (byStart.get(start) ?? 0) + cell.pricedCostUsd);
  }
  return byStart;
};

const barTotals = (costs: readonly { costUsd: number; t: number }[]) => {
  const totals = new Map<number, number>();
  for (const { costUsd, t } of costs) {
    totals.set(t, (totals.get(t) ?? 0) + costUsd);
  }
  return totals;
};

describe('the System page over 30 d and 1 y', () => {
  test('bins 5-minute rollups into 3-hour (30d) and day (1y) buckets with weighted averages and gaps, keeping 5m at 7d', async () => {
    await using h = await startHub();
    await hear(h);
    const start = NOW - 10 * DAY;
    await storeRollups(h, [
      { cpu: [90, 90, 90], load: [9, 9, 9], memory: [30, 30, 30], samples: 1, t: start },
      {
        cpu: [10, 59 * 10, 10],
        load: [1, 59, 1],
        memory: [6, 59 * 6, 6],
        samples: 59,
        t: start + HOUR,
      },
      flat(start + 3 * HOUR),
      flat(NOW - HOUR),
      flat(NOW - HOUR + BUCKET),
    ]);

    const month = await detail(h, '30d');
    expect(month.bucketMs).toBe(3 * HOUR);
    expect(month.cpu[0]?.average).toBeCloseTo(680 / 60, 6);
    expect(month.cpu[0]).toMatchObject({ high: 90, low: 10, t: start });
    expect(month.memory[0]?.usedBytes).toBeCloseTo((384 / 60) * GIB, 0);
    expect(month.load[0]?.value).toBeCloseTo(68 / 60, 6);
    expect(month.gaps).toContainEqual({ from: NOW - 30 * DAY, to: start });

    const bucket = await readBucket(h.db.sql, {
      at: start,
      name: 'server-1',
      now: NOW,
      range: '30d',
    });
    expect(bucket?.cpu?.average).toBeCloseTo(680 / 60, 6);
    expect(bucket?.memory?.average).toBeCloseTo((384 / 60) * GIB, 0);

    const year = await detail(h, '1y');
    const week = await detail(h, '7d');
    expect(year.bucketMs).toBe(DAY);
    expect(year.cpu.map(({ t }) => t)).toEqual([TODAY - 10 * DAY, TODAY]);
    expect(week.bucketMs).toBe(BUCKET);
    expect(week.long).toBeUndefined();
    expect(week.cpu.map(({ t }) => t)).toEqual([NOW - HOUR, NOW - HOUR + BUCKET]);
  });

  test('reads Harness process CPU from rollups, scales partial newest bucket, and folds beyond top 8 processes', async () => {
    await using h = await startHub();
    await hear(h);
    const start = offset(NOW - 2 * DAY);
    for (let pid = 1; pid <= 10; pid += 1) {
      // oxlint-disable-next-line no-await-in-loop -- ten fixture processes.
      await addProcess(h.db.sql, {
        cpuCores: pid / 10,
        cwd: '/srv/work/api',
        end: start + 3 * 3600 - 15,
        pid,
        readings: 'rollups',
        start,
        system: 'server-1',
      });
    }
    await addProcess(h.db.sql, {
      cpuCores: 1.5,
      pid: 99,
      readings: 'rollups',
      seenTo: 3600,
      start: 0,
      system: 'server-1',
    });

    const { processes } = await detail(h, '30d', { now: NOW + HOUR });
    expect(processes).toHaveLength(9);
    expect(processes.slice(0, 5).map(({ pid }) => pid)).toEqual([99, 10, 9, 8, 7]);
    const other = processes.at(-1);
    expect(other).toMatchObject({ harness: 'other', processId: 0, project: '3 other processes' });
    const partial = processes.find(({ pid }) => pid === 99);
    expect(partial?.points.at(-1)?.cores).toBeCloseTo((1.5 * 3585) / 3600, 4);

    const bucket = await readBucket(h.db.sql, {
      at: NOW - 2 * DAY,
      name: 'server-1',
      now: NOW + HOUR,
      range: '30d',
    });
    expect(bucket?.processes).toHaveLength(10);
  });

  test('counts daily cost by Harness across midnight and detects reboots while ignoring sleep', async () => {
    await using h = await startHub();
    await hear(h);
    await hear(h, 'laptop-1');
    await price(h);
    await addSession(h.db.sql, {
      id: 's1',
      model: 'priced-model',
      requests: [-3 * 86_400 - 3600, -3 * 86_400 - 1800],
      system: 'server-1',
    });
    await addSession(h.db.sql, {
      harness: 'codex',
      id: 's2',
      model: 'priced-model',
      requests: [-12 * 3600 - 60, -12 * 3600 + 60],
      system: 'server-1',
    });
    await addSession(h.db.sql, {
      id: 's3',
      model: 'priced-model',
      requests: [-3 * 86_400],
      system: 'laptop-1',
    });

    const boot = NOW - 40 * DAY;
    const sleep = NOW - 30 * DAY;
    await storeRollups(h, [
      flat(boot - BUCKET, 500_000),
      flat(boot, 900),
      flat(boot + BUCKET, 1200),
      flat(sleep, 10_000),
      flat(sleep + 8 * HOUR, 10_000 + 8 * 3600),
    ]);

    const month = await detail(h, '30d');
    expect(month.long?.costs).toEqual([
      { costUsd: 10, harness: 'claude-code', requests: 2, t: TODAY - 3 * DAY, unpriced: 0 },
      { costUsd: 5, harness: 'codex', requests: 1, t: TODAY - DAY, unpriced: 0 },
      { costUsd: 5, harness: 'codex', requests: 1, t: TODAY, unpriced: 0 },
    ]);
    expect(month.long?.sessions).toBe(2);

    const year = await detail(h, '1y');
    expect(year.long?.reboots).toEqual([boot]);
  });

  test("leaves requests stamped after the period's end out of the bar holding now", async () => {
    await using h = await startHub();
    await hear(h);
    await price(h);
    // The period ends 5 minutes past now; the second request is beyond it,
    // and still inside today's bar.
    await addSession(h.db.sql, {
      id: 's1',
      model: 'priced-model',
      requests: [-3600, 600],
      system: 'server-1',
    });

    const month = await detail(h, '30d');
    expect(month.long?.costs).toEqual([
      { costUsd: 5, harness: 'claude-code', requests: 1, t: TODAY, unpriced: 0 },
    ]);
  });
});

describe("the long ranges in the viewer's zone", () => {
  const BERLIN_20 = Date.UTC(2026, 8, 19, 22);
  const BERLIN_19 = BERLIN_20 - DAY;

  test('bins 1y, 30d, and inspector by local Berlin day/3h buckets and agrees with Agents and Home', async () => {
    await using h = await startHub();
    await hear(h);
    await hear(h, 'laptop-1');
    await price(h);
    await storeRollups(h, [
      flat(BERLIN_20 - BUCKET),
      flat(BERLIN_20 + 10 * MINUTE),
      flat(BERLIN_20 + 3 * HOUR),
    ]);
    await addSession(h.db.sql, {
      id: 's1',
      model: 'priced-model',
      requests: [offset(BERLIN_20 + 30 * MINUTE), offset(BERLIN_20 + 40 * MINUTE)],
      system: 'server-1',
    });
    await addSession(h.db.sql, {
      harness: 'codex',
      id: 's2',
      model: 'priced-model',
      requests: [offset(BERLIN_20 - 10 * MINUTE), offset(BERLIN_20 + 10 * MINUTE)],
      system: 'server-1',
    });
    await addSession(h.db.sql, {
      id: 's3',
      model: 'priced-model',
      requests: [offset(BERLIN_20 + 12 * HOUR)],
      system: 'server-1',
    });
    await addSession(h.db.sql, {
      id: 's4',
      model: 'priced-model',
      requests: [offset(BERLIN_20 + DAY + HOUR)],
      system: 'laptop-1',
    });

    const year = await detail(h, '1y', { timeZone: 'Europe/Berlin' });
    expect(year.cpu.map(({ t }) => t)).toEqual([BERLIN_19, BERLIN_20]);
    const bars = barTotals(year.long?.costs ?? []);
    expect(bars).toEqual(
      new Map([
        [BERLIN_19, 5],
        [BERLIN_20, 20],
      ]),
    );
    const agents = await agentsCosts(h, 'Europe/Berlin');
    expect(agents.get(BERLIN_19)).toBe(5);
    expect(agents.get(BERLIN_20)).toBe(20);
    const [home] = await readDayCosts(h.db.sql, localDays(NOW, 'Europe/Berlin', 17));
    expect(home?.pricedCostUsd).toBe(20);

    const month = await detail(h, '30d', { timeZone: 'Europe/Berlin' });
    expect(month.cpu.map(({ t }) => t)).toEqual([
      BERLIN_19 + 21 * HOUR,
      BERLIN_20,
      BERLIN_20 + 3 * HOUR,
    ]);

    const bucket = await readBucket(h.db.sql, {
      at: BERLIN_20 + 30 * MINUTE,
      name: 'server-1',
      now: NOW,
      range: '30d',
      timeZone: 'Europe/Berlin',
    });
    expect(bucket).toMatchObject({
      costUsd: 15,
      day: {
        costUsd: 20,
        end: BERLIN_20 + DAY,
        requests: 4,
        start: BERLIN_20,
        unpricedRequests: 0,
      },
      end: BERLIN_20 + 3 * HOUR,
      sessions: 2,
      t: BERLIN_20,
    });
  });

  test('handles a 25-hour DST fall-back day and future-skewed requests within clock tolerance', async () => {
    await using h = await startHub();
    await hear(h);
    await price(h);
    const fallBack = Date.UTC(2025, 10, 2, 7);
    const next = fallBack + 25 * HOUR;
    await storeRollups(h, [flat(fallBack), flat(next - BUCKET), flat(next)]);
    await addSession(h.db.sql, {
      id: 's1',
      model: 'priced-model',
      requests: [offset(next + 30 * MINUTE)],
      system: 'server-1',
    });

    const la = await detail(h, '1y', { timeZone: 'America/Los_Angeles' });
    expect(la.cpu.map(({ t }) => t)).toEqual([fallBack, next]);
    expect(la.long?.costs.map(({ t }) => t)).toEqual([next]);
    expect(la.gaps).not.toContainEqual(expect.objectContaining({ from: fallBack }));

    // Clock-skewed request 1 minute past midnight counts in the last bar.
    const now = TODAY + DAY - 30 * SECOND;
    await addSession(h.db.sql, {
      id: 'skew',
      model: 'priced-model',
      requests: [offset(now + MINUTE)],
      system: 'server-1',
    });
    const skewed = await detail(h, '1y', { now });
    expect(barTotals(skewed.long?.costs ?? []).get(TODAY)).toBe(5);
  });

  test('includes reboots, Sessions, processes, version changes, and cleared Conditions in the first partial bucket', async () => {
    await using h = await startHub();
    await hear(h);
    await price(h);
    const first = TODAY - 365 * DAY;
    const boot = first + 3 * HOUR;
    await storeRollups(h, [flat(boot - BUCKET, 500_000), flat(boot, 100)]);
    await addSession(h.db.sql, {
      id: 's1',
      model: 'priced-model',
      requests: [offset(first + 6 * HOUR)],
      system: 'server-1',
    });
    await addProcess(h.db.sql, {
      cpuCores: 1,
      end: offset(first + 7 * HOUR),
      pid: 10,
      readings: 'rollups',
      start: offset(first + 6 * HOUR),
      system: 'server-1',
    });
    await addCondition(h.db.sql, {
      clearedAt: offset(first + 3 * HOUR),
      kind: 'high_cpu',
      raisedAt: offset(first + HOUR),
      system: 'server-1',
    });
    const from = NOW - 365 * DAY;
    await h.db.sql`
      INSERT INTO service_versions (system, service, version, upstream, first_seen_at) VALUES
        ('server-1', 'web', '1.0.0', null, ${new Date(from - 40 * DAY)}),
        ('server-1', 'web', '1.0.1', null, ${new Date(from - 11 * HOUR)})
    `;

    const found = await detail(h, '1y');
    const bucket = await readBucket(h.db.sql, {
      at: from,
      name: 'server-1',
      now: NOW,
      range: '1y',
    });

    expect(found.edges?.[0]).toBe(first);
    expect(found.long?.reboots).toEqual([boot]);
    expect(found.long?.costs).toEqual([
      { costUsd: 5, harness: 'claude-code', requests: 1, t: first, unpriced: 0 },
    ]);
    expect(found.conditions.map(({ kind }) => kind)).toEqual(['high_cpu']);
    expect(found.changes.map(({ kind }) => kind)).toEqual(['version']);
    expect(bucket).toMatchObject({ costUsd: 5, rebootedAt: boot, sessions: 1, t: first });
    expect(bucket?.conditions.map(({ kind }) => kind)).toEqual(['high_cpu']);
  });
});

describe('readBucket and parseBucketInput', () => {
  test('inspects a 1y day, a recent 30d bucket, empty/newest defaults, pinned spans, and unknown Systems', async () => {
    await using h = await startHub();
    await hear(h);
    await price(h);
    const day = TODAY - 20 * DAY;
    await storeRollups(h, [
      { cpu: [2, 200, 30], load: [0.5, 20, 2], memory: [4, 120, 8], samples: 20, t: day },
      {
        cpu: [10, 600, 94],
        load: [1, 60, 7.9],
        memory: [6, 200, 12],
        samples: 20,
        t: day + 3 * HOUR,
        uptimeMin: 120,
      },
      flat(NOW - 2 * DAY + HOUR),
    ]);
    // The samples that rollup was made from are still there.
    await h.db.sql`
      INSERT INTO vitals_samples (system, t, cpu_busy_percent, memory_total_bytes,
        memory_used_bytes, load_1, load_5, load_15, uptime_seconds, disks, collector_cpu_percent,
        collector_rss_bytes)
      SELECT 'server-1', ${new Date(NOW - 2 * DAY + HOUR)}::timestamptz + n * interval '1 second',
        1, 1, 1, 1, 1, 1, 1, '[]', 0, 0
      FROM generate_series(0, 19) n`;
    const daySec = offset(day);
    await addProcess(h.db.sql, {
      cpuCores: 1,
      cwd: '/srv/work/api',
      end: daySec + 2 * 3600,
      pid: 10,
      readings: 'rollups',
      rssBytes: GIB,
      start: daySec,
      system: 'server-1',
    });
    await addSession(h.db.sql, {
      id: 's1',
      lastCwd: '/srv/work/api',
      model: 'priced-model',
      requests: [daySec + 600, daySec + 1200],
      system: 'server-1',
    });

    const yearBucket = await readBucket(h.db.sql, {
      at: day + 15 * HOUR,
      name: 'server-1',
      now: NOW,
      range: '1y',
    });
    expect(yearBucket).toMatchObject({
      bucketMs: DAY,
      costUsd: 10,
      cpu: { average: 20, high: 94, low: 2 },
      rebootedAt: day + 3 * HOUR,
      rollups: 2,
      samplesPruned: true,
      sessions: 1,
      t: day,
    });
    expect(yearBucket?.processes[0]?.cpuHours).toBeCloseTo(2, 2);

    const recent = await readBucket(h.db.sql, {
      at: NOW - 2 * DAY + 2 * HOUR,
      name: 'server-1',
      now: NOW,
      range: '30d',
    });
    expect(recent).toMatchObject({ bucketMs: 3 * HOUR, samplesPruned: false });

    const empty = await readBucket(h.db.sql, {
      at: NOW - 100 * DAY,
      name: 'server-1',
      now: NOW,
      range: '1y',
    });
    const newest = await readBucket(h.db.sql, {
      at: undefined,
      name: 'server-1',
      now: NOW,
      range: '1y',
    });
    expect(empty).toMatchObject({ cpu: undefined, rollups: 0, t: TODAY - 100 * DAY });
    expect(newest?.t).toBe(TODAY);

    // Pinned span preserves the drawn bucket across a midnight rollover.
    const drawn = await detail(h, '1y');
    const [start, end] = [drawn.edges?.[0] ?? 0, drawn.edges?.[1] ?? 0];
    const pinned = await readBucket(h.db.sql, {
      at: undefined,
      name: 'server-1',
      now: NOW + 13 * HOUR,
      range: '1y',
      span: { end, start },
    });
    expect(pinned).toMatchObject({ end, t: start });
    expect(
      await readBucket(h.db.sql, { at: NOW, name: 'nas-1', now: NOW, range: '1y' }),
    ).toBeUndefined();
  });

  test('filters maintenance/service_restarted notes and reports the peak Condition level held in the bucket', async () => {
    await using h = await startHub();
    await hear(h);
    const day = TODAY - 10 * DAY;
    const daySec = offset(day);
    const nextDaySec = daySec + DAY / 1000;
    await addCondition(h.db.sql, {
      kind: 'pending_update',
      level: 'note',
      raisedAt: daySec + 3600,
      subject: 'apt',
      system: 'server-1',
    });
    await addCondition(h.db.sql, {
      kind: 'service_restarted',
      level: 'warning',
      raisedAt: daySec + 3600,
      subject: 'web',
      system: 'server-1',
    });
    await addCondition(h.db.sql, {
      kind: 'high_cpu',
      level: 'warning',
      raisedAt: daySec + 3600,
      system: 'server-1',
      transitions: [{ at: nextDaySec + 3600, level: 'alert' }],
    });
    await addCondition(h.db.sql, {
      kind: 'high_memory',
      level: 'warning',
      raisedAt: daySec + 3600,
      system: 'server-1',
      transitions: [{ at: daySec + 7200, level: 'alert' }],
    });
    await addCondition(h.db.sql, {
      kind: 'low_disk',
      level: 'alert',
      raisedAt: daySec - 7200,
      subject: '/data',
      system: 'server-1',
      transitions: [{ at: daySec - 3600, level: 'warning' }],
    });

    const found = await readBucket(h.db.sql, {
      at: day + 15 * HOUR,
      name: 'server-1',
      now: NOW,
      range: '1y',
    });
    expect(
      Object.fromEntries(found?.conditions.map(({ kind, level }) => [kind, level]) ?? []),
    ).toEqual({ high_cpu: 'warning', high_memory: 'alert', low_disk: 'warning' });
  });

  test('validates bucket spans and parseBucketInput arguments', async () => {
    await using h = await startHub();
    await hear(h);
    const t = TODAY - 10 * DAY;
    const ask = (range: '1y' | '30d', start: number, end: number) =>
      readBucket(h.db.sql, {
        at: undefined,
        name: 'server-1',
        now: NOW,
        range,
        span: { end, start },
      });

    expect(await failure(ask('1y', t, t))).toContain('span');
    expect(await failure(ask('1y', t, t + 27 * HOUR))).toContain('span');
    expect(await failure(ask('30d', t, t + 6 * HOUR))).toContain('span');
    expect(await failure(ask('1y', NOW + HOUR, NOW + 2 * HOUR))).toContain('span');
    expect(await ask('1y', t, t + 25 * HOUR)).toMatchObject({ t });
    expect(await ask('30d', t, t + 3 * HOUR)).toMatchObject({ t });

    expect(
      parseBucketInput({ at: NOW, name: 'server-1', range: '30d', timeZone: 'Europe/Berlin' }),
    ).toEqual({ at: NOW, name: 'server-1', range: '30d', timeZone: 'Europe/Berlin' });
    expect(
      parseBucketInput({ name: 'server-1', range: '30d', timeZone: 'Not/A_Zone' }).timeZone,
    ).toBeUndefined();
    expect(() => parseBucketInput({ at: NOW, name: 'server-1', range: '7d' })).toThrow(
      'not 30d or 1y',
    );
  });
});
