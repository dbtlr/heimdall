import { z } from 'zod';

import { ConditionLimitSetSchema, LimitFieldSchema } from './conditions.ts';
import { DELIVERY_SECRETS, DeliveryFieldSchema, SecretStateSchema } from './delivery-settings.ts';
import { FleetHealthReadSchema } from './fleet-health-read.ts';
import { RETENTION_FIELDS } from './retention-windows.ts';
import { SettingOriginSchema } from './setting-origin.ts';

// What the Hub recorded it applied when it started, and the answer of the
// dashboard's Hub settings read, which the Hub settings page and the
// `hub_settings` MCP tool share. Neither holds a database URL, an ntfy topic
// or token, or a file path: the stored record has no field for one, and the
// answer's strict objects fail on any field they do not declare.

// Where one applied value came from, as the Hub determined it from how it was
// started: a built-in default, a key of hub.toml, a command-line flag, or an
// environment variable. A reader adds `unknown` for a Hub that recorded none,
// and `stored` for a Hub setting, which the Hub keeps in its database.
export const SETTING_SOURCES = ['builtin', 'file', 'flag', 'environment'] as const;
export type SettingSource = (typeof SETTING_SOURCES)[number];
const RecordedSourceSchema = z.enum(SETTING_SOURCES);
export const SettingSourceReadSchema = z.enum([...SETTING_SOURCES, 'stored', 'unknown']);
export type SettingSourceRead = z.infer<typeof SettingSourceReadSchema>;

const COUNT = z.int().nonnegative();
const BYTES = z.number().nonnegative();
const TIME = FleetHealthReadSchema.shape.now;

