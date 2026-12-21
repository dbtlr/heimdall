// What the Collector process section of the Collectors page draws, as plain
// values: the track frame on the System page's shared axis, each lane's
// average and highest-sample lines with breaks where the Hub holds no
// rollup, and the scales.

import type { CollectorUsage, UsageBucket, UsageSample } from '../server/collector-usage-types.ts';
import type { CollectorRow } from '../server/collectors-types.ts';
import { isLongRange } from '../server/fleet-overview-types.ts';
import type { Range } from '../server/fleet-overview-types.ts';
import { axisBreaks } from './axis-breaks.ts';
import type { AxisBreak } from './axis-breaks.ts';
import { axisTicks } from './axis.ts';
import type { Tick } from './axis.ts';
import { spanHolding } from './bucket-edges.ts';
import { niceDomain } from './chart-scale.ts';
import type { Domain } from './chart-scale.ts';
import { bucketSpans } from './detail.ts';
import { isAsleep } from './fleet.ts';
import type { Window } from './time.ts';

const MIB = 1024 ** 2;

// A bucket's width as the System page's long-range notes name it.
export const usageBucketWords = (range: Range): string => {
  if (!isLongRange(range)) {
    return '5 min';
  }
  return range === '30d' ? '3 h' : '1 d';
};

// The track frame of a Collector's use: its window, the breaks where the Hub
// has no rollup, where only the quiet time after a paired, sleeping System
// last reported is sleep, and the ticks of its range in the viewer's zone.
export const usageTrack = (
  usage: CollectorUsage,
  row: Pick<CollectorRow, 'lastSeenAt' | 'pairedAt' | 'sleeps'>,
  timeZone: string | undefined,
): { breaks: AxisBreak[]; ticks: Tick[]; timeZone: string | undefined; window: Window } => {
  const window = { from: usage.from, to: usage.to };
  return {
    breaks: axisBreaks(usage.gaps, {
      asleepSince:
        row.pairedAt !== undefined && isAsleep(row, usage.to) ? row.lastSeenAt : undefined,
      window,
    }),
    ticks: timeZone === undefined ? [] : axisTicks(usage.range, window, timeZone),
    timeZone,
    window,
  };
};

// One point of a lane: a bucket's average and highest sample, null where the
// Hub holds no rollup, so both lines break there.
export type UsagePoint = { average: number | null; high: number | null; t: number };

// A lane's points over `window`, one per bucket at its middle, the bucket's
// figures picked by `pick`. A bucket with no neighbor on either side spans
// its bucket instead, since a lone point draws no line.
export const usageRows = (
  buckets: readonly UsageBucket[],
  pick: (bucket: UsageBucket) => [number, number],
  {
    bucketMs,
    edges,
    window,
  }: { bucketMs: number; edges: readonly number[] | undefined; window: Window },
): UsagePoint[] => {
  const byStart = new Map(buckets.map((bucket) => [bucket.t, bucket]));
  const spans = bucketSpans(window, bucketMs, edges).map(({ middle, start }) => ({
    bucket: byStart.get(start),
    middle,
    start,
  }));
  const endOf = (start: number) =>
    (edges === undefined ? undefined : spanHolding(edges, start)?.end) ?? start + bucketMs;
  return spans.flatMap(({ bucket, middle, start }, index): UsagePoint[] => {
    if (bucket === undefined) {
      return [{ average: null, high: null, t: middle }];
    }
    const [average, high] = pick(bucket);
    const lone = spans[index - 1]?.bucket === undefined && spans[index + 1]?.bucket === undefined;
    return lone
      ? [
          { average, high, t: Math.max(window.from, start) },
          { average, high, t: Math.min(window.to, endOf(start)) },
        ]
      : [{ average, high, t: middle }];
  });
};

// A scale from 0 to `high`, at least `least`, widened by `step` so its top
// and middle are round.
const scaleTo = (high: number, least: number, steps: readonly [number, number][]): Domain => {
  const top = Math.max(least, high);
  const step = steps.find(([upTo]) => top <= upTo)?.[1] ?? steps.at(-1)?.[1] ?? 1;
  return niceDomain([0, top], step);
};

// The CPU scale in percent of all cores: to the highest sample shown or the
// latest, at least 1%.
export const cpuDomain = (
  buckets: readonly UsageBucket[],
  latest: UsageSample | undefined,
): Domain =>
  scaleTo(Math.max(...buckets.map((bucket) => bucket.cpuHigh), latest?.cpuPercent ?? 0), 1, [
    [2, 0.5],
    [10, 1],
    [50, 5],
    [Number.POSITIVE_INFINITY, 25],
  ]);

// The resident memory scale in MiB: to the highest sample shown or the
// latest, at least 1 MiB.
export const rssDomain = (
  buckets: readonly UsageBucket[],
  latest: UsageSample | undefined,
): Domain =>
  scaleTo(Math.max(...buckets.map((bucket) => bucket.rssHigh), latest?.rssBytes ?? 0) / MIB, 1, [
    [20, 5],
    [200, 20],
    [1000, 100],
    [Number.POSITIVE_INFINITY, 500],
  ]);

// A scale figure, the top one with its unit.
export const scaleLabel =
  (top: number, unit: string) =>
  (value: number): string => {
    if (value === 0) {
      return '0';
    }
    const figure = String(Number(value.toFixed(1)));
    return value === top ? `${figure}${unit}` : figure;
  };

// The latest sample's CPU: a tenth of a percent below 10%, whole above.
export const latestCpuText = (percent: number): string =>
  `${percent < 10 ? String(Number(percent.toFixed(1))) : String(Math.round(percent))}%`;
