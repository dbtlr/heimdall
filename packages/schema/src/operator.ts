import { z } from 'zod';

// The operator API's wire contract, which the Hub serves and the dashboard
// forwards (docs/reference/http.md#operator-api).

export const OPERATOR_PATH = '/api/v1/operator';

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
  'name_taken',
  'not_found',
  'too_many_failed_codes',
  'unauthorized',
  'unavailable',
  'unknown_operation',
]);
export type OperatorErrorCode = z.infer<typeof OperatorErrorCodeSchema>;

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
export const CLIENT_GRANTS = ['silence', 'delivery_test', 'pairing_codes', 'unpair'] as const;
export const ClientGrantSchema = z.enum(CLIENT_GRANTS);
export type ClientGrant = z.infer<typeof ClientGrantSchema>;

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