// A price list the Hub fetches, by its address without credentials, and with `?…`
// in place of a query or fragment, or `off` when it fetches none.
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
  // Only from a Hub that delivers by the [delivery] section of hub.toml. A later
  // one stores its delivery settings.
  delivery: z
    .object({ server: z.string().nullable(), source: RecordedSourceSchema, tokenSet: z.boolean() })
    .optional(),
  host: z.object({ source: RecordedSourceSchema, value: z.string() }),
  insightReader: z.object({ source: RecordedSourceSchema, value: z.string().nullable() }),
  listening: z.string(),
  port: z.object({ source: RecordedSourceSchema, value: z.string() }),
  // Only from a Hub that takes its prices from startup configuration. A later one
  // stores its price settings.
  priceOverrides: z.object({ models: COUNT.nullable(), source: RecordedSourceSchema }).optional(),
  priceSource: z.object({ source: RecordedSourceSchema, value: PriceSourceValueSchema }).optional(),
  // The two windows are Hub settings. The Hub records them here too, because a dashboard
  // of 0.19 reads a record without them as none at all.
  retention: z.object({
    jobRunDays: z.number(),
    rawVitalsDays: z.number().optional(),
    rollupDays: z.number().optional(),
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

export const PassStateSchema = z.enum(['ok', 'warning', 'unknown']);

// What the newest stored version says of one setting beside its value, which the
// running Hub may not use yet.
export const StoredSettingSchema = z.strictObject({
  // Who has locked it, whatever its origin; null while nobody has.
  manager: z.string().nullable(),
  origin: SettingOriginSchema,
  setAt: TIME,
  // Who set it, by the manager's name for a value that a configuration document
  // set, which is whom an initial value came from. Null for an imported value, and
  // the name is null for an edit of the local CLI.
  setBy: z
    .strictObject({
      id: z.string().nullable(),
      kind: z.enum(['cli', 'client', 'device']),
      name: z.string().nullable(),
    })
    .nullable(),
});
// One Condition limit.
export const StoredLimitSchema = StoredSettingSchema.extend({
  field: LimitFieldSchema,
  value: z.number(),
});
export type StoredLimit = z.infer<typeof StoredLimitSchema>;
// One setting of alert delivery. A secret is only set or not, and a server's
// address leaves out a path it has.
export const StoredDeliverySchema = StoredSettingSchema.extend({
  field: DeliveryFieldSchema,
  value: z.union([SecretStateSchema, z.string(), z.boolean()]).nullable(),
});
export type StoredDelivery = z.infer<typeof StoredDeliverySchema>;
// One retention window.
export const StoredRetentionSchema = StoredSettingSchema.extend({
  field: z.enum(RETENTION_FIELDS),
  value: z.number().nullable(),
});
export type StoredRetention = z.infer<typeof StoredRetentionSchema>;

export const HubSettingsSystemLimitsSchema = z.strictObject({
  // The limits the Hub judges this System by, its own fields merged over the
  // fleet default's.
  limits: ConditionLimitSetSchema,
  paired: z.boolean(),
  // The fields among `limits` this System sets for itself, or null when an
  // older Hub stored its limits without saying.
  set: z.array(LimitFieldSchema).nullable(),
  source: SettingSourceReadSchema,
  // The fields stored for this System itself.
  stored: z.array(StoredLimitSchema),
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
  // The fields stored for the fleet default.
  stored: z.array(StoredLimitSchema),
});

// Which stored version of an area there is and which one the running Hub
// recorded that it uses. `pending` is a stored version it has not recorded, and
// `unknown` an area with nothing stored, as before the Hub's first start.
export const SettingsVersionSchema = z.strictObject({
  activeSince: TIME.nullable(),
  activeVersion: z.int().nullable(),
  // Why the running Hub could not load a version, and which one.
  problem: z.strictObject({ at: TIME, reason: z.string(), version: z.int() }).nullable(),
  // Whether startup configuration has values for the area that differ from the
  // ones imported, and so have no effect.
  startupIgnored: z.boolean(),
  state: z.enum(['active', 'pending', 'unknown']),
  storedVersion: z.int().nullable(),
});
const Flag = z.boolean().nullable();
const Text = z.string().nullable();
const Days = setting(z.number());
const Words = setting(z.string());
const ModelsSchema = z.strictObject({ configured: COUNT, fetched: COUNT, total: COUNT });
const OverridesSchema = z.strictObject({
  // How many models have one.
  models: COUNT.nullable(),
  source: SettingSourceReadSchema,
});
const SourceOnly = z.strictObject({ source: SettingSourceReadSchema });

const SecretNames = z.array(z.enum(DELIVERY_SECRETS));

export const HubSettingsReadSchema = z.strictObject({
  conditionLimits: z.strictObject({
    builtin: ConditionLimitSetSchema.nullable(),
    fleet: FleetLimitsSchema,
    omitted: z.strictObject({ systems: COUNT }),
    pairedSystems: COUNT,
    systems: SystemsShown,
    systemsSettingOwn: COUNT,
    version: SettingsVersionSchema,
  }),
  // The delivery that the running Hub uses, and what is stored. An older Hub has
  // it from hub.toml and stores none.
  delivery: z.strictObject({
    dashboard: Text,
    failingSince: NullableTime,
    lastPushAt: NullableTime,
    notPushed: COUNT,
    on: Flag,
    openDeliveries: COUNT,
    server: Text,
    source: SettingSourceReadSchema,
    // `not_set_up` has no channel, `off` has one that is kept, and `cannot_send`
    // holds a secret that the Hub's System cannot read.
    state: z.enum(['not_set_up', 'off', 'current', 'failing', 'cannot_send', 'unknown']),
    stored: z.array(StoredDeliverySchema),
    token: SecretStateSchema.nullable(),
    topic: SecretStateSchema.nullable(),
    unreadable: SecretNames,
    version: SettingsVersionSchema,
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
  // The model_prices read has every override and price.
  prices: z.strictObject({
    lastFetchAt: NullableTime,
    models: ModelsSchema,
    overrides: OverridesSchema,
    pass: PassStateSchema,
    source: setting(PriceSourceValueSchema),
    version: SettingsVersionSchema,
  }),
  retention: z.strictObject({
    databaseBytes: BYTES,
    jobRunDays: Days,
    oldestRollupAt: NullableTime,
    oldestSampleAt: NullableTime,
    rawVitalsDays: Days,
    rollupDays: Days,
    serviceStopDays: Days,
    // What is stored of the two windows that can change. The days above are the
    // ones the running Hub uses.
    stored: z.array(StoredRetentionSchema),
    transcriptBytes: BYTES,
    version: SettingsVersionSchema,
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
