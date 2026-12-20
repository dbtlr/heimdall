import { z } from 'zod';

import type { ConditionLimitSet } from './conditions.ts';
import { FleetHealthReadSchema } from './fleet-health-read.ts';

// What the Hub recorded it applied when it started, and the answer of the
// dashboard's Hub settings read, which the Hub settings page and the
// `hub_settings` MCP tool share. Neither holds a database URL, an ntfy topic
// or token, or a file path: the stored record has no field for one, and the
// answer's strict objects fail on any field they do not declare.

// Where one applied value came from, as the Hub determined it from how it was
// started: a built-in default, a key of hub.toml, a command-line flag, or an
// environment variable. A reader adds `unknown` for a Hub that recorded none.
export const SETTING_SOURCES = ['builtin', 'file', 'flag', 'environment'] as const;
export type SettingSource = (typeof SETTING_SOURCES)[number];
const RecordedSourceSchema = z.enum(SETTING_SOURCES);
export const SettingSourceReadSchema = z.enum([...SETTING_SOURCES, 'unknown']);
export type SettingSourceRead = z.infer<typeof SettingSourceReadSchema>;

const COUNT = z.int().nonnegative();
const BYTES = z.number().nonnegative();
const TIME = FleetHealthReadSchema.shape.now;

const bands = z.strictObject({
  alert: z.number(),
  hysteresis: z.number(),
  note: z.number(),
  warning: z.number(),
});
export const ConditionLimitSetSchema = z.strictObject({
  clock: bands,
  cpu: z.strictObject({
    noteMinutes: z.number(),
    noteWindowMinutes: z.number(),
    percent: z.number(),
    warningMinutes: z.number(),
    warningWindowMinutes: z.number(),
  }),
  disk: bands,
  memory: z.strictObject({
    percent: z.number(),
    warningMinutes: z.number(),
    warningWindowMinutes: z.number(),
  }),
  process: z.strictObject({
    cores: z.number(),
    noteMinutes: z.number(),
    noteWindowMinutes: z.number(),
    warningMinutes: z.number(),
    warningWindowMinutes: z.number(),
  }),
  updates: z.strictObject({ rebootWarningDays: z.number(), securityWarningDays: z.number() }),
}) satisfies z.ZodType<ConditionLimitSet>;

// One field of a limit set, such as `disk.alert`.
export const LimitFieldSchema = z
  .string()
  .regex(/^(?:clock|cpu|disk|memory|process|updates)\.[A-Za-z]+$/u);

// A price list the Hub fetches, by its address without credentials, query or
// fragment, or `off` when it fetches none.
export const PriceSourceValueSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('off') }),
  z.strictObject({ kind: z.literal('list'), url: z.string() }),
]);

// The `applied` column of `hub_status`, which `serve` writes as it starts
// listening. The Hub stores it with `startedAt`, its start in epoch
// milliseconds, and a reader trusts it only when that matches the row's
// `started_at`: an older Hub's start leaves a newer Hub's record in place.
// A reader drops keys it does not know, so a newer Hub may record more,
// except inside `conditions.builtin` and `priceSource.value`, which are
// strict: a new key there fails the parse, and a record that does not parse
// reads as none.
export const HubAppliedSchema = z.object({
  conditions: z.object({ builtin: ConditionLimitSetSchema, source: RecordedSourceSchema }),
  configFile: z.object({ valuesRead: z.boolean() }),
  database: z.object({ source: RecordedSourceSchema }),
  delivery: z.object({
    server: z.string().nullable(),
    source: RecordedSourceSchema,
    tokenSet: z.boolean(),
  }),
  host: z.object({ source: RecordedSourceSchema, value: z.string() }),
  insightReader: z.object({ source: RecordedSourceSchema, value: z.string().nullable() }),
  listening: z.string(),
  port: z.object({ source: RecordedSourceSchema, value: z.string() }),
  priceOverrides: z.object({ models: COUNT.nullable(), source: RecordedSourceSchema }),
  priceSource: z.object({ source: RecordedSourceSchema, value: PriceSourceValueSchema }),
  retention: z.object({
    jobRunDays: z.number(),
    rawVitalsDays: z.number(),
    rollupDays: z.number(),
    serviceStopDays: z.number(),
  }),
});
export type HubApplied = z.infer<typeof HubAppliedSchema>;

// The most System overrides an answer lists; `omitted` counts the rest.
export const HUB_SETTINGS_MAX_SYSTEMS = 100;

