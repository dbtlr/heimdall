import { z } from 'zod';

import { LIMIT_FIELDS } from './conditions.ts';
import { DELIVERY_LOCKS, DeliveryFieldSchema, SecretStateSchema } from './delivery-settings.ts';
import { DURATION_HELP, parseDuration } from './duration.ts';
import { OverrideValueSchema, readOverrideField } from './prices.ts';
import { SYSTEM_NAME } from './report.ts';
import { RETENTION_FIELDS } from './retention-windows.ts';
import { SettingOriginSchema } from './setting-origin.ts';

// The operator API's wire contract, which the Hub serves and the dashboard
// forwards (docs/reference/http.md#operator-api).

export const OPERATOR_PATH = '/api/v1/operator';

// An identifier the Hub gives. One past the database's range names nothing.
export const OPERATOR_ID = /^[1-9]\d{0,17}$/u;

// The largest request body either side reads.
export const MAX_OPERATOR_BYTES = 16 * 1024;

// The code of every error answer, beside its sentence.
export const OperatorErrorCodeSchema = z.enum([
  'conflict',
  'cross_origin',
  'forbidden',
  'hub_unreachable',
  'invalid_code',
  'invalid_name',
  'invalid_request',
  'invalid_settings',
  'locked',
  'name_taken',
  'not_found',
  'review_required',
  'stale_version',
  'too_many_failed_codes',
  'unauthorized',
  'unavailable',
  'unknown_operation',
]);
export type OperatorErrorCode = z.infer<typeof OperatorErrorCodeSchema>;

// An operation can add fields of its own, such as which settings conflict.
export type OperatorError = { error: string; code: OperatorErrorCode };

// Who sent a request, by its credential.
export const OperatorCallerSchema = z.object({
  id: z.string(),
  kind: z.enum(['client', 'device']),
  name: z.string(),
});
export type OperatorCaller = z.infer<typeof OperatorCallerSchema>;

// `GET /self`. A caller without a credential is null. `operations` can name
// ones a later Hub added, which a reader ignores.
export const OperatorSelfSchema = z.object({
  caller: OperatorCallerSchema.nullable(),
  operations: z.array(z.string()),
});
export type OperatorSelf = z.infer<typeof OperatorSelfSchema>;

// What a client can be allowed to do, one kind of change each.
export const CLIENT_GRANTS = [
  'silence',
  'delivery_test',
  'pairing_codes',
  'unpair',
  'condition_limits',
  'configuration_document',
  'delivery_settings',
  'prices',
  'retention',
  'shorten_retention',
  'purge_monitoring',
  'purge_transcripts',
] as const;
export const ClientGrantSchema = z.enum(CLIENT_GRANTS);
export type ClientGrant = z.infer<typeof ClientGrantSchema>;

// The ones that delete history for good. No other grant includes one.
export const DELETING_GRANTS = [
  'shorten_retention',
  'purge_monitoring',
  'purge_transcripts',
] as const satisfies readonly ClientGrant[];

// 1 to 40 characters, none a control character or half of a broken pair.
const DISPLAY_NAME = /^[^\p{Cc}\p{Cs}]{1,40}$/u;

// The display name of a device or a client as stored, trimmed and composed, or undefined when
// `typed` breaks the rule.
export const readDisplayName = (typed: string): string | undefined => {
  const name = typed.trim().normalize('NFC');
  return DISPLAY_NAME.test(name) ? name : undefined;
};

export const ChangeRecordSchema = z.object({
  actor: z.object({
    id: z.string().nullable(),
    kind: z.enum(['cli', 'client', 'device']),
    name: z.string().nullable(),
  }),
  at: z.iso.datetime(),
  count: z.number().int(),
  detail: z.record(z.string(), z.unknown()).nullable(),
  id: z.string(),
  lastAt: z.iso.datetime(),
  operation: z.string(),
  outcome: z.enum(['applied', 'failed', 'refused', 'unknown']),
  reason: z.string().nullable(),
  target: z
    .object({ id: z.string().nullable(), kind: z.string(), name: z.string().nullable() })
    .nullable(),
});
export type ChangeRecord = z.infer<typeof ChangeRecordSchema>;

