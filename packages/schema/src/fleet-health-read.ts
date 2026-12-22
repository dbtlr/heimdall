import { z } from 'zod';

import { ConditionLevelSchema } from './conditions.ts';
import { SilenceSetterSchema } from './operator.ts';

// The input and answer of the dashboard's `fleet_health` MCP tool.
// Strict objects reject undeclared input keys and catch unexpected fields
// in the answer.

// The most an answer lists; `omitted` counts what each cap dropped.
export const FLEET_HEALTH_MAX_SYSTEMS = 100;
export const FLEET_HEALTH_MAX_CONDITIONS = 200;
export const FLEET_HEALTH_MAX_EVIDENCE_GAPS = 200;

export const FleetHealthQuerySchema = z.strictObject({
  system: z
    .string()
    .min(1)
    .max(253)
    .optional()
    .describe('One System by its exact name, paired or not. Leave out for the whole fleet.'),
  unpaired: z
    .boolean()
    .optional()
    .describe('True adds the Systems that are no longer paired to a whole-fleet answer.'),
});

// A UTC ISO 8601 time with milliseconds, as Date's toISOString writes it: a
// year past 9999 or before 0000 takes a sign and six digits, so one System's
// far-off clock cannot fail the whole answer.
const TIME = z.string().regex(/^(?:[+-]\d{6}|\d{4})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

const COUNT = z.number().int().min(0);

// How far the evidence behind an item holds at `now`.
const EVIDENCE = z.enum(['current', 'old', 'unknown']);

// One open Condition as the Hub holds it, with the evidence behind it.
export const FleetHealthConditionSchema = z.strictObject({
  evidence: EVIDENCE,
  evidenceAt: TIME.nullable(),
  id: z.string(),
  kind: z.string(),
  level: ConditionLevelSchema,
  raisedAt: TIME,
  reason: z.string(),
  subject: z.string(),
});

// What the dashboard, not the Hub, found missing on a System.
export const FleetHealthEvidenceGapSchema = z.strictObject({
  evidence: EVIDENCE,
  evidenceAt: TIME.nullable(),
  kind: z.enum(['file_unreadable', 'checks_missing']),
  since: TIME,
  subject: z.string(),
});

// The silence holding a System's alerts. `clear_silence` takes its `id`, which
// is null while the Hub is too old to clear one through its API.
const FleetHealthSilenceSchema = z.strictObject({
  id: z.string().nullable(),
  setAt: TIME,
  setBy: SilenceSetterSchema,
  until: TIME,
});

export const FleetHealthSystemSchema = z.strictObject({
  conditions: z.array(FleetHealthConditionSchema),
  evidenceGaps: z.array(FleetHealthEvidenceGapSchema),
  lastSeenAt: TIME.nullable(),
  open: z.strictObject({ alert: COUNT, note: COUNT, warning: COUNT }),
  silence: FleetHealthSilenceSchema.nullable(),
  sleeps: z.boolean(),
  status: z.enum(['unpaired', 'never_seen', 'needs_you', 'asleep', 'up']),
  system: z.string(),
  vitalsAt: TIME.nullable(),
});

export const FleetHealthReadSchema = z.strictObject({
  now: TIME,
  omitted: z.strictObject({ conditions: COUNT, evidenceGaps: COUNT, systems: COUNT }),
  systems: z.array(FleetHealthSystemSchema),
  unpairedSystems: COUNT,
});

export type FleetHealthQuery = z.infer<typeof FleetHealthQuerySchema>;
export type FleetHealthCondition = z.infer<typeof FleetHealthConditionSchema>;
export type FleetHealthEvidenceGap = z.infer<typeof FleetHealthEvidenceGapSchema>;
export type FleetHealthSystem = z.infer<typeof FleetHealthSystemSchema>;
export type FleetHealthRead = z.infer<typeof FleetHealthReadSchema>;
