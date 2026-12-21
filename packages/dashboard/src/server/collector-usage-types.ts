import type { Gap, Range } from './fleet-overview-types.ts';

// What the Collectors page and the `collector_usage` MCP tool read of a
// Collector's own process: its CPU, in percent of all the System's cores, as
// the Collector measures it, and its resident memory, never the whole
// System's Vitals. Times are epoch milliseconds.

// One bucket of the Collector's use from the 5-minute rollups in it: the
// average over every sample there, however the rollups divide them, and the
// highest single sample.
export type UsageBucket = {
  t: number;
  samples: number;
  cpuAverage: number;
  cpuHigh: number;
  rssAverage: number;
  rssHigh: number;
};

// The Collector's newest raw sample, which the Hub keeps 14 days.
export type UsageSample = { t: number; cpuPercent: number; rssBytes: number };

export type CollectorUsage = {
  name: string;
  range: Range;
  // The window, which ends at the read's clock.
  from: number;
  to: number;
  // The usual bucket width: 5 minutes up to 7 d, then 3 hours and a day.
  bucketMs: number;
  // Over 30 d and 1 y the buckets run between these edges in the viewer's
  // zone (see LongEdges); undefined up to 7 d.
  edges: number[] | undefined;
  // The System's logical cores as its Collector last reported them.
  cpuCores: number | undefined;
  // Only the buckets the Hub holds rollups for, earliest first.
  buckets: UsageBucket[];
  // The runs of buckets with no rollup, as the System page finds them.
  gaps: Gap[];
  latest: UsageSample | undefined;
  // Whether the Hub keeps any sample or rollup of the System at all, so a
  // range with none tells "No accepted samples yet" from a quiet range.
  sampled: boolean;
};
