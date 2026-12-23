import { expect, test } from 'bun:test';

import type { HarnessProcess } from '@heimdall/schema';

import { listHarnessProcesses, listHarnessProcessSamples } from './harness-processes.ts';
import { pruneVitals } from './retention.ts';
import { NOW, push, report, startHub } from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';

const START = NOW - 3_600_000;

const running = (over: Partial<HarnessProcess> = {}): HarnessProcess => ({
  cpuMicros: 5_000_000,
  cwd: '/work/project',
  harness: 'claude-code',
  lastSeenAt: NOW,
  peakRssBytes: 600,
  pid: 4242,
  repository: '/work/project',
  rssBytes: 500,
  startedAt: START,
  ...over,
});

const TOKENS = { 'laptop-1': 'laptop-token', 'server-1': 'server-token' } as const;

// Pushes a Report from `system` sent at `sentAt` carrying `processes`.
const pushProcesses = async (
  h: Hub,
  system: keyof typeof TOKENS,
  processes: HarnessProcess[] | undefined,
  { sentAt = NOW, t = sentAt }: { sentAt?: number; t?: number } = {},
) => {
  const response = await push(
    h.hub,
    {
      ...report(system, [t]),
      sentAt,
      ...(processes === undefined ? {} : { harnessProcesses: { processes } }),
    },
    { token: TOKENS[system] },
  );
  expect(response.status).toBe(200);
};

const rowsOf = (h: Hub, system: string) => listHarnessProcesses(h.db.sql, system);
const samplesOf = (h: Hub, system: string) => listHarnessProcessSamples(h.db.sql, system);

const DAY = 86_400_000;

test('stores a running process, updates in place with monotonic peak RSS, and records an explicit end', async () => {
  await using h = await startHub();
  await pushProcesses(h, 'laptop-1', [running()]);

  expect(await rowsOf(h, 'laptop-1')).toEqual([
    {
      cwd: '/work/project',
      endMissed: false,
      endedAt: undefined,
      harness: 'claude-code',
      lastSeenAt: NOW,
      peakRssBytes: 600,
      pid: 4242,
      repository: '/work/project',
      startedAt: START,
    },
  ]);

  await pushProcesses(
    h,
    'laptop-1',
    [running({ cpuMicros: 9_000_000, lastSeenAt: NOW + 15_000, peakRssBytes: 400, rssBytes: 300 })],
    { sentAt: NOW + 15_000, t: NOW + 15_000 },
  );
  const updated = await rowsOf(h, 'laptop-1');
  expect(updated).toHaveLength(1);
  expect(updated[0]).toMatchObject({ lastSeenAt: NOW + 15_000, peakRssBytes: 600 });
  expect((await samplesOf(h, 'laptop-1')).map((r) => [r.t, r.cpuMicros, r.rssBytes])).toEqual([
    [NOW, 5_000_000, 500],
    [NOW + 15_000, 9_000_000, 300],
  ]);

  await pushProcesses(
    h,
    'laptop-1',
    [running({ endedAt: NOW + 30_000, lastSeenAt: NOW + 30_000 })],
    { sentAt: NOW + 30_000, t: NOW + 30_000 },
  );
  expect((await rowsOf(h, 'laptop-1'))[0]).toMatchObject({
    endMissed: false,
    endedAt: NOW + 30_000,
  });
});

test('a start time a second apart is the same open process, and a pid reused much later is another', async () => {
  await using h = await startHub();
  await pushProcesses(h, 'laptop-1', [running()]);
  await pushProcesses(
    h,
    'laptop-1',
    [running({ lastSeenAt: NOW + 15_000, startedAt: START + 1000 })],
    { sentAt: NOW + 15_000, t: NOW + 15_000 },
  );
  expect(await rowsOf(h, 'laptop-1')).toEqual([
    expect.objectContaining({ endMissed: false, endedAt: undefined, lastSeenAt: NOW + 15_000 }),
  ]);

  await pushProcesses(h, 'laptop-1', [running({ startedAt: START + 600_000 })], {
    sentAt: NOW + 30_000,
    t: NOW + 30_000,
  });
  expect((await rowsOf(h, 'laptop-1')).map((r) => r.startedAt)).toEqual([START, START + 600_000]);
});

test('unlisted processes close as missed on partial or empty sections, and a later explicit end replaces the missed one', async () => {
  await using h = await startHub();
  await pushProcesses(h, 'laptop-1', [running(), running({ pid: 5000 })]);
  await pushProcesses(h, 'laptop-1', [running({ lastSeenAt: NOW + 15_000, pid: 5000 })], {
    sentAt: NOW + 15_000,
    t: NOW + 15_000,
  });

  const partial = await rowsOf(h, 'laptop-1');
  expect(partial.find((r) => r.pid === 4242)).toMatchObject({ endMissed: true, endedAt: NOW });
  expect(partial.find((r) => r.pid === 5000)?.endedAt).toBeUndefined();

  await pushProcesses(h, 'laptop-1', [], { sentAt: NOW + 30_000, t: NOW + 30_000 });
  expect((await rowsOf(h, 'laptop-1')).find((r) => r.pid === 5000)).toMatchObject({
    endMissed: true,
    endedAt: NOW + 15_000,
  });

  // Explicit end reported later replaces the missed closure.
  await pushProcesses(h, 'laptop-1', [running({ endedAt: NOW + 10_000 })], {
    sentAt: NOW + 45_000,
    t: NOW + 45_000,
  });
  expect((await rowsOf(h, 'laptop-1')).find((r) => r.pid === 4242)).toMatchObject({
    endMissed: false,
    endedAt: NOW + 10_000,
  });
});

