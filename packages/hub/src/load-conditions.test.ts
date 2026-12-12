import { beforeAll, expect, test } from 'bun:test';

import type { VitalsSample } from '@heimdall/schema';
import { sample } from '@heimdall/schema/testing';
import { SQL } from 'bun';

import { nextSteps } from '../../dashboard/src/lib/attention.ts';
import { readAttention } from '../../dashboard/src/server/attention.ts';
import { parseConditionLimits } from './condition-limits.ts';
import { evaluateConditions } from './evaluate-conditions.ts';
import { evaluateLoadConditions, judgeLoadConditions } from './load-conditions.ts';
import type { LoadConditionFacts } from './load-conditions.ts';
import { holdersAt, holdersText } from './memory-holders.ts';
import { unpair } from './pairing.ts';
import { SYSTEM_CONDITION_THRESHOLDS } from './system-conditions.ts';
import { NOW, push, report, startHub, storeToken } from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';
import { startTestServer } from './testing/postgres.ts';

beforeAll(startTestServer, 60_000);

const MINUTE = 60_000;
const STEP = 15_000;
const GIB = 2 ** 30;

const readings = (from: number, minutes: number, cpu: (minute: number) => number): VitalsSample[] =>
  Array.from({ length: minutes * 4 + 1 }, (_, i) => ({
    ...sample(from + i * STEP),
    cpu: { busyPercent: cpu(i / 4) },
    uptimeSeconds: (from - NOW + i * STEP) / 1000 + 1000,
  }));

const send = async (h: Hub, samples: VitalsSample[], platform: 'darwin' | 'linux' = 'linux') => {
  const last = samples.at(-1);
  if (last === undefined) {
    throw new Error('The fixture needs readings.');
  }
  h.clock.now = Math.max(h.clock.now, last.t);
  const body = { ...report('laptop-1', []), samples, sentAt: h.clock.now };
  body.collector.platform = platform;
  expect((await push(h.hub, body, { token: 'laptop-token' })).status).toBe(200);
};

const evaluate = async (h: Hub, limits = parseConditionLimits(undefined)) => {
  await evaluateConditions(h.db.sql, () => h.clock.now, {
    ...SYSTEM_CONDITION_THRESHOLDS,
    ...limits,
  });
  return (
    await readAttention(h.db.sql, {
      now: h.clock.now,
      systems: [{ name: 'laptop-1', paired: true }],
    })
  ).filter(
    (item) =>
      item.system === 'laptop-1' && (item.kind === 'high_cpu' || item.kind === 'high_memory'),
  );
};

// The same Collector readings as plain database facts, without storing them.
const loadFacts = (
  samples: VitalsSample[],
  overrides: Partial<LoadConditionFacts> = {},
): LoadConditionFacts => ({
  backfilled: [],
  held: [],
  limits: parseConditionLimits(undefined),
  rows: samples.map((row) => ({
    collector_platform: 'linux',
    cpu_busy_percent: row.cpu.busyPercent,
    memory_pressure: row.memory.pressure ?? null,
    memory_total_bytes: String(row.memory.totalBytes),
    memory_used_bytes: String(row.memory.usedBytes),
    t: new Date(row.t),
    uptime_seconds: row.uptimeSeconds,
  })),
  through: undefined,
  ...overrides,
});

const judgedLoad = (facts: LoadConditionFacts, now = facts.rows.at(-1)?.t.getTime() ?? NOW) =>
  judgeLoadConditions(facts, now);

const holder = (name: string, rssBytes: number) => ({ name, pid: 1, rssBytes, start: 'a' });

// Linux memory at 95% for an hour, or macOS pressure; `carrying` picks which
// samples carry a holders list.
const memoryFacts = (
  platform: 'darwin' | 'linux',
  carrying: (t: number, minute: number) => ReturnType<typeof holder>[] | null,
) => {
  const facts = loadFacts(readings(NOW, 60, () => 5));
  for (const [i, row] of facts.rows.entries()) {
    Object.assign(row, {
      collector_platform: platform,
      memory_pressure: platform === 'darwin' ? 'critical' : null,
      memory_total_bytes: String(16 * GIB),
      memory_used_bytes: String(15.2 * GIB),
      top_by_memory: carrying(row.t.getTime(), i / 4),
    });
  }
  return facts;
};