// The answers to issuing an approval code, the only one that ever holds it, and
// to a change of a device. `change` is null when nothing needed to change.
export const ApprovalCodeIssuedSchema = z.object({
  approvalCode: z.object({ code: z.string(), expiresAt: z.iso.datetime(), id: z.string() }),
  change: ChangeRecordSchema,
});
export const DeviceChangedSchema = z.object({
  change: ChangeRecordSchema.nullable(),
  device: z.object({ id: z.string(), name: z.string() }),
});
// The answers to setting a client's grants, and to creating a client or replacing
// its token, the only ones that ever hold the token.
const ClientSchema = z.object({
  // A later Hub can name grants this one does not know.
  grants: z.array(z.string()),
  id: z.string(),
  name: z.string(),
});
export const ClientChangedSchema = z.object({
  change: ChangeRecordSchema.nullable(),
  client: ClientSchema,
});
export const ClientTokenSchema = ClientChangedSchema.extend({ token: z.string() });
// The answer to removing something: a device, a client, or a waiting code.
export const RemovedSchema = z.object({ change: ChangeRecordSchema.nullable() });

// In the `detail` of a change that revoked a device or a client, replaced a client's
// token, or took its grant to issue codes: the waiting Pairing codes it had issued, which
// that change withdrew. A Hub that left them working recorded no such list.
const WithdrawnPairingCodeSchema = z.object({
  expiresAt: z.iso.datetime(),
  id: z.string(),
  system: z.string(),
});
export type WithdrawnPairingCode = z.infer<typeof WithdrawnPairingCodeSchema>;
export const WithdrawnCodesSchema = z.object({ pairingCodes: z.array(WithdrawnPairingCodeSchema) });

// Who set a silence, by the name it has now or had last. A silence older than
// the Hub's record of setters has an `unknown` one. Only a client and a device
// have an id and a name.
export const SilenceSetterSchema = z.object({
  id: z.string().nullable(),
  kind: z.enum(['cli', 'client', 'device', 'unknown']),
  name: z.string().nullable(),
});
export type SilenceSetter = z.infer<typeof SilenceSetterSchema>;

// A silence as the operator API answers it.
export const OperatorSilenceSchema = z.object({
  id: z.string(),
  setAt: z.iso.datetime(),
  setBy: SilenceSetterSchema,
  system: z.string(),
  until: z.iso.datetime(),
});
export type OperatorSilence = z.infer<typeof OperatorSilenceSchema>;

// The answers to setting and to clearing a silence. A null `change` changed nothing.
export const SilenceSetSchema = z.object({
  change: ChangeRecordSchema.nullable(),
  silence: OperatorSilenceSchema,
});
export const SilenceClearedSchema = z.object({ change: ChangeRecordSchema.nullable() });

// The answers to issuing and to withdrawing a Pairing code. The first is the
// only one that ever holds the code. `paired` is whether the System already
// holds a token, which works until the code is redeemed.
export const PairingCodeIssuedSchema = z.object({
  change: ChangeRecordSchema,
  pairingCode: z.object({
    code: z.string(),
    expiresAt: z.iso.datetime(),
    id: z.string(),
    paired: z.boolean(),
    system: z.string(),
  }),
});
export type PairingCodeIssued = z.infer<typeof PairingCodeIssuedSchema>;
export const PairingCodeWithdrawnSchema = z.object({ change: ChangeRecordSchema.nullable() });

// What issuing one takes, over the API and MCP alike, and the input of the MCP
// tool that withdraws one.
export const IssuePairingCodeInputSchema = z.strictObject({
  system: z
    .string()
    .regex(SYSTEM_NAME)
    .describe('The System the code pairs, by its exact name. It can be new to the Hub.'),
});
export const WithdrawPairingCodeInputSchema = z.strictObject({
  id: z
    .string()
    .regex(OPERATOR_ID)
    .describe("The code's id, from collectors or from issue_pairing_code. Never the code itself."),
});

// The answer to unpairing a System, and the input of the MCP tool that does it.
// It names one pairing, so a late repeat never ends a newer one.
export const SystemUnpairedSchema = z.object({ change: ChangeRecordSchema.nullable() });
export const UnpairSystemInputSchema = z.strictObject({
  id: z
    .string()
    .regex(OPERATOR_ID)
    .describe("The pairing's id: pairingId from collectors. Never a System's name."),
});

// The inputs of the MCP tools that change a silence. An agent gives a time from
// now, as the CLI takes it, which is read as milliseconds.
export const SetSilenceInputSchema = z.strictObject({
  for: z
    .string()
    .transform((typed, context) => {
      const ms = parseDuration(typed);
      if (ms === undefined) {
        context.addIssue({ code: 'custom', message: DURATION_HELP });
        return z.NEVER;
      }
      return ms;
    })
    .describe('How long from now: days, hours, and minutes, such as 30m, 2h, or 1d12h.'),
  system: z.string().regex(SYSTEM_NAME).describe('A paired System by its exact name.'),
});
export const ClearSilenceInputSchema = z.strictObject({
  id: z
    .string()
    .regex(OPERATOR_ID)
    .describe("The silence's id, from fleet_health or from set_silence."),
});