test('omitted sections, other Systems, and out-of-order older sections do not close running processes', async () => {
  await using h = await startHub();
  h.clock.now = NOW + 60_000;
  await pushProcesses(h, 'laptop-1', [running()], { sentAt: NOW + 15_000, t: NOW + 15_000 });

  // Omitted section changes nothing.
  await pushProcesses(h, 'laptop-1', undefined, { sentAt: NOW + 20_000, t: NOW + 20_000 });
  // Another System's empty section never touches laptop-1.
  await pushProcesses(h, 'server-1', [], { sentAt: NOW + 25_000, t: NOW + 25_000 });
  // An older section sent before NOW + 15_000 does not close pid 4242.
  await pushProcesses(h, 'laptop-1', [running({ lastSeenAt: NOW - 15_000, pid: 7 })], {
    sentAt: NOW,
    t: NOW,
  });

  const rows = await rowsOf(h, 'laptop-1');
  expect(rows.find((r) => r.pid === 4242)).toMatchObject({ endedAt: undefined, lastSeenAt: NOW });
  expect(rows.find((r) => r.pid === 7)?.endedAt).toBeUndefined();
  expect(await rowsOf(h, 'server-1')).toEqual([]);
});

test('fills in and updates cwd and repository, clears repository outside a repo, and keeps both when cwd is unreadable', async () => {
  await using h = await startHub();
  await pushProcesses(h, 'laptop-1', [running({ cwd: null, repository: null })]);
  expect((await rowsOf(h, 'laptop-1'))[0]).toMatchObject({ cwd: null, repository: null });

  await pushProcesses(h, 'laptop-1', [running({ lastSeenAt: NOW + 15_000 })], {
    sentAt: NOW + 15_000,
    t: NOW + 15_000,
  });
  expect((await rowsOf(h, 'laptop-1'))[0]).toMatchObject({
    cwd: '/work/project',
    repository: '/work/project',
  });

  // Omitting repository (older Collector) keeps the resolved repository.
  const { repository: _, ...older } = running({ lastSeenAt: NOW + 30_000 });
  await pushProcesses(h, 'laptop-1', [older], { sentAt: NOW + 30_000, t: NOW + 30_000 });
  expect((await rowsOf(h, 'laptop-1'))[0]?.repository).toBe('/work/project');

  // Unreadable cwd keeps the prior cwd and repository.
  await pushProcesses(
    h,
    'laptop-1',
    [running({ cwd: null, lastSeenAt: NOW + 45_000, repository: null })],
    { sentAt: NOW + 45_000, t: NOW + 45_000 },
  );
  expect((await rowsOf(h, 'laptop-1'))[0]).toMatchObject({
    cwd: '/work/project',
    repository: '/work/project',
  });

  // Moving to a readable directory outside any repository clears repository.
  await pushProcesses(
    h,
    'laptop-1',
    [running({ cwd: '/tmp/scratch', lastSeenAt: NOW + 60_000, repository: null })],
    { sentAt: NOW + 60_000, t: NOW + 60_000 },
  );
  expect((await rowsOf(h, 'laptop-1'))[0]).toMatchObject({ cwd: '/tmp/scratch', repository: null });
});

// A path of `bytes` bytes that does not compress, as an index would store it.
const longPath = (bytes: number) => {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_';
  const random = crypto.getRandomValues(new Uint8Array(bytes - 1));
  return `/${Array.from(random, (byte) => chars[byte % chars.length]).join('')}`;
};

test('a working directory and repository as long as a Report allows are stored', async () => {
  await using h = await startHub();
  const cwd = longPath(4096);
  const repository = longPath(4096);

  await pushProcesses(h, 'laptop-1', [running({ cwd, repository })]);

  expect((await rowsOf(h, 'laptop-1'))[0]).toMatchObject({ cwd, repository });
});