const memoryReason = (facts: LoadConditionFacts) => {
  const verdict = judgedLoad(facts).transitions.findLast(
    (transition) => transition.kind === 'high_memory',
  )?.verdict;
  return typeof verdict === 'object' ? verdict.raise : undefined;
};

const THREE = [
  holder('postgres', 3.1 * GIB),
  holder('node', 1.2 * GIB),
  holder('bun', 800 * 2 ** 20),
];
const PLAIN = /^Memory above 90% for [\d.]+ minutes in the 60 minutes ending \S+Z\.$/;

const holderObservation = () => ({
  bootId: 'boot-1',
  census: { kind: 'partial' as const },
  intervalMs: 15_000,
  top: [],
  topByMemory: [
    { name: 'postgres', pid: 7, rssBytes: Math.round(3.1 * GIB), start: '1' },
    { name: 'node', pid: 8, rssBytes: Math.round(1.2 * GIB), start: '2' },
  ],
});

// Flush this connection's table counters before reading them from a new snapshot.
const vitalsReads = async (sql: SQL) => {
  await sql`SELECT pg_stat_force_next_flush()`;
  await sql`SELECT pg_stat_clear_snapshot()`;
  const [row]: { reads: string }[] = await sql`
    SELECT (seq_tup_read + idx_tup_fetch)::text AS reads
    FROM pg_stat_user_tables WHERE relname = 'vitals_samples'
  `;
  return Number(row?.reads ?? 0);
};

test('CPU judge handles recurring bursts, escalation boundaries, gaps, empty inputs, and stepped recovery', () => {
  expect(judgedLoad(loadFacts([]))).toEqual({
    coverage: { cpuKnown: false, memoryKnown: false },
    transitions: [],
  });

  // Recurring bursts raise note even when newest reading is quiet.
  const bursts = loadFacts(
    readings(NOW, 60, (minute) => (minute <= 20 || (minute > 25 && minute <= 45) ? 95 : 10)),
  );
  expect(judgedLoad(bursts).transitions.at(-1)).toEqual({
    at: new Date(NOW + 60 * MINUTE),
    kind: 'high_cpu',
    verdict: {
      level: 'note',
      raise: 'CPU above 90% for 40 minutes in the 60 minutes ending 2026-10-06T13:00:00.000Z.',
    },
  });

  // Equality (90%) and short spikes do not qualify; sustained busy escalates note -> warning.
  const equal = readings(NOW, 30, () => 90);
  const short = readings(NOW + 30 * MINUTE, 29.75, () => 95);
  expect(judgedLoad(loadFacts(equal)).transitions).toEqual([]);
  expect(judgedLoad(loadFacts([...equal, ...short])).transitions).toEqual([]);
  const escalated = judgedLoad(
    loadFacts([
      ...equal,
      ...short,
      ...readings(NOW + 59.75 * MINUTE, 0.25, () => 95),
      ...readings(NOW + 60 * MINUTE, 90, () => 95),
    ]),
  ).transitions;
  expect(escalated[0]).toMatchObject({
    at: new Date(NOW + 60 * MINUTE),
    kind: 'high_cpu',
    verdict: { level: 'note' },
  });
  expect(escalated.at(-1)).toMatchObject({
    at: new Date(NOW + 150 * MINUTE),
    kind: 'high_cpu',
    verdict: { level: 'warning' },
  });

  // Sleep and reboot leave intervals unknown.
  const gaps = loadFacts([
    ...readings(NOW, 10, () => 95),
    ...readings(NOW + 40 * MINUTE, 10, () => 95),
    ...readings(NOW + 50 * MINUTE + STEP, 0, () => 95).map((row) =>
      Object.assign(row, { uptimeSeconds: 1 }),
    ),
  ]);
  expect(judgedLoad(gaps)).toEqual({
    coverage: { cpuKnown: false, memoryKnown: false },
    transitions: [],
  });

  // Recovery steps down to note when the last hour contains a gap.
  const stepped = loadFacts([
    ...readings(NOW, 120, () => 95),
    ...readings(NOW + 120 * MINUTE, 95, () => 10),
    ...readings(NOW + 255 * MINUTE, 25.25, () => 10),
  ]);
  expect(judgedLoad(stepped).transitions.at(-1)).toMatchObject({
    kind: 'high_cpu',
    verdict: { level: 'note' },
  });
});

