// What the System page's charts read at one pinned time: the bucket of each
// series that holds it, worded for the line beside each chart, and the
// Harness processes gathered into one lane per Harness. The readings come from
// the history the page already loaded, so a drag or a key press reads them
// without asking the Hub.

import type { CpuBucket } from '../server/fleet-overview-types.ts';
import type { MemoryBucket, ProcessSeries, SessionRow } from '../server/system-detail-types.ts';
import { spanHolding } from './bucket-edges.ts';
import { formatGiB } from './detail.ts';
import { chartHarnesses, harnessColor, harnessName } from './lane.ts';

// How the page's buckets are laid: `bucketMs` wide from the epoch, or over a
// long range between consecutive `edges`.
export type Buckets = { bucketMs: number; edges?: readonly number[] | undefined };

// The span of the bucket that holds `at`, or undefined outside a long range's
// edges.
const holdingSpan = (
  at: number,
  { bucketMs, edges }: Buckets,
): { end: number; start: number } | undefined => {
  if (edges !== undefined) {
    return spanHolding(edges, at);
  }
  const start = Math.floor(at / bucketMs) * bucketMs;
  return { end: start + bucketMs, start };
};

// The bucket that holds `at`, or undefined where the Hub has none.
export const holdingBucket = <B extends { t: number }>(
  buckets: readonly B[],
  at: number,
  layout: Buckets,
): B | undefined => {
  const start = holdingSpan(at, layout)?.start;
  return start === undefined ? undefined : buckets.find((bucket) => bucket.t === start);
};

const percent = (value: number) => `${String(Math.round(value))}%`;

// "72% avg · 55–96% low–high": the mean the line draws and the band around it,
// so a peak above a limit reads beside a mean below it.
export const cpuWords = ({ average, high, low }: Omit<CpuBucket, 't'>): string =>
  `${percent(average)} avg · ${String(Math.round(low))}–${percent(high)} low–high`;

// "60% avg · 38.3 / 64.0 GiB": the share the overlay draws, and the GiB behind it.
export const memoryWords = ({
  totalBytes,
  usedBytes,
}: {
  totalBytes: number;
  usedBytes: number;
}): string =>
  `${totalBytes > 0 ? `${percent((usedBytes / totalBytes) * 100)} avg · ` : ''}${formatGiB(usedBytes)} / ${formatGiB(totalBytes)} GiB`;

// Memory per bucket as a share of the memory the System had then, in the
// shape the CPU plot draws: the mean as the line, the low to high as the band.
export const memoryPercentBuckets = (memory: readonly MemoryBucket[]): CpuBucket[] =>
  memory.flatMap((bucket) =>
    bucket.totalBytes > 0
      ? [
          {
            average: (bucket.usedBytes / bucket.totalBytes) * 100,
            high: (bucket.highBytes / bucket.totalBytes) * 100,
            low: (bucket.lowBytes / bucket.totalBytes) * 100,
            t: bucket.t,
          },
        ]
      : [],
  );

// How many Sessions had a stretch in the bucket holding `at`, as the CPU
// beside it reads that bucket. A single request's stretch starts and ends at
// once, so an end at the bucket's start still counts.
export const sessionsAt = (
  sessions: readonly SessionRow[],
  at: number,
  layout: Buckets,
): number => {
  const span = holdingSpan(at, layout);
  return span === undefined
    ? 0
    : sessions.filter((session) =>
        session.stretches.some(
          ({ endedAt, startedAt }) => startedAt < span.end && endedAt >= span.start,
        ),
      ).length;
};

// One Harness's lane: its name, its color, and its process trees.
export type HarnessLane = {
  color: string;
  harness: string;
  label: string;
  processes: ProcessSeries[];
};

// The rolled-up rest of a long range's processes (see ProcessSeries).
const ROLLED_UP = 'other';

const laneRank = (harness: string): number => {
  const known = chartHarnesses.indexOf(harness);
  if (known !== -1) {
    return known;
  }
  return harness === ROLLED_UP ? chartHarnesses.length + 1 : chartHarnesses.length;
};

// A lane per Harness, in the order of the Harness colors, then any other
// Harness by name in neutral gray, then the rolled-up rest, which its
// project names ("4 other processes").
export const harnessLanes = (processes: readonly ProcessSeries[]): HarnessLane[] => {
  const byHarness = Map.groupBy(processes, (process) => process.harness);
  return [...byHarness.keys()]
    .toSorted((a, b) => laneRank(a) - laneRank(b) || a.localeCompare(b))
    .map((harness) => {
      const lane = byHarness.get(harness) ?? [];
      return {
        color: harnessColor(harness),
        harness,
        label:
          harness === ROLLED_UP ? (lane[0]?.project ?? 'Other processes') : harnessName(harness),
        processes: lane,
      };
    });
};

// A lane's cores at `at`: the sum over its processes with a reading in the
// bucket holding it, and how many those are; null when its processes have a
// point there but none was sampled often enough to measure, and undefined
// when none has a point.
export const laneCores = (
  lane: HarnessLane,
  at: number,
  buckets: Buckets,
): { cores: number; running: number } | null | undefined => {
  const points = lane.processes.flatMap((process) => {
    const point = holdingBucket(process.points, at, buckets);
    return point === undefined ? [] : [point.cores];
  });
  const readings = points.filter((cores) => cores !== null);
  if (readings.length === 0) {
    return points.length === 0 ? undefined : null;
  }
  return { cores: readings.reduce((sum, cores) => sum + cores, 0), running: readings.length };
};

// "2.3 cores · 2 processes", or "1.0 core" for one.
export const coresWords = ({ cores, running }: { cores: number; running: number }): string => {
  const figure = cores.toFixed(1);
  const unit = figure === '1.0' ? 'core' : 'cores';
  return running > 1 ? `${figure} ${unit} · ${String(running)} processes` : `${figure} ${unit}`;
};
