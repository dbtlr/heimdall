import { z } from 'zod';

// How long the Hub keeps raw Vitals and the rollups made from them, as Hub settings
// (docs/reference/configuration.md#retention-windows).

export const RETENTION_FIELDS = ['rawVitalsDays', 'rollupDays'] as const;
export type RetentionField = (typeof RETENTION_FIELDS)[number];
export type RetentionWindows = Record<RetentionField, number>;

// What applies where nothing is stored.
export const BUILTIN_RETENTION: RetentionWindows = { rawVitalsDays: 14, rollupDays: 365 };

// Rollups are never kept for less time than raw Vitals: the shortest they can be kept
// is the longest that raw Vitals can. It is also as far back as a job's overdue grace
// looks (awake-time.ts in the Hub).
export const RETENTION_RANGES: Record<RetentionField, { max: number; min: number }> = {
  rawVitalsDays: { max: 90, min: 2 },
  rollupDays: { max: 3650, min: 90 },
};

// The windows the running Hub records that it uses.
export const RetentionInUseSchema = z.object({
  rawVitalsDays: z.number(),
  rollupDays: z.number(),
});

// `[retention]` in one part of a configuration document. Whether a length is in
// range is the Hub's rule, as for a limit.
export const RetentionDocumentSchema = z.strictObject({
  rawVitalsDays: z.number().optional(),
  rollupDays: z.number().optional(),
});

const DAY_MINUTES = 24 * 60;

// The fewest days of raw Vitals that let the Hub judge a Condition over `minutes`:
// a day more than the window, for the reading before it that bounds its first
// interval.
export const leastRawDays = (minutes: number): number => Math.ceil(minutes / DAY_MINUTES + 1);