test('memory warns only on supported Linux usage or macOS pressure evidence', () => {
  for (const [platform, usedBytes, pressure, expected] of [
    ['linux', 950, null, true],
    ['linux', 750, null, false],
    ['darwin', 950, 'normal', false],
    ['darwin', 950, 'critical', true],
    ['darwin', 950, null, false],
  ] satisfies ['linux' | 'darwin', number, VitalsSample['memory']['pressure'] | null, boolean][]) {
    const facts = loadFacts(readings(NOW, 30, () => 10));
    facts.rows = facts.rows.map((row) => ({
      ...row,
      collector_platform: platform,
      memory_pressure: pressure,
      memory_total_bytes: '1000',
      memory_used_bytes: String(usedBytes),
    }));
    expect(
      judgedLoad(facts).transitions.map(({ kind, verdict }) => [
        kind,
        verdict === 'clear' ? verdict : verdict.level,
      ]),
    ).toEqual(expected ? [['high_memory', 'warning']] : []);
  }

  const macPressure = loadFacts(readings(NOW, 30, () => 10));
  macPressure.rows = macPressure.rows.map((row) => ({
    ...row,
    collector_platform: 'darwin',
    memory_pressure: 'warning',
    memory_total_bytes: '1000',
    memory_used_bytes: '500',
  }));
  expect(judgedLoad(macPressure).transitions).toEqual([
    {
      at: new Date(NOW + 30 * MINUTE),
      kind: 'high_memory',
      verdict: {
        level: 'warning',
        raise: 'Memory pressure for 30 minutes in the 60 minutes ending 2026-10-06T12:30:00.000Z.',
      },
    },
  ]);
});

test('High memory reasons name largest holders on Linux and macOS, while High CPU never names holders', () => {
  const linux = memoryReason(memoryFacts('linux', (_, m) => (m % 1 === 0 ? THREE : null)));
  expect(linux).toMatch(
    /^Memory above 90% for [\d.]+ minutes in the 60 minutes ending \S+Z; largest: postgres 3\.1 GiB, node 1\.2 GiB, bun 800 MiB\.$/,
  );
  expect(linux?.match(/\.$/g)).toHaveLength(1);

  expect(memoryReason(memoryFacts('darwin', () => THREE))).toMatch(
    /^Memory pressure for [\d.]+ minutes in the .* ending \S+Z; largest: postgres 3\.1 GiB/,
  );

  const cpu = loadFacts(readings(NOW, 60, () => 95));
  for (const row of cpu.rows) {
    Object.assign(row, { top_by_memory: THREE });
  }
  const verdicts = judgedLoad(cpu).transitions.filter((t) => t.kind === 'high_cpu');
  expect(verdicts.length).toBeGreaterThan(0);
  for (const { verdict } of verdicts) {
    expect(typeof verdict === 'object' ? verdict.raise : '').not.toContain('largest');
  }
});

test('memory holders respect recency, boot boundaries, and empty-list overrides', () => {
  expect(memoryReason(memoryFacts('linux', () => null))).toMatch(PLAIN);
  expect(memoryReason(memoryFacts('linux', () => []))).toMatch(PLAIN);
  expect(memoryReason(memoryFacts('linux', (_, m) => (m === 0 ? THREE : null)))).toMatch(PLAIN);

  const atZero = memoryFacts('linux', (_, m) => (m === 0 ? THREE : null));
  expect(holdersAt(atZero.rows, 8)).toHaveLength(3);
  expect(holdersAt(atZero.rows, 9)).toEqual([]);

  // Rebooted 20 seconds before row 4: carrier at row 0 is from the old boot.
  const rebooted = memoryFacts('linux', (_, m) => (m === 0 ? THREE : null)).rows;
  Object.assign(rebooted[4] ?? {}, { uptime_seconds: 20 });
  expect(holdersAt(rebooted, 4)).toEqual([]);

  // An empty carrier overrides an earlier non-empty one.
  const cleared = memoryFacts('linux', (_, m) => {
    if (m === 59) {
      return THREE;
    }
    return m === 60 ? [] : null;
  });
  expect(holdersAt(cleared.rows, cleared.rows.length - 1)).toEqual([]);
  expect(memoryReason(cleared)).toMatch(PLAIN);
});

