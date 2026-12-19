import { describe, expect, test } from 'bun:test';

import type { ProcessSeries, SessionRow } from '../server/system-detail-types.ts';
import {
  coresWords,
  cpuWords,
  harnessLanes,
  holdingBucket,
  laneCores,
  memoryPercentBuckets,
  memoryWords,
  sessionsAt,
} from './system-readings.ts';

const MINUTE = 60_000;
const BUCKET = 5 * MINUTE;
const T0 = Date.UTC(2026, 11, 18, 8, 0);
const GIB = 1024 ** 3;

const series = (
  processId: number,
  harness: string,
  cores: (number | null)[],
  project?: string,
): ProcessSeries => ({
  harness,
  pid: 100 + processId,
  points: cores.map((value, index) => ({ cores: value, t: T0 + index * BUCKET })),
  processId,
  project,
});

const row = (sessionId: string, from: number, to: number): SessionRow => ({
  branch: undefined,
  costUsd: undefined,
  harness: 'codex',
  project: undefined,
  sessionId,
  source: 'codex',
  stretches: [{ endedAt: to, link: 'linked', startedAt: from }],
});

describe('the reading at a pinned time', () => {
  test('is the bucket holding it, or nothing where the Hub has no bucket', () => {
    const buckets = [
      { t: T0, value: 1 },
      { t: T0 + 2 * BUCKET, value: 3 },
    ];
    expect(holdingBucket(buckets, T0 + 2 * MINUTE, { bucketMs: BUCKET })).toEqual(buckets[0]);
    expect(holdingBucket(buckets, T0 + BUCKET + MINUTE, { bucketMs: BUCKET })).toBeUndefined();
  });

  test('over a long range is the bucket between the edges holding it, however long the day', () => {
    const edges = [T0, T0 + 23 * 60 * MINUTE, T0 + 47 * 60 * MINUTE];
    const buckets = [
      { t: T0, value: 1 },
      { t: edges[1] ?? 0, value: 2 },
    ];
    expect(
      holdingBucket(buckets, T0 + 23 * 60 * MINUTE - 1, { bucketMs: 24 * 60 * MINUTE, edges }),
    ).toEqual(buckets[0]);
    expect(
      holdingBucket(buckets, T0 + 46 * 60 * MINUTE, { bucketMs: 24 * 60 * MINUTE, edges }),
    ).toEqual(buckets[1]);
  });

  test('names a CPU peak above its mean, so a high above a limit reads beside a mean below it', () => {
    expect(cpuWords({ average: 71.6, high: 96.2, low: 55 })).toBe('72% avg · 55–96% low–high');
  });

  test('keeps memory in GiB beside its share of the total', () => {
    expect(memoryWords({ totalBytes: 64 * GIB, usedBytes: 38.3 * GIB })).toBe(
      '60% avg · 38.3 / 64.0 GiB',
    );
  });

  test('counts the Sessions with a stretch in the bucket holding the time, not every Session in the range', () => {
    const sessions = [row('a', T0, T0 + 30 * MINUTE), row('b', T0 + 10 * MINUTE, T0 + 20 * MINUTE)];
    expect(sessionsAt(sessions, T0 + 15 * MINUTE, { bucketMs: BUCKET })).toBe(2);
    expect(sessionsAt(sessions, T0 + 25 * MINUTE, { bucketMs: BUCKET })).toBe(1);
    expect(sessionsAt(sessions, T0 + 45 * MINUTE, { bucketMs: BUCKET })).toBe(0);
  });

  test('counts a single request and a stretch that ended earlier in the bucket, as the CPU beside it does', () => {
    const single = row('a', T0 + MINUTE, T0 + MINUTE);
    const earlier = row('b', T0 + BUCKET, T0 + BUCKET + 2 * MINUTE);
    expect(sessionsAt([single], T0 + MINUTE, { bucketMs: BUCKET })).toBe(1);
    expect(sessionsAt([single], T0 + 4 * MINUTE, { bucketMs: BUCKET })).toBe(1);
    expect(sessionsAt([earlier], T0 + BUCKET + 4 * MINUTE, { bucketMs: BUCKET })).toBe(1);
    expect(sessionsAt([single, earlier], T0 + 2 * BUCKET, { bucketMs: BUCKET })).toBe(0);
  });
});

describe('memory on the CPU scale', () => {
  test('is the share of the memory the System had, with its low and high', () => {
    expect(
      memoryPercentBuckets([
        {
          highBytes: 40 * GIB,
          lowBytes: 20 * GIB,
          t: T0,
          totalBytes: 64 * GIB,
          usedBytes: 32 * GIB,
        },
      ]),
    ).toEqual([{ average: 50, high: 62.5, low: 31.25, t: T0 }]);
  });
});

describe('the Harness lanes', () => {
  test('give each Harness its own lane, the known ones first, an unknown one in neutral gray, and the rolled-up rest last', () => {
    const lanes = harnessLanes([
      series(0, 'other', [0.2], '4 other processes'),
      series(3, 'opencode', [0.4]),
      series(2, 'codex', [1]),
      series(1, 'claude-code', [1.5]),
      series(4, 'claude-code', [0.5]),
    ]);
    expect(lanes.map(({ color, label, processes }) => [label, color, processes.length])).toEqual([
      ['Claude Code', 'var(--chart-1)', 2],
      ['Codex', 'var(--chart-2)', 1],
      ['opencode', 'var(--harness-other)', 1],
      ['4 other processes', 'var(--harness-other)', 1],
    ]);
  });

  test('sum overlapping processes of one Harness and say how many ran, skipping one with no reading', () => {
    const [lane] = harnessLanes([
      series(1, 'claude-code', [1.5, null]),
      series(2, 'claude-code', [0.75, 0.25]),
    ]);
    if (lane === undefined) {
      throw new Error('expected a lane');
    }
    expect(laneCores(lane, T0 + MINUTE, { bucketMs: BUCKET })).toEqual({ cores: 2.25, running: 2 });
    expect(laneCores(lane, T0 + BUCKET + MINUTE, { bucketMs: BUCKET })).toEqual({
      cores: 0.25,
      running: 1,
    });
    expect(laneCores(lane, T0 + 3 * BUCKET, { bucketMs: BUCKET })).toBeUndefined();
    const [measuredOnce] = harnessLanes([series(1, 'codex', [null])]);
    if (measuredOnce === undefined) {
      throw new Error('expected a lane');
    }
    // A process with a point but too few samples to measure is not absent.
    expect(laneCores(measuredOnce, T0 + MINUTE, { bucketMs: BUCKET })).toBeNull();
    expect(coresWords({ cores: 2.25, running: 2 })).toBe('2.3 cores · 2 processes');
    expect(coresWords({ cores: 1, running: 1 })).toBe('1.0 core');
  });
});
