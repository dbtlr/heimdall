import { expect, test } from 'bun:test';

import type { CollectorUsage, UsageBucket } from '../server/collector-usage-types.ts';
import {
  cpuDomain,
  latestCpuText,
  rssDomain,
  usageBucketWords,
  usageRows,
  usageTrack,
} from './collector-usage.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MIB = 1024 ** 2;
const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);

const bucket = (t: number, cpu: [number, number], rss: [number, number]): UsageBucket => ({
  cpuAverage: cpu[0],
  cpuHigh: cpu[1],
  rssAverage: rss[0] * MIB,
  rssHigh: rss[1] * MIB,
  samples: 20,
  t,
});

const usage = (over: Partial<CollectorUsage> = {}): CollectorUsage => ({
  bucketMs: 5 * MINUTE,
  buckets: [],
  cpuCores: 4,
  edges: undefined,
  from: NOW - 12 * HOUR,
  gaps: [],
  latest: undefined,
  name: 'laptop-1',
  range: '12h',
  sampled: true,
  to: NOW,
  ...over,
});

test('the bucket width is named as the System page names it', () => {
  expect(usageBucketWords('6h')).toBe('5 min');
  expect(usageBucketWords('7d')).toBe('5 min');
  expect(usageBucketWords('30d')).toBe('3 h');
  expect(usageBucketWords('1y')).toBe('1 d');
});

test('a missing bucket is null in both lines, never zero, and a lone bucket spans its width', () => {
  const window = { from: NOW - 30 * MINUTE, to: NOW };
  const rows = usageRows(
    [
      bucket(NOW - 30 * MINUTE, [0.5, 0.6], [50, 51]),
      bucket(NOW - 25 * MINUTE, [2, 40], [52, 80]),
      bucket(NOW - 10 * MINUTE, [0.4, 0.4], [50, 50]),
    ],
    (b) => [b.cpuAverage, b.cpuHigh],
    { bucketMs: 5 * MINUTE, edges: undefined, window },
  );
  expect(rows).toEqual([
    { average: 0.5, high: 0.6, t: NOW - 27.5 * MINUTE },
    { average: 2, high: 40, t: NOW - 22.5 * MINUTE },
    { average: null, high: null, t: NOW - 17.5 * MINUTE },
    { average: null, high: null, t: NOW - 12.5 * MINUTE },
    { average: 0.4, high: 0.4, t: NOW - 10 * MINUTE },
    { average: 0.4, high: 0.4, t: NOW - 5 * MINUTE },
    { average: null, high: null, t: NOW - 2.5 * MINUTE },
  ]);
});

test('a sleeping System keeps its trace to sleep and marks only the quiet time since as asleep', () => {
  const lastSeenAt = NOW - 2 * HOUR;
  const frame = usageTrack(
    usage({
      gaps: [
        { from: NOW - 6 * HOUR, to: NOW - 5 * HOUR },
        { from: lastSeenAt, to: NOW },
      ],
    }),
    { lastSeenAt, pairedAt: NOW - 30 * HOUR, sleeps: true },
    'UTC',
  );
  expect(frame.breaks).toEqual([
    { from: NOW - 6 * HOUR, kind: 'missing', to: NOW - 5 * HOUR },
    { from: lastSeenAt, kind: 'asleep', since: lastSeenAt, to: NOW },
  ]);
  expect(frame.ticks.length).toBeGreaterThan(0);

  // A System that does not sleep, or is no longer paired, is only missing Reports.
  for (const row of [
    { lastSeenAt, pairedAt: NOW - 30 * HOUR, sleeps: false },
    { lastSeenAt, pairedAt: undefined, sleeps: true },
  ]) {
    expect(usageTrack(usage({ gaps: [{ from: lastSeenAt, to: NOW }] }), row, 'UTC').breaks).toEqual(
      [{ from: lastSeenAt, kind: 'missing', to: NOW }],
    );
  }
});

test('each scale reaches the highest sample or the latest one and names its unit at the top', () => {
  const buckets = [bucket(NOW - HOUR, [0.5, 3.4], [50, 64])];
  expect(cpuDomain(buckets, undefined)).toEqual([0, 4]);
  expect(cpuDomain([bucket(NOW - HOUR, [2, 40], [50, 64])], undefined)).toEqual([0, 40]);
  expect(cpuDomain([], { cpuPercent: 0.2, rssBytes: MIB, t: NOW })).toEqual([0, 1]);
  expect(rssDomain(buckets, undefined)).toEqual([0, 80]);
  expect(rssDomain([], { cpuPercent: 0.2, rssBytes: 300 * MIB, t: NOW })).toEqual([0, 400]);
});

test('the latest sample keeps a tenth of a percent below 10%', () => {
  expect(latestCpuText(0.42)).toBe('0.4%');
  expect(latestCpuText(0)).toBe('0%');
  expect(latestCpuText(12.6)).toBe('13%');
});