test('long holder names truncate by code point without splitting surrogate pairs', () => {
  const long = Array.from({ length: 5 }, (_, i) =>
    holder(`${'x'.repeat(80)}${String(i)}`, 2 * GIB),
  );
  const reason = memoryReason(memoryFacts('linux', () => long)) ?? '';
  expect(reason).toContain('largest:');
  expect(reason).not.toContain('x'.repeat(31));

  const name = `${'a'.repeat(28)}😀zz`;
  const text = holdersText([holder(name, 2 * GIB)]);
  expect(text).toBe(`${'a'.repeat(28)}😀… 2.0 GiB`);
  expect(text.isWellFormed()).toBe(true);
  expect(holdersText([holder(`${'a'.repeat(29)}😀zz`, 2 * GIB)]).isWellFormed()).toBe(true);
});

test('idle load evaluations read at most the latest eligible sample across connections', async () => {
  await using h = await startHub();
  await send(
    h,
    readings(NOW, 240, () => 95),
  );
  const limits = parseConditionLimits(undefined);
  await evaluate(h, limits);
  await h.db.sql`VACUUM vitals_samples`;
  await using sql = new SQL({ max: 1, url: h.db.url.href });
  const before = await vitalsReads(sql);
  h.clock.now += MINUTE;
  await evaluateLoadConditions(sql, () => h.clock.now, limits);
  expect((await vitalsReads(sql)) - before).toBeLessThanOrEqual(1);

  const unchanged = await vitalsReads(sql);
  await evaluateLoadConditions(
    sql,
    () => h.clock.now,
    parseConditionLimits({
      disk: { note: 71 },
      process: { cores: 2 },
      systems: { 'laptop-1': { updates: { rebootWarningDays: 10 } } },
    }),
  );
  expect((await vitalsReads(sql)) - unchanged).toBeLessThanOrEqual(1);
  expect((await evaluate(h, limits))[0]?.level).toBe('warning');
});

test('sleep, reboot, and far-future samples cannot invent busy time or hide judged evidence', async () => {
  await using h = await startHub();
  await send(
    h,
    readings(NOW, 10, () => 95),
  );
  await send(
    h,
    readings(NOW + 40 * MINUTE, 10, () => 95),
  );
  expect(await evaluate(h)).toEqual([]);

  const reboot = readings(NOW + 50 * MINUTE, 0, () => 95).map((row) =>
    Object.assign(row, { uptimeSeconds: 1 }),
  );
  await send(h, reboot);
  const saved = h.clock.now;
  await send(
    h,
    readings(NOW + 10 * 60 * MINUTE, 30, () => 95),
  );
  h.clock.now = saved;
  expect(await evaluate(h)).toEqual([]);

  // Fresh open CPU note is not hidden by a far-future sample, and holds unknown after sleep.
  await using open = await startHub();
  await send(
    open,
    readings(NOW, 30, () => 95),
  );
  await evaluate(open);
  const judgedAt = open.clock.now;
  await send(
    open,
    readings(NOW + 24 * 60 * MINUTE, 0, () => 10),
  );
  open.clock.now = judgedAt;
  expect(await evaluate(open)).toEqual([
    expect.objectContaining({
      checkedAt: judgedAt,
      evidence: 'current',
      kind: 'high_cpu',
      level: 'note',
    }),
  ]);
  await send(
    open,
    readings(NOW + 120 * MINUTE, 0, () => 10),
  );
  expect(await evaluate(open)).toEqual([
    expect.objectContaining({ evidence: 'unknown', kind: 'high_cpu', level: 'note' }),
  ]);
});

