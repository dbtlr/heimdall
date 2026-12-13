import { z } from 'zod';

// The answers of the dashboard's statistics API (ADR-0026): aggregates of the
// Hub's scale history only, so each object is strict and a field that could
// carry a System or Session identifier fails to parse.

const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const LEVEL = z.enum(['alert', 'warning', 'clear', 'unknown', 'unevaluated']);

// One `scale_daily` row as the Hub stored it.
export const StatisticReadingSchema = z.strictObject({
  alertLimit: z.number().nullable(),
  changedFrom: LEVEL.exclude(['unevaluated']).nullable(),
  day: DAY,
  level: LEVEL,
  levelObservedAt: z.string().nullable(),
  levelSince: z.string().nullable(),
  observedAt: z.string(),
  quality: z.enum(['complete', 'lower_bound', 'unknown', 'inapplicable']),
  statistic: z.string(),
  unit: z.enum(['ms', 'requests', 'sessions', 'passes', 'ranges']).nullable(),
  value: z.number().nullable(),
  warningLimit: z.number().nullable(),
});

// One statistic and its newest reading, null when the Hub holds none.
const LatestStatisticSchema = z.strictObject({
  latest: StatisticReadingSchema.nullable(),
  statistic: z.string(),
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
  finishedAt: z.string(),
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