// The answer to a delivery test. The change's `outcome` says whether ntfy took
// the message.
export const DeliveryTestedSchema = z.object({ change: ChangeRecordSchema });
export const TestDeliveryInputSchema = z.strictObject({});

// What changing Condition limits takes, over the API and MCP alike: every edit
// or none, against the version they were read at.
const LimitEditSchema = z.strictObject({
  field: z.enum(LIMIT_FIELDS).describe('The limit, such as disk.alert.'),
  system: z
    .string()
    .regex(SYSTEM_NAME)
    .nullable()
    .describe('The System whose own limit this is, by its exact name, or null for the fleet.'),
  value: z
    .number()
    .nullable()
    .describe(
      'The new limit. Null clears it, so a System inherits the fleet default and the fleet default is the built-in limit.',
    ),
});
const namesEachOnce = (edits: readonly z.infer<typeof LimitEditSchema>[]) =>
  new Set(edits.map(({ field, system }) => `${system ?? ''} ${field}`)).size === edits.length;
export const ChangeConditionLimitsInputSchema = z.strictObject({
  edits: z
    .array(LimitEditSchema)
    .min(1)
    .refine(namesEachOnce, { message: 'Give each limit of the fleet or a System once.' }),
  version: z
    .int()
    .nonnegative()
    .describe('conditionLimits.version.storedVersion of the hub_settings read these edits follow.'),
});
export type ChangeConditionLimitsInput = z.infer<typeof ChangeConditionLimitsInputSchema>;

// What became of an area's stored version. `active` is whether the running Hub
// uses it, and `problem` why it does not.
export const AreaStateSchema = z.object({
  active: z.boolean(),
  problem: z.string().nullable(),
  version: z.int(),
});
export type AreaState = z.infer<typeof AreaStateSchema>;

// The answers to changing Condition limits, delivery, and prices.
export const ConditionLimitsChangedSchema = z.object({
  change: ChangeRecordSchema.nullable(),
  conditionLimits: AreaStateSchema,
});
export type ConditionLimitsChanged = z.infer<typeof ConditionLimitsChangedSchema>;
export const DeliverySettingsChangedSchema = z.object({
  change: ChangeRecordSchema.nullable(),
  delivery: AreaStateSchema,
});
export type DeliverySettingsChanged = z.infer<typeof DeliverySettingsChangedSchema>;
export const PricesChangedSchema = z.object({
  change: ChangeRecordSchema.nullable(),
  prices: AreaStateSchema,
});
export type PricesChanged = z.infer<typeof PricesChangedSchema>;

// Why the settings a change would leave are not valid, one entry for each invalid
// value or conflicting pair, so one System can have several. `system` is null for
// the fleet default. Either a value is out of its own range, or two limits are too
// close: `gap`, which is `upper` less `lower`, must be
// more than `margin`, or may equal it when `inclusive`. Or a limit is judged over a
// `window` of `minutes` that raw Vitals do not stay long enough for: they need
// `leastDays`.
const LimitValueSchema = z.object({ field: z.string(), value: z.number() });
export const LimitProblemSchema = z.discriminatedUnion('kind', [
  z.object({
    field: z.string(),
    kind: z.literal('value'),
    message: z.string(),
    // Which part of a setting that has several, such as input of a price override.
    part: z.string().optional(),
    system: z.string().nullable(),
  }),
  z.object({
    gap: z.number(),
    inclusive: z.boolean(),
    kind: z.literal('gap'),
    lower: LimitValueSchema,
    margin: z.number(),
    system: z.string().nullable(),
    upper: LimitValueSchema,
  }),
  z.object({
    kind: z.literal('window'),
    leastDays: z.int(),
    limit: z.string(),
    minutes: z.number(),
    system: z.string().nullable(),
  }),
]);
export type LimitProblem = z.infer<typeof LimitProblemSchema>;

// One setting that a manager holds, so the caller cannot change it. The manager
// can be the caller's own name. A null system is the fleet default.
export const LockedSettingSchema = z.object({
  field: z.string(),
  manager: z.string(),
  system: z.string().nullable(),
});
export type LockedSetting = z.infer<typeof LockedSettingSchema>;