export const HubSettingsQuerySchema = z.strictObject({
  system: z
    .string()
    .min(1)
    .max(253)
    .optional()
    .describe('One System by its exact name, to read the limits it is judged by.'),
});
export type HubSettingsQuery = z.infer<typeof HubSettingsQuerySchema>;

const setting = <T extends z.ZodType>(value: T) =>
  z.strictObject({ source: SettingSourceReadSchema, value: value.nullable() });

const PassStateSchema = z.enum(['ok', 'warning', 'unknown']);

export const HubSettingsSystemLimitsSchema = z.strictObject({
  // The limits the Hub judges this System by, its own fields merged over the
  // fleet default's.
  limits: ConditionLimitSetSchema,
  paired: z.boolean(),
  // The fields this System's own `[conditions.systems.<name>]` table sets,
  // or null when an older Hub stored its limits without saying.
  set: z.array(LimitFieldSchema).nullable(),
  source: SettingSourceReadSchema,
  system: z.string(),
});

export const HubSettingsPassSchema = z.strictObject({
  budgetMs: z.number().nullable(),
  failingSince: TIME.nullable(),
  intervalMs: z.number().nullable(),
  lastFinishedAt: TIME.nullable(),
  lastSucceededAt: TIME.nullable(),
  off: z.boolean(),
  pass: z.string(),
  running: z.boolean(),
  state: PassStateSchema,
});

const NullableTime = TIME.nullable();
const LimitFields = z.array(LimitFieldSchema).nullable();
const SystemsShown = z.array(HubSettingsSystemLimitsSchema).max(HUB_SETTINGS_MAX_SYSTEMS);
const FleetLimitsSchema = z.strictObject({
  limits: ConditionLimitSetSchema.nullable(),
  set: LimitFields,
  source: SettingSourceReadSchema,
});
const ChannelSchema = z.strictObject({
  kind: z.enum(['ntfy', 'off']).nullable(),
  server: z.string().nullable(),
  source: SettingSourceReadSchema,
});
const Flag = z.boolean().nullable();
const Text = z.string().nullable();
const Days = setting(z.number());
const Words = setting(z.string());
const ModelsSchema = z.strictObject({ configured: COUNT, fetched: COUNT, total: COUNT });
const OverridesSchema = z.strictObject({
  models: COUNT.nullable(),
  source: SettingSourceReadSchema,
});
const SourceOnly = z.strictObject({ source: SettingSourceReadSchema });

export const HubSettingsReadSchema = z.strictObject({
  conditionLimits: z.strictObject({
    builtin: ConditionLimitSetSchema.nullable(),
    fleet: FleetLimitsSchema,
    omitted: z.strictObject({ systems: COUNT }),
    pairedSystems: COUNT,
    systems: SystemsShown,
    systemsSettingOwn: COUNT,
  }),
  delivery: z.strictObject({
    channel: ChannelSchema,
    failingSince: NullableTime,
    lastPushAt: NullableTime,
    notPushed: COUNT,
    openDeliveries: COUNT,
    state: z.enum(['off', 'current', 'failing', 'unknown']),
    tokenSet: Flag,
    topicSet: Flag,
  }),
  hub: z.strictObject({
    lastHeardAt: NullableTime,
    settingsRecorded: z.boolean(),
    silent: z.boolean(),
    startedAt: NullableTime,
    status: z.enum(['missing', 'empty', 'recorded']),
    version: Text,
  }),
  now: TIME,
  passes: z.array(HubSettingsPassSchema),
  prices: z.strictObject({
    lastFetchAt: NullableTime,
    models: ModelsSchema,
    overrides: OverridesSchema,
    pass: PassStateSchema,
    source: setting(PriceSourceValueSchema),
  }),
  retention: z.strictObject({
    databaseBytes: BYTES,
    jobRunDays: Days,
    oldestRollupAt: NullableTime,
    oldestSampleAt: NullableTime,
    rawVitalsDays: Days,
    rollupDays: Days,
    serviceStopDays: Days,
    transcriptBytes: BYTES,
  }),
  startup: z.strictObject({
    configFile: z.strictObject({ valuesRead: Flag }),
    database: SourceOnly,
    host: Words,
    insightReader: Words,
    listening: Text,
    port: Words,
  }),
  system: Text,
});
export type HubSettingsRead = z.infer<typeof HubSettingsReadSchema>;
export type HubSettingsPass = z.infer<typeof HubSettingsPassSchema>;
export type HubSettingsSystemLimits = z.infer<typeof HubSettingsSystemLimitsSchema>;
