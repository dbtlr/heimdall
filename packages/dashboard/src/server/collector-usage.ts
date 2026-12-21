import type { SQL } from 'bun';

import { longEdges } from '../lib/bucket-edges.ts';
import type { CollectorUsage, UsageBucket, UsageSample } from './collector-usage-types.ts';
import { isLongRange, RANGE_BUCKET_MS, RANGE_MS } from './fleet-overview-types.ts';
import type { Range } from './fleet-overview-types.ts';
import { findGaps } from './fleet-overview.ts';
import { readRollupBuckets } from './rollup-buckets.ts';
import type { RollupGrouping } from './rollup-buckets.ts';

// The Collector's own use in a bucket from its 5-minute rollups `v`: CPU and
// resident memory averaged over every sample, however the rollups divide them,
// so a busy rollup of few samples weighs no more than its samples, and the
// highest single sample. Every stored sample carries both readings (the
// columns are NOT NULL), so the samples are the right divisor.
const USAGE = `
  sum(v.samples)::int AS samples,
  (sum(v.collector_cpu_sum) / sum(v.samples))::float8 AS cpu_average,
  max(v.collector_cpu_max)::float8 AS cpu_high,
  (sum(v.collector_rss_sum) / sum(v.samples))::float8 AS rss_average,
  max(v.collector_rss_max)::float8 AS rss_high
`;

type UsageRow = {
  bucket: Date;
  cpu_average: number;
  cpu_high: number;
  rss_average: number;
  rss_high: number;
  samples: number;
};

// System `name`'s Collector use up to `to` in the buckets `grouping` lays,
// only those the Hub holds rollups for. Read-only.
export const readUsageBuckets = async (
  sql: SQL,
  input: RollupGrouping & { name: string; to: number },
): Promise<UsageBucket[]> =>
  (await readRollupBuckets<UsageRow>(sql, USAGE, input)).map((row) => ({
    cpuAverage: row.cpu_average,
    cpuHigh: row.cpu_high,
    rssAverage: row.rss_average,
    rssHigh: row.rss_high,
    samples: row.samples,
    t: row.bucket.getTime(),
  }));

// The Collector's newest raw sample on System `name`, or undefined once none
// is kept.
export const readLatestUsage = async (sql: SQL, name: string): Promise<UsageSample | undefined> => {
  const [row]: { cpu: number; rss: number; t: Date }[] = await sql`
    SELECT t, collector_cpu_percent AS cpu, collector_rss_bytes::float8 AS rss
    FROM vitals_samples WHERE system = ${name}
    ORDER BY t DESC LIMIT 1
  `;
  return row === undefined
    ? undefined
    : { cpuPercent: row.cpu, rssBytes: row.rss, t: row.t.getTime() };
};

// Whether the Hub keeps any rollup of System `name`, whose samples it may
// already have pruned.
const readEverSampled = async (sql: SQL, name: string): Promise<boolean> => {
  const [row]: { sampled: boolean }[] = await sql`
    SELECT EXISTS (SELECT 1 FROM vitals_rollups WHERE system = ${name}) AS sampled
  `;
  return row?.sampled === true;
};

// The logical cores System `name` last reported.
export const readCores = async (sql: SQL, name: string): Promise<number | undefined> => {
  const [row]: { cpu_cores: number | null }[] = await sql`
    SELECT cpu_cores FROM systems WHERE name = ${name}
  `;
  return row?.cpu_cores ?? undefined;
};

// The Collector of System `name` over the `range` that ends at `now`, in the
// System page's buckets: 5 minutes up to 7 d, and over 30 d and 1 y 3 hours of
// the local clock or local days in `timeZone`, the viewer's. Read inside a
// snapshot, as the Collectors page reads it with the Collectors.
export const readCollectorUsageSnapshot = async (
  sql: SQL,
  {
    name,
    now,
    range,
    timeZone = 'UTC',
  }: { name: string; now: number; range: Range; timeZone?: string | undefined },
): Promise<CollectorUsage> => {
  const from = now - RANGE_MS[range];
  const edges = isLongRange(range) ? longEdges(range, from, now, timeZone).buckets : undefined;
  const bucketMs = RANGE_BUCKET_MS[range];
  const [buckets, latest, cpuCores] = await Promise.all([
    readUsageBuckets(sql, {
      ...(edges === undefined ? { from, widthMs: bucketMs } : { edges }),
      name,
      to: now,
    }),
    readLatestUsage(sql, name),
    readCores(sql, name),
  ]);
  const sampled = buckets.length > 0 || latest !== undefined || (await readEverSampled(sql, name));
  return {
    bucketMs,
    buckets,
    cpuCores,
    edges,
    from,
    gaps: findGaps(
      buckets.map(({ t }) => t),
      { edges, from, now },
    ),
    latest,
    name,
    range,
    sampled,
    to: now,
  };
};
