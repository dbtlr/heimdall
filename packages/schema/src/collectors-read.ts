import { z } from 'zod';

import { ConditionLevelSchema } from './conditions.ts';
import { ChangeRecordSchema } from './operator.ts';

// The input and answer of the dashboard's `collectors` MCP tool: each
// System's pairing and Collector, the Pairing codes waiting, and what purges left. A code is
// named by its System, expiry and id only; no read ever holds its value.
// Strict objects reject undeclared input keys and catch unexpected fields
// in the answer.

// The most an answer lists; `omitted` counts what each cap dropped.
export const COLLECTORS_MAX_SYSTEMS = 100;
export const COLLECTORS_MAX_CODES = 100;
export const COLLECTORS_MAX_PURGED = 100;
export const COLLECTORS_MAX_PURGES = 100;

export const CollectorsQuerySchema = z.strictObject({
  system: z
    .string()
    .min(1)
    .max(253)
    .optional()
    .describe(
      'One System by its exact name: paired, unpaired with history, waiting on a Pairing code, or purged. Leave out for all.',
    ),
});

// A UTC ISO 8601 time with milliseconds, as Date's toISOString writes it.
const TIME = z.string().regex(/^(?:[+-]\d{6}|\d{4})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

const COUNT = z.number().int().min(0);

// An open Condition of the Hub's that bears on the Collector.
const CONDITION = z.strictObject({
  latestAt: TIME,
  level: ConditionLevelSchema,
  raisedAt: TIME,
  reason: z.string(),
});

export const CollectorsSystemSchema = z.strictObject({
  // Inferred from a System that sleeps and has gone quiet, not observed.
  asleepInferred: z.boolean(),
  clockOffsetMeasuredAt: TIME.nullable(),
  clockOffsetMs: z.number().nullable(),
  collector: z.strictObject({
    arch: z.string().nullable(),
    platform: z.string().nullable(),
    version: z.string().nullable(),
  }),
  // The current pairing's first accepted Report: `recorded` at
  // firstAcceptedReportAt, `none_yet`, `unknown` for a pairing older than the
  // recording, or `not_paired`.
  firstAcceptedReport: z.enum(['recorded', 'none_yet', 'unknown', 'not_paired']),
  firstAcceptedReportAt: TIME.nullable(),
  lastAcceptedReportAt: TIME.nullable(),
  // Any request under the System's token, accepted or not.
  lastSeenAt: TIME.nullable(),
  paired: z.boolean(),
  pairedAt: TIME.nullable(),
  // The current pairing's id, which unpairing takes. Null once unpaired.
  pairingId: z.string().nullable(),
  // A Pairing code waiting to replace the current pairing, by its expiry and
  // the id that withdraws it.
  replacementCodeExpiresAt: TIME.nullable(),
  replacementCodeId: z.string().nullable(),
  reportsRejected: CONDITION.nullable(),
  sleeps: z.boolean(),
  stale: CONDITION.nullable(),
  // How the dashboard groups the System, first match wins: unpaired, stale
  // (the Hub's open Stale System Condition), awaiting (no Report accepted
  // since pairing), rejected (Reports rejected is open), asleep (inferred),
  // reporting (a Report accepted in the last 2 minutes), else quiet.
  state: z.enum(['unpaired', 'stale', 'awaiting', 'rejected', 'asleep', 'reporting', 'quiet']),
  system: z.string(),
  transcriptSpool: z.strictObject({ bytes: COUNT, oldestAt: TIME.nullable() }).nullable(),
});

export const CollectorsNewSystemCodeSchema = z.strictObject({
  expiresAt: TIME,
  // Withdraws this one code and no later one.
  id: z.string(),
  system: z.string(),
});

const CHANGED_BY = z.strictObject(ChangeRecordSchema.shape.actor.omit({ id: true }).shape);

// A System whose monitoring history was purged and whose transcripts are kept. Both
// `purged` fields are null when no record says when.
const CollectorsPurgedSchema = z.strictObject({
  purgedAt: TIME.nullable(),
  purgedBy: CHANGED_BY.nullable(),
  system: z.string(),
  // `bytes` as the Hub stores them, compressed.
  transcripts: z.strictObject({ bytes: COUNT, files: COUNT, sessions: COUNT }),
});

// The latest purge of one System, for as long as the Hub keeps its record. One that
// failed deleted nothing, and `reason` says why.
const CollectorsPurgeSchema = z.strictObject({
  by: CHANGED_BY,
  // The id of the change record that purge_system answered.
  changeId: z.string(),
  outcome: z.enum(['applied', 'failed', 'running']),
  reason: z.string().nullable(),
  startedAt: TIME,
  system: z.string(),
});

export const CollectorsReadSchema = z.strictObject({
  newSystemCodes: z.array(CollectorsNewSystemCodeSchema),
  now: TIME,
  omitted: z.strictObject({ newSystemCodes: COUNT, purged: COUNT, purges: COUNT, systems: COUNT }),
  purged: z.array(CollectorsPurgedSchema),
  purges: z.array(CollectorsPurgeSchema),
  systems: z.array(CollectorsSystemSchema),
});

export type CollectorsQuery = z.infer<typeof CollectorsQuerySchema>;
export type CollectorsSystem = z.infer<typeof CollectorsSystemSchema>;
export type CollectorsRead = z.infer<typeof CollectorsReadSchema>;
