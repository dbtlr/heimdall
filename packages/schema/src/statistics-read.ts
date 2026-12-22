import { z } from 'zod';

import { FleetHealthReadSchema } from './fleet-health-read.ts';

// The answers of the dashboard's statistics API: aggregates of the
// Hub's scale history only, so each object is strict and a field that could
// carry a System or Session identifier fails to parse.

export const SCALE_GROUPS = [
  { items: ['sessions', 'requests'], name: 'Archive' },
  { items: ['eligible', 'pending_ranges', 'set_aside', 'oldest_wait_ms'], name: 'Refresh queue' },
  {
    items: [
      'longest_pressure_run',
      'peak_ms',
      'peak_eligible',
      'success',
      'session_failure',
      'abort',
    ],
    name: 'Refresh passes',
  },
] as const;

export const STATISTICS = [
  'max_requests',
  ...SCALE_GROUPS.flatMap((group) => group.items),
] as const;

const TIME = FleetHealthReadSchema.shape.now;
// An applied window bound: a TIME, or one with six fractional digits.
const BOUND = z
  .string()
  .regex(/^(?:[+-]\d{6}|\d{4})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.(?:\d{3}){1,2}Z$/);
const COUNT = z.int().nonnegative();
const StatisticSchema = z.enum(STATISTICS);
const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const LEVEL = z.enum(['alert', 'warning', 'clear', 'unknown', 'unevaluated']);

// One `scale_daily` row as the Hub stored it.
export const StatisticReadingSchema = z.strictObject({
  alertLimit: z.number().nullable(),
  changedFrom: LEVEL.exclude(['unevaluated']).nullable(),
  day: DAY,
  level: LEVEL,
  levelObservedAt: TIME.nullable(),
  levelSince: TIME.nullable(),
  observedAt: TIME,
  quality: z.enum(['complete', 'lower_bound', 'unknown', 'inapplicable']),
  statistic: StatisticSchema,
  unit: z.enum(['ms', 'requests', 'sessions', 'passes', 'ranges']).nullable(),
  value: z.number().nullable(),
  warningLimit: z.number().nullable(),
});

// One statistic and its newest reading, null when the Hub holds none.
const LatestStatisticSchema = z.strictObject({
  latest: StatisticReadingSchema.nullable(),
  statistic: StatisticSchema,
});

// The answer of `GET /api/v1/statistics`.
export const StatisticsReadSchema = z.strictObject({
  expectedThrough: DAY,
  pending: z.boolean(),
  statistics: z.array(LatestStatisticSchema),
  summarizedThrough: DAY.nullable(),
});

// The answer of `GET /api/v1/statistics/daily`.
export const StatisticsDailyReadSchema = z.strictObject({
  next: z.string().nullable(),
  readings: z.array(StatisticReadingSchema),
});

// One refresh pass from `scale_passes`.
export const StatisticPassSchema = z.strictObject({
  budgetMs: z.number().int(),
  elapsedMs: z.number(),
  eligible: z.number().int(),
  finishedAt: TIME,
  hubRun: z.string(),
  ordinal: z.number().int(),
  outcome: z.enum(['success', 'session_failure', 'abort']),
  pendingRanges: z.number().int(),
  setAside: z.number().int(),
});

// The answer of `GET /api/v1/statistics/passes`.
export const StatisticsPassesReadSchema = z.strictObject({
  next: z.string().nullable(),
  passes: z.array(StatisticPassSchema),
});

export type StatisticReading = z.infer<typeof StatisticReadingSchema>;
export type StatisticsRead = z.infer<typeof StatisticsReadSchema>;
export type StatisticsDailyRead = z.infer<typeof StatisticsDailyReadSchema>;
export type StatisticPass = z.infer<typeof StatisticPassSchema>;
export type StatisticsPassesRead = z.infer<typeof StatisticsPassesReadSchema>;

// MCP limits are smaller than the HTTP API's. A cursor still names the same row.
export const HUB_STATISTICS_MAX_READINGS = 100;
export const HUB_STATISTICS_MAX_GAPS = 100;
export const HUB_REFRESH_MAX_PASSES = 200;

export const HubStatisticsQuerySchema = z.strictObject({});
export const HubStatisticsReadSchema = StatisticsReadSchema.extend({
  now: TIME,
  statistics: z.array(LatestStatisticSchema).length(STATISTICS.length),
});

export type HubStatisticsQuery = z.infer<typeof HubStatisticsQuerySchema>;
export type HubStatisticsRead = z.infer<typeof HubStatisticsReadSchema>;

export const HubStatisticsDailyQuerySchema = z.strictObject({
  after: z.string().optional(),
  from: DAY.optional(),
  statistic: StatisticSchema.optional(),
  to: DAY.optional(),
});

const GapSchema = z.strictObject({ from: DAY, statistic: StatisticSchema, to: DAY });
export const HubStatisticsDailyReadSchema = HubStatisticsReadSchema.omit({
  statistics: true,
}).extend({
  gaps: z.array(GapSchema).max(HUB_STATISTICS_MAX_GAPS),
  next: z.string().nullable(),
  omitted: z.strictObject({ gaps: COUNT, readings: COUNT }),
  readings: z.array(StatisticReadingSchema).max(HUB_STATISTICS_MAX_READINGS),
});
export type HubStatisticsDailyQuery = z.infer<typeof HubStatisticsDailyQuerySchema>;
export type HubStatisticsDailyRead = z.infer<typeof HubStatisticsDailyReadSchema>;

export const HubRefreshPassesQuerySchema = z.strictObject({
  after: z.string().optional(),
  from: z.string().describe('Inclusive ISO 8601 instant with Z or an offset.'),
  to: z.string().describe('Exclusive ISO 8601 instant, at most 14 days after from.'),
});

export const HubRefreshPassesReadSchema = StatisticsPassesReadSchema.extend({
  from: BOUND,
  now: TIME,
  omitted: z.strictObject({ passes: COUNT }),
  passes: z.array(StatisticPassSchema).max(HUB_REFRESH_MAX_PASSES),
  summary: z.strictObject({
    hubRuns: COUNT,
    outcomes: z.strictObject({ abort: COUNT, session_failure: COUNT, success: COUNT }),
    passes: COUNT,
    skippedOrdinals: COUNT,
  }),
  to: BOUND,
});
export type HubRefreshPassesQuery = z.infer<typeof HubRefreshPassesQuerySchema>;
export type HubRefreshPassesRead = z.infer<typeof HubRefreshPassesReadSchema>;
