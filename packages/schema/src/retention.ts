import { z } from 'zod';

import { ChangeRecordSchema, AreaStateSchema, LimitProblemSchema } from './operator.ts';
import type { LimitProblem } from './operator.ts';
import { RETENTION_FIELDS, RETENTION_RANGES } from './retention-windows.ts';
import type { RetentionField } from './retention-windows.ts';

// Retention windows over the operator API and MCP
// (docs/reference/http.md#retention-endpoints).

const windowEdit = <T extends z.ZodType>(value: T) =>
  z.strictObject({
    field: z
      .enum(RETENTION_FIELDS)
      .describe('rawVitalsDays, for raw Vitals, or rollupDays, for their five-minute rollups.'),
    value,
  });
const DaysSchema = z
  .number()
  .nullable()
  .describe(
    `Whole days: ${RETENTION_FIELDS.map((field) => `${field} ${String(RETENTION_RANGES[field].min)} to ${String(RETENTION_RANGES[field].max)}`).join(', ')}. Null clears it, so the built-in default applies again.`,
  );

// What changing them takes: every edit or none, against the version they were read
// at. An approved device that shortens one says when its preview was worked out.
export const ChangeRetentionInputSchema = z.strictObject({
  edits: z
    .array(windowEdit(DaysSchema))
    .min(1)
    .refine((edits) => new Set(edits.map(({ field }) => field)).size === edits.length, {
      message: 'Give each window once.',
    }),
  reviewedAt: z.iso.datetime({ offset: true }).optional(),
  version: z
    .int()
    .nonnegative()
    .describe(
      'retention.version.storedVersion of the hub_settings read, or version of the preview, these edits follow.',
    ),
});
export type ChangeRetentionInput = z.infer<typeof ChangeRetentionInputSchema>;

// The answer to a change, and to releasing a window's lock.
export const RetentionChangedSchema = z.object({
  change: ChangeRecordSchema.nullable(),
  retention: AreaStateSchema,
});
export type RetentionChanged = z.infer<typeof RetentionChangedSchema>;

// The longest window a preview works out. Past the range a window can have, it says
// so in `problems`; past this, it is no request.
const MAX_PREVIEW_DAYS = 36_500;
const PreviewDaysSchema = z.int().min(1).max(MAX_PREVIEW_DAYS).optional();

// The windows to preview. One that is left out keeps its stored value.
export const RetentionPreviewQuerySchema = z.strictObject({
  rawVitalsDays: PreviewDaysSchema.describe('How many days to keep raw Vitals.'),
  rollupDays: PreviewDaysSchema.describe('How many days to keep five-minute rollups.'),
});
export type RetentionPreviewQuery = z.infer<typeof RetentionPreviewQuerySchema>;

const COUNT = z.int().nonnegative();
const windowPreview = <T extends z.ZodRawShape>(rows: T) =>
  z.object({ cutoff: z.iso.datetime(), days: z.number(), systems: COUNT, ...rows });

// What two windows would delete at the next prune, exact at `reviewedAt`.
export const RetentionPreviewSchema = z.object({
  nextPruneBy: z.iso.datetime().nullable(),
  problems: z.array(LimitProblemSchema),
  rawVitals: windowPreview({ processReadings: COUNT, samples: COUNT }),
  reviewedAt: z.iso.datetime(),
  rollups: windowPreview({ disk: COUNT, processes: COUNT, vitals: COUNT }),
  sessions: COUNT,
  shortens: z.boolean(),
  version: z.int(),
});
export type RetentionPreview = z.infer<typeof RetentionPreviewSchema>;

// Why `value` is no length for one window, or nothing.
export const retentionValueProblem = (
  field: RetentionField,
  value: unknown,
): LimitProblem | undefined => {
  const { max, min } = RETENTION_RANGES[field];
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? undefined
    : {
        field,
        kind: 'value',
        message: `Use a whole number of days from ${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')}.`,
        system: null,
      };
};
