import { z } from 'zod';

import { ChangeRecordSchema } from './operator.ts';
import { SYSTEM_NAME } from './report.ts';

// The purge of an unpaired System over the operator API
// (docs/reference/http.md#system-purge-endpoints).

// What one purge can delete, each on its own: what the System's Reports left, or its
// transcripts with every Session fact derived from them.
export const PURGE_SCOPES = ['monitoring', 'transcripts'] as const;
export const PurgeScopeSchema = z.enum(PURGE_SCOPES);
export type PurgeScope = z.infer<typeof PurgeScopeSchema>;

const SystemNameSchema = z
  .string()
  .regex(SYSTEM_NAME)
  .describe('The unpaired System, by its exact name.');

// What starting one takes. `review` is that of the preview the caller goes by.
export const PurgeSystemInputSchema = z.strictObject({
  review: z.string().max(100).optional(),
  scope: z
    .array(PurgeScopeSchema)
    .min(1)
    .refine((scope) => new Set(scope).size === scope.length, { message: 'Name each part once.' })
    .describe(
      'What goes: monitoring, for all its monitoring history and settings of its own, or transcripts, with the Sessions derived from them. Transcripts stay unless named.',
    ),
  system: SystemNameSchema,
});
export type PurgeSystemInput = z.infer<typeof PurgeSystemInputSchema>;

// The input of the MCP tool, which never asks without a review.
export const PurgeSystemToolInputSchema = PurgeSystemInputSchema.extend({
  review: z
    .string()
    .max(100)
    .describe('review of the preview_system_purge answer this request goes by, unchanged.'),
});

// The answer that a purge started, whose record says `unknown` until it ends. A null
// `change` had nothing to delete.
export const SystemPurgeStartedSchema = z.object({ change: ChangeRecordSchema.nullable() });
export type SystemPurgeStarted = z.infer<typeof SystemPurgeStartedSchema>;

export const SystemPurgePreviewQuerySchema = z.strictObject({ system: SystemNameSchema });

const COUNT = z.int().nonnegative();
const ActorSchema = ChangeRecordSchema.shape.actor;

const IssuedSchema = z.object({ at: z.iso.datetime(), by: ActorSchema });

// Why the Hub would refuse a purge now.
export const PurgeRefusalSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('paired') }),
  z.object({
    // Null for a code that left no record of who issued it.
    issued: IssuedSchema.nullable(),
    kind: z.literal('code_waiting'),
    pairingCodeId: z.string(),
  }),
  z.object({
    kind: z.literal('purge_running'),
    startedAt: z.iso.datetime(),
    system: z.string(),
  }),
]);
export type PurgeRefusal = z.infer<typeof PurgeRefusalSchema>;

// A Hub setting that the System has for itself, which goes with its lock.
const OwnSettingSchema = z.object({
  area: z.string(),
  field: z.string(),
  manager: z.string().nullable(),
  value: z.unknown(),
});

// What each part of a System's history holds, exact at `at`. A part that holds
// nothing is null.
export const SystemPurgePreviewSchema = z.object({
  at: z.iso.datetime(),
  monitoring: z
    .object({
      conditions: COUNT,
      // The times of its oldest and newest Vitals, or null without any.
      from: z.iso.datetime().nullable(),
      harnessProcesses: COUNT,
      jobRuns: COUNT,
      rawVitals: z.object({ processReadings: COUNT, samples: COUNT }),
      records: COUNT,
      rollups: z.object({ disk: COUNT, processes: COUNT, vitals: COUNT }),
      serviceStops: COUNT,
      settings: z.array(OwnSettingSchema),
      to: z.iso.datetime().nullable(),
    })
    .nullable(),
  refusal: PurgeRefusalSchema.nullable(),
  review: z.string(),
  system: z.string(),
  transcripts: z
    .object({
      // As the Hub stores them, compressed.
      bytes: COUNT,
      costUsd: z.number().nonnegative(),
      files: COUNT,
      sessions: COUNT,
      unpricedRequests: COUNT,
    })
    .nullable(),
});
export type SystemPurgePreview = z.infer<typeof SystemPurgePreviewSchema>;