test('cached windows rejudge when future samples become eligible, clocks roll back, or memory limits change', async () => {
  await using future = await startHub();
  await send(
    future,
    readings(NOW, 30, () => 10),
  );
  expect(await evaluate(future)).toEqual([]);
  const quietAt = future.clock.now;
  await send(
    future,
    readings(NOW + 120 * MINUTE, 30, () => 95),
  );
  const futureAt = future.clock.now;
  future.clock.now = quietAt;
  expect(await evaluate(future)).toEqual([]);
  future.clock.now = futureAt;
  expect((await evaluate(future))[0]).toMatchObject({ kind: 'high_cpu', level: 'note' });

  await using rollback = await startHub();
  await send(
    rollback,
    readings(NOW, 30, () => 95).map((row) =>
      Object.assign(row, { memory: { totalBytes: 1000, usedBytes: 850 } }),
    ),
  );
  const latestAt = rollback.clock.now;
  rollback.clock.now += 8 * 60 * MINUTE;
  expect(await evaluate(rollback)).toEqual([]);
  rollback.clock.now = latestAt + MINUTE;
  expect((await evaluate(rollback)).map(({ kind, level }) => [kind, level])).toEqual([
    ['high_cpu', 'note'],
  ]);
  const configured = parseConditionLimits({ memory: { percent: 80 } });
  expect(
    (await evaluate(rollback, configured)).find(({ kind }) => kind === 'high_memory'),
  ).toMatchObject({
    kind: 'high_memory',
    level: 'warning',
  });
});

test('silence holds warning, fresh recovery clears it, and recurrence opens a new occurrence', async () => {
  await using h = await startHub();
  await send(
    h,
    readings(NOW, 120, () => 95),
  );
  const [warning] = await evaluate(h);
  expect(warning?.level).toBe('warning');
  if (warning === undefined) {
    throw new Error('Expected the warning.');
  }
  expect(nextSteps(warning).short).toBe('Find what keeps using CPU');

  h.clock.now += 6 * 60 * MINUTE;
  expect((await evaluate(h))[0]?.level).toBe('warning');

  await send(
    h,
    readings(h.clock.now, 121, () => 10),
  );
  expect(await evaluate(h)).toEqual([]);

  const quiet = h.clock.now;
  await send(
    h,
    readings(quiet, 30, () => 95),
  );
  const [again] = await evaluate(h);
  expect(again?.level).toBe('note');
  expect(again?.firstDetected).toBeGreaterThan(warning.firstDetected);
});

test('per-System limits apply, unpairing withdraws load Conditions, and re-pairing rejudges unchanged evidence', async () => {
  await using h = await startHub();
  await send(
    h,
    readings(NOW, 120, () => 85),
  );
  expect(await evaluate(h)).toEqual([]);
  const configured = parseConditionLimits({
    systems: { 'laptop-1': { cpu: { noteMinutes: 20, percent: 80 } } },
  });
  const [first] = await evaluate(h, configured);
  expect(first?.level).toBe('warning');

  await unpair(h.db.sql, 'laptop-1');
  expect(await evaluate(h, configured)).toEqual([]);

  await storeToken(h.db.sql, { pairedAt: NOW, system: 'laptop-1', token: 'laptop-token' });
  h.clock.now += MINUTE;
  const [next] = await evaluate(h, configured);
  expect(next?.level).toBe('warning');
  expect(next?.firstDetected).not.toBe(first?.firstDetected);
});

test('missing macOS pressure or zero memory total holds warnings with unknown evidence', async () => {
  await using mac = await startHub();
  await send(
    mac,
    readings(NOW, 30, () => 10).map((row) =>
      Object.assign(row, { memory: { pressure: 'warning', totalBytes: 1000, usedBytes: 950 } }),
    ),
    'darwin',
  );
  expect((await evaluate(mac))[0]?.level).toBe('warning');
  await send(
    mac,
    readings(mac.clock.now, 61, () => 10).map((row) =>
      Object.assign(row, { memory: { totalBytes: 1000, usedBytes: 950 } }),
    ),
    'darwin',
  );
  expect(await evaluate(mac)).toEqual([
    expect.objectContaining({ evidence: 'unknown', kind: 'high_memory', level: 'warning' }),
  ]);

  await using zero = await startHub();
  await send(
    zero,
    readings(NOW, 30, () => 10).map((row) =>
      Object.assign(row, { memory: { totalBytes: 1000, usedBytes: 950 } }),
    ),
  );
  expect((await evaluate(zero))[0]?.level).toBe('warning');
  await send(
    zero,
    readings(zero.clock.now + STEP, 0, () => 10).map((row) =>
      Object.assign(row, { memory: { totalBytes: 0, usedBytes: 0 } }),
    ),
  );
  expect(await evaluate(zero)).toEqual([
    expect.objectContaining({ evidence: 'unknown', kind: 'high_memory', level: 'warning' }),
  ]);
});