// The fields those refusals add: `problems` with `invalid_settings`, the settings
// in the way with `locked`, and the version now stored with `stale_version`.
export const InvalidSettingsSchema = z.object({ problems: z.array(LimitProblemSchema) });
export const LockedSettingsSchema = z.object({ locked: z.array(LockedSettingSchema) });
export const StaleVersionSchema = z.object({ storedVersion: z.int() });

// What became of one setting that a configuration document names, as it is
// stored after it. `changed` is whether the document set or locked it, and `left`
// why it did neither:
// - cleared: somebody cleared it.
// - edited: somebody set it.
// - equal: it already had the value, and the lock if the document manages it.
// - imported: it came from startup configuration.
// - locked: another manager holds it.
// - other_manager: it is another manager's initial value.
export const DocumentSettingSchema = z.object({
  changed: z.boolean(),
  field: z.string(),
  left: z.enum(['cleared', 'edited', 'equal', 'imported', 'locked', 'other_manager']).nullable(),
  // Who has locked it, whatever its origin.
  manager: z.string().nullable(),
  origin: SettingOriginSchema,
  system: z.string().nullable(),
  value: z.number().nullable(),
});
export type DocumentSetting = z.infer<typeof DocumentSettingSchema>;

// The same for delivery, whose secrets it gives as set or not.
export const DocumentDeliverySettingSchema = DocumentSettingSchema.extend({
  field: DeliveryFieldSchema,
  value: z.union([SecretStateSchema, z.string(), z.boolean()]).nullable(),
});

// The same for prices, whose settings are the source and each dated override.
export const DocumentPriceSettingSchema = DocumentSettingSchema.extend({
  value: z.union([z.string(), OverrideValueSchema]).nullable(),
});

// The same for the retention windows.
const DocumentRetentionSettingSchema = DocumentSettingSchema.extend({
  field: z.enum(RETENTION_FIELDS),
});

const SettingNameSchema = DocumentSettingSchema.pick({ field: true, system: true });

// The answer to applying a configuration document, with a section for each area
// of Hub settings, as the document has. `released` is what `manager` held before
// and the document leaves out.
export const DocumentAppliedSchema = z.object({
  change: ChangeRecordSchema.nullable(),
  conditions: AreaStateSchema.extend({
    released: z.array(SettingNameSchema),
    settings: z.array(DocumentSettingSchema),
  }),
  delivery: AreaStateSchema.extend({
    released: z.array(SettingNameSchema),
    settings: z.array(DocumentDeliverySettingSchema),
  }),
  manager: z.string(),
  prices: AreaStateSchema.extend({
    released: z.array(SettingNameSchema),
    settings: z.array(DocumentPriceSettingSchema),
  }),
  // Missing from a Hub too old to store the windows.
  retention: AreaStateSchema.extend({
    released: z.array(SettingNameSchema),
    settings: z.array(DocumentRetentionSettingSchema),
  }).optional(),
});
export type DocumentApplied = z.infer<typeof DocumentAppliedSchema>;

// What releasing one lock takes, and its answer, which has the section of the
// area it names. It names the version it was read at, so a late repeat never ends
// a lock that was taken since.
export const ReleaseSettingInputSchema = z.discriminatedUnion('area', [
  z.strictObject({
    area: z.literal('conditions'),
    field: z.enum(LIMIT_FIELDS),
    system: z.string().regex(SYSTEM_NAME).nullable(),
    version: z.int().nonnegative(),
  }),
  z.strictObject({
    area: z.literal('delivery'),
    field: z.enum(DELIVERY_LOCKS),
    system: z.null(),
    version: z.int().nonnegative(),
  }),
  z.strictObject({
    area: z.literal('prices'),
    // The source, or one override by its name as a setting.
    field: z.string().refine((name) => name === 'source' || readOverrideField(name) !== undefined),
    system: z.null(),
    version: z.int().nonnegative(),
  }),
  z.strictObject({
    area: z.literal('retention'),
    field: z.enum(RETENTION_FIELDS),
    system: z.null(),
    version: z.int().nonnegative(),
  }),
]);
export type ReleaseSettingInput = z.infer<typeof ReleaseSettingInputSchema>;
export const SettingReleasedSchema = z.object({
  change: ChangeRecordSchema.nullable(),
  conditions: AreaStateSchema,
});
export type SettingReleased = z.infer<typeof SettingReleasedSchema>;
export const DeliveryReleasedSchema = DeliverySettingsChangedSchema;
export const PricesReleasedSchema = PricesChangedSchema;