test('rapid PID reuse within and past the start window keeps both processes distinct and ended rows ended', async () => {
  for (const apart of [3000, 7000]) {
    // oxlint-disable-next-line no-await-in-loop -- one Hub per reuse spacing.
    await using h = await startHub();
    // oxlint-disable-next-line no-await-in-loop -- in order.
    await pushProcesses(h, 'laptop-1', [running()]);
    // oxlint-disable-next-line no-await-in-loop -- in order.
    await pushProcesses(
      h,
      'laptop-1',
      [
        running({ endedAt: NOW + 15_000 }),
        running({ lastSeenAt: NOW + 15_000, startedAt: START + apart }),
      ],
      { sentAt: NOW + 15_000, t: NOW + 15_000 },
    );
    // oxlint-disable-next-line no-await-in-loop -- in order.
    expect((await rowsOf(h, 'laptop-1')).map((r) => [r.startedAt, r.endedAt])).toEqual([
      [START, NOW + 15_000],
      [START + apart, undefined],
    ]);

    // Follow-up listing only the reusing process keeps the ended one ended.
    // oxlint-disable-next-line no-await-in-loop -- in order.
    await pushProcesses(
      h,
      'laptop-1',
      [running({ lastSeenAt: NOW + 30_000, startedAt: START + apart })],
      { sentAt: NOW + 30_000, t: NOW + 30_000 },
    );
    // oxlint-disable-next-line no-await-in-loop -- in order.
    expect((await rowsOf(h, 'laptop-1')).map((r) => [r.startedAt, r.endedAt, r.endMissed])).toEqual(
      [
        [START, NOW + 15_000, false],
        [START + apart, undefined, false],
      ],
    );
  }
});

// A Report from a Collector whose clock ran a day ahead of the Hub's.
const AHEAD = NOW + DAY;

test('processes stored from a Collector clock ahead of the Hub are updated or closed by a later good clock', async () => {
  await using h = await startHub();
  await pushProcesses(h, 'laptop-1', [running({ pid: 4242 }), running({ pid: 5000 })], {
    sentAt: AHEAD,
    t: NOW,
  });
  await pushProcesses(h, 'laptop-1', [running({ endedAt: NOW + 15_000, pid: 4242 })], {
    sentAt: NOW + 15_000,
    t: NOW + 15_000,
  });

  const rows = await rowsOf(h, 'laptop-1');
  expect(rows.find((r) => r.pid === 4242)).toMatchObject({
    endMissed: false,
    endedAt: NOW + 15_000,
  });
  expect(rows.find((r) => r.pid === 5000)).toMatchObject({ endMissed: true, endedAt: NOW });
});

// The 5-minute rollups of a System's process samples, by process start and bucket.
const rollupsOf = async (h: Hub) => {
  const rows: {
    bucket: Date;
    cpu_micros_max: string;
    cpu_micros_min: string;
    rss_max: string;
    rss_min: string;
    rss_sum: string;
    samples: number;
  }[] = await h.db.sql`
    SELECT r.bucket, r.samples, r.cpu_micros_min, r.cpu_micros_max, r.rss_min, r.rss_sum, r.rss_max
    FROM harness_process_rollups r ORDER BY r.bucket
  `;
  return rows.map((r) => ({
    bucket: r.bucket.getTime(),
    cpu: [Number(r.cpu_micros_min), Number(r.cpu_micros_max)],
    rss: [Number(r.rss_min), Number(r.rss_sum), Number(r.rss_max)],
    samples: r.samples,
  }));
};

test('readings deduplicate on resend and roll up into 5-minute buckets once', async () => {
  await using h = await startHub();
  // NOW is on a 5-minute boundary.
  const readings = [
    running({ cpuMicros: 1_000_000, lastSeenAt: NOW, rssBytes: 100 }),
    running({ cpuMicros: 3_000_000, lastSeenAt: NOW + 15_000, rssBytes: 300 }),
    running({ cpuMicros: 4_000_000, lastSeenAt: NOW + 300_000, rssBytes: 200 }),
  ];
  for (const reading of readings) {
    // oxlint-disable-next-line no-await-in-loop -- in order.
    await pushProcesses(h, 'laptop-1', [reading], {
      sentAt: reading.lastSeenAt,
      t: reading.lastSeenAt,
    });
  }
  // Resent: stored and rolled up no second time.
  await pushProcesses(h, 'laptop-1', [readings[1] ?? running()], {
    sentAt: NOW + 301_000,
    t: NOW + 301_000,
  });

  expect(await samplesOf(h, 'laptop-1')).toHaveLength(3);
  expect(await rollupsOf(h)).toEqual([
    { bucket: NOW, cpu: [1_000_000, 3_000_000], rss: [100, 400, 300], samples: 2 },
    { bucket: NOW + 300_000, cpu: [4_000_000, 4_000_000], rss: [200, 200, 200], samples: 1 },
  ]);
});

test('pruning removes process samples after 14 days and their rollups after a year, and keeps the processes', async () => {
  await using h = await startHub();
  await pushProcesses(h, 'laptop-1', [running({ lastSeenAt: NOW - 20 * DAY })], {
    t: NOW - 20 * DAY,
  });
  await pushProcesses(h, 'laptop-1', [running({ lastSeenAt: NOW - 400 * DAY, pid: 7 })], {
    t: NOW - 400 * DAY,
  });

  const { pruned } = await pruneVitals(h.db.sql, {
    now: NOW,
    windows: () => ({ rawVitalsDays: 14, rollupDays: 365 }),
  });

  expect(pruned).toMatchObject({ processRollups: 1, processSamples: 2 });
  expect(await samplesOf(h, 'laptop-1')).toEqual([]);
  expect((await rollupsOf(h)).map((r) => r.bucket)).toEqual([NOW - 20 * DAY]);
  expect(await rowsOf(h, 'laptop-1')).toHaveLength(2);
});