test('delayed completed episodes and multi-batch old backlogs backfill once without disturbing later open occurrences', async () => {
  // Historical replay behind an open occurrence records the old episode once and keeps the open one.
  await using replay = await startHub();
  await send(
    replay,
    readings(NOW + 120 * MINUTE, 0, () => 10),
  );
  await evaluate(replay);
  await send(
    replay,
    readings(NOW + 300 * MINUTE, 30, () => 95),
  );
  const [current] = await evaluate(replay);
  expect(current?.level).toBe('note');

  const delayed = readings(NOW, 91, (minute) => (minute <= 30 ? 95 : 10));
  await send(replay, delayed);
  expect((await evaluate(replay))[0]?.firstDetected).toBe(current?.firstDetected);
  // Resending delayed samples + overlapping sample does not duplicate history.
  await send(replay, delayed);
  await send(
    replay,
    readings(NOW + STEP / 2, 0, () => 95),
  );
  expect((await evaluate(replay))[0]?.firstDetected).toBe(current?.firstDetected);
  expect(
    await replay.db.sql`
      SELECT count(*)::int AS n, count(*) FILTER (WHERE cleared_at IS NULL)::int AS open
      FROM conditions WHERE kind = 'high_cpu'
    `,
  ).toEqual([{ n: 2, open: 1 }]);

  // Multi-batch old backlog records separate closed episodes without raising a current problem.
  await using backlog = await startHub();
  await send(
    backlog,
    readings(NOW, 60, (minute) => (minute <= 40 ? 95 : 10)),
  );
  backlog.clock.now = NOW + 8 * 60 * MINUTE;
  expect(await evaluate(backlog)).toEqual([]);
  await send(
    backlog,
    readings(NOW + 60 * MINUTE, 181, (minute) => (minute > 90 && minute <= 130 ? 95 : 10)),
  );
  expect(await evaluate(backlog)).toEqual([]);
  expect(
    await backlog.db.sql`
      SELECT count(*)::int AS n, count(*) FILTER (WHERE cleared_at IS NULL)::int AS open
      FROM conditions WHERE kind = 'high_cpu'
    `,
  ).toEqual([{ n: 2, open: 0 }]);
});

test('incomplete old episodes, dirty replay cutoffs, and 1000-sample split drains preserve episodes until recovery', async () => {
  await using dirty = await startHub();
  await send(
    dirty,
    readings(NOW + 95 * MINUTE, 5, () => 10),
  );
  await evaluate(dirty);
  await send(
    dirty,
    readings(NOW, 40, (minute) => (minute <= 35 ? 95 : 10)),
  );
  await evaluate(dirty);
  await send(
    dirty,
    readings(NOW + 100 * MINUTE, 120, () => 10),
  );
  expect(await evaluate(dirty)).toEqual([]);
  expect(
    await dirty.db.sql`
      SELECT count(*)::int AS n, count(*) FILTER (WHERE cleared_at IS NULL)::int AS open
      FROM conditions WHERE kind = 'high_cpu'
    `,
  ).toEqual([{ n: 1, open: 0 }]);

  // 1000-sample Report drain split across sleep preserves the episode.
  await using split = await startHub();
  const queued = [
    ...readings(NOW, 220, (minute) => (minute > 170 && minute <= 210 ? 95 : 10)),
    ...readings(NOW + 280 * MINUTE, 200, () => 10),
  ];
  await send(split, queued.slice(0, 1000));
  split.clock.now = NOW + 480 * MINUTE;
  await evaluate(split);
  await send(split, queued.slice(1000));
  expect(await evaluate(split)).toEqual([]);
  expect(
    await split.db.sql`
      SELECT count(*)::int AS n, count(*) FILTER (WHERE cleared_at IS NULL)::int AS open
      FROM conditions WHERE kind = 'high_cpu'
    `,
  ).toEqual([{ n: 1, open: 0 }]);
});

test('dirty and memory replays count each live CPU episode once', async () => {
  for (const [trigger, quiet, expected] of [
    ['dirty', 0, 1],
    ['dirty', 40, 2],
    ['memory', 0, 1],
  ] satisfies ['dirty' | 'memory', number, number][]) {
    // oxlint-disable-next-line no-await-in-loop -- one Hub per replay scenario.
    await using h = await startHub();
    // oxlint-disable-next-line no-await-in-loop -- sequential ingestion.
    await send(
      h,
      readings(NOW, 40, () => 95),
    );
    // oxlint-disable-next-line no-await-in-loop -- sequential evaluation.
    await evaluate(h);
    const old = readings(NOW + 40 * MINUTE, 60, () => 10);
    if (trigger === 'memory') {
      for (const row of old) {
        if (row.t > NOW + 60 * MINUTE) {
          row.memory = { totalBytes: 1000, usedBytes: 950 };
        }
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- sequential ingestion.
    await send(h, old);
    h.clock.now = NOW + 480 * MINUTE;
    // oxlint-disable-next-line no-await-in-loop -- sequential evaluation.
    expect((await evaluate(h))[0]?.level).toBe('note');
    if (trigger === 'dirty') {
      // oxlint-disable-next-line no-await-in-loop -- sequential ingestion.
      await send(
        h,
        readings(NOW + 70.1 * MINUTE, 0, () => 10),
      );
    }
    // oxlint-disable-next-line no-await-in-loop -- sequential ingestion.
    await send(
      h,
      readings(NOW + 480 * MINUTE, quiet + 100, (minute) =>
        minute > quiet && minute <= quiet + 35 ? 95 : 10,
      ),
    );
    // oxlint-disable-next-line no-await-in-loop -- sequential evaluation.
    expect(await evaluate(h)).toEqual([]);
    // oxlint-disable-next-line no-await-in-loop -- sequential verification.
    const rows: { n: number; open: number }[] = await h.db.sql`
      SELECT count(*)::int AS n, count(*) FILTER (WHERE cleared_at IS NULL)::int AS open
      FROM conditions WHERE kind = 'high_cpu'
    `;
    expect(rows).toEqual([{ n: expected, open: 0 }]);
  }
});

test('stored, short-window, and backfilled High memory Conditions include memory holders read from the database', async () => {
  // Short windows (< 2 min) still reach a carrier from 1:30 earlier.
  await using shortWin = await startHub();
  const shortLimits = parseConditionLimits({
    cpu: {
      noteMinutes: 0.25,
      noteWindowMinutes: 0.25,
      warningMinutes: 0.5,
      warningWindowMinutes: 0.5,
    },
    memory: { percent: 90, warningMinutes: 0.25, warningWindowMinutes: 0.5 },
  });
  await send(
    shortWin,
    readings(NOW, 10, () => 10).map((row, i) =>
      Object.assign(row, {
        memory: { totalBytes: 1000, usedBytes: 100 },
        ...(i === 35 ? { processes: holderObservation() } : {}),
      }),
    ),
  );
  await evaluate(shortWin, shortLimits);
  await send(
    shortWin,
    readings(NOW + 10 * MINUTE + STEP, 1, () => 10).map((row) =>
      Object.assign(row, { memory: { totalBytes: 1000, usedBytes: 950 } }),
    ),
  );
  await evaluate(shortWin, shortLimits);
  const [shortRow]: { reason: string }[] = await shortWin.db.sql`
    SELECT raised_reason AS reason FROM conditions WHERE kind = 'high_memory' AND system = 'laptop-1'
  `;
  expect(shortRow?.reason).toMatch(/; largest: postgres 3\.1 GiB, node 1\.2 GiB\.$/);

  // Backfilled High memory episode names the holders its samples carried.
  await using backfilled = await startHub();
  const limits = parseConditionLimits({
    memory: { percent: 90, warningMinutes: 5, warningWindowMinutes: 10 },
  });
  await send(
    backfilled,
    readings(NOW + 120 * MINUTE, 0, () => 10),
  );
  await evaluate(backfilled, limits);
  await send(
    backfilled,
    readings(NOW, 60, () => 10).map((row, i) =>
      Object.assign(row, {
        memory: { totalBytes: 1000, usedBytes: i <= 4 * 20 ? 950 : 100 },
        processes: holderObservation(),
      }),
    ),
  );
  await evaluate(backfilled, limits);
  const found: { reason: string; cleared: boolean }[] = await backfilled.db.sql`
    SELECT raised_reason AS reason, cleared_at IS NOT NULL AS cleared
    FROM conditions WHERE kind = 'high_memory' AND system = 'laptop-1'
  `;
  expect(found).toHaveLength(1);
  expect(found[0]?.cleared).toBe(true);
  expect(found[0]?.reason).toContain('; largest: postgres 3.1 GiB');
});
