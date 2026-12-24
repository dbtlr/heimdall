import {
  ChangeConditionLimitsInputSchema,
  ChangeDeliverySettingsInputSchema,
  ChangePricesInputSchema,
  ChangeRetentionInputSchema,
  ClientGrantSchema,
  ConfigurationDocumentSchema,
  IssuePairingCodeInputSchema,
  MAX_OPERATOR_BYTES,
  OPERATOR_ID,
  OPERATOR_PATH,
  PurgeSystemInputSchema,
  ReleaseSettingInputSchema,
  RetentionPreviewQuerySchema,
  SystemPurgePreviewQuerySchema,
} from '@heimdall/schema';
import type {
  AreaState,
  ChangeRecord,
  ClientGrant,
  OperatorCaller,
  OperatorErrorCode,
  OperatorSelf,
  PairingCodeIssued,
  PurgeScope,
  RetentionWindows,
} from '@heimdall/schema';
import { readCapped } from '@heimdall/service';
import type { SQL } from 'bun';
import { z } from 'zod';

import {
  deviceForToken,
  holdDeviceForToken,
  issueApprovalCode,
  lockApprovals,
  noteDeviceUse,
  redeemApprovalCode,
  renameDevice,
  revokeDevice,
  withdrawApprovalCode,
} from './approvals.ts';
import { CLIENTS_ONLY, lackedBy, mayPerform } from './authority.ts';
import type { Caller } from './authority.ts';
import { recordRefusal } from './change-records.ts';
import type { OperationName } from './change-records.ts';
import {
  clientForToken,
  createClient,
  holdClientForToken,
  noteClientUse,
  replaceClientToken,
  revokeClient,
  setClientGrants,
} from './clients.ts';
import type { ConditionLimits } from './condition-limits.ts';
import { deliveryEdits, documentDelivery, unreadableText } from './delivery-settings.ts';
import type { DeliverySettings, OpenedDelivery } from './delivery-settings.ts';
import {
  finishDeliveryTest,
  lockDeliveryTest,
  sendTest,
  startDeliveryTest,
} from './delivery-test.ts';
import { failureCap } from './failure-cap.ts';
import { documentLimits } from './limit-settings.ts';
import { endPairing, issueCode, showCode, withdrawCode } from './pairing.ts';
import { documentPrices, priceEdits } from './price-settings.ts';
import type { PriceSettings } from './price-settings.ts';
import { previewPurge } from './purge-preview.ts';
import { startPurge } from './purge-run.ts';
import type { purgeRunner, StartedPurge } from './purge-run.ts';
import { bearerToken, parseJson } from './request.ts';
import { previewRetention } from './retention-preview.ts';
import { documentRetention, retentionEdits } from './retention-settings.ts';
import { SecretKeyError } from './secret-box.ts';
import { clearSilence, lockDelivery, setSilence } from './silences.ts';
import type { SetSilence } from './silences.ts';
import { applyDocument, changeSettings, releaseSetting } from './stored-settings.ts';
import type {
  DocumentChange,
  RunningSettingsOf,
  SettingsChange,
  Shortening,
  Withheld,
} from './stored-settings.ts';

// The operator API: who may change Hub state, decided here alone
// (docs/reference/http.md#operator-api).

// `fields` go into the answer beside the code and the sentence.
type Refusal = { code: OperatorErrorCode; error: string; fields?: Record<string, unknown> };

const STATUS: Record<OperatorErrorCode, number> = {
  conflict: 409,
  cross_origin: 403,
  forbidden: 403,
  hub_unreachable: 502,
  invalid_code: 400,
  invalid_name: 400,
  invalid_request: 400,
  invalid_settings: 400,
  locked: 409,
  name_taken: 409,
  not_found: 404,
  review_required: 409,
  stale_version: 409,
  too_many_failed_codes: 429,
  unauthorized: 401,
  unavailable: 503,
  unknown_operation: 404,
};

const FORBIDDEN: Refusal = { code: 'forbidden', error: 'This caller cannot make that change.' };
const FORBIDDEN_TO_DEVICES: Refusal = {
  code: 'forbidden',
  error:
    'An approved device cannot apply a configuration document. Use a client with that grant, or heimdall-hub settings apply.',
};
const INVALID_CODE: Refusal = { code: 'invalid_code', error: 'Invalid or expired approval code.' };
const INVALID_REQUEST: Refusal = {
  code: 'invalid_request',
  error: 'The request is not one this operation takes.',
};
const NO_CHANNEL: Refusal = {
  code: 'conflict',
  error: 'Alert delivery is not set up, so there is no channel to test.',
};
const DELIVERY_OFF: Refusal = {
  code: 'conflict',
  error: 'Alert delivery is off, so nothing was sent. Turn it on first.',
};
const NO_DELIVERY_SETTINGS: Refusal = {
  code: 'conflict',
  error: 'The Hub could not load its delivery settings, so nothing was sent. Its log says why.',
};
const NO_KEY: Refusal = {
  code: 'conflict',
  error:
    'Nothing changed. The Hub cannot use the key file that it seals secrets with. Its log says why.',
};
const TEST_IN_PROGRESS: Refusal = {
  code: 'conflict',
  error: 'Another test message is being sent; try again when it has finished.',
};
const STALE: Refusal = {
  code: 'stale_version',
  error: 'These settings changed since you read them, so nothing changed. Read them again.',
};
const NO_CLIENT: Refusal = { code: 'not_found', error: 'No client has that id.' };
const NO_SYSTEM: Refusal = { code: 'not_found', error: 'The Hub knows no System by that name.' };
const PURGE_RUNNING: Refusal = {
  code: 'conflict',
  error: 'A purge is running, so nothing was started. Read its change record, then try again.',
};
const PURGE_REFUSALS: Record<
  Exclude<StartedPurge['kind'], 'nothing' | 'started' | 'transcripts_only'>,
  Refusal
> = {
  code_waiting: {
    code: 'conflict',
    error: 'A Pairing code is waiting for that System. Withdraw it first.',
  },
  paired: { code: 'conflict', error: 'That System is paired. Unpair it first.' },
  stale: {
    code: 'review_required',
    error:
      'That System holds something that was not there when you reviewed it, so nothing was deleted. Review it again, then confirm.',
  },
};
const LOST_AUTHORITY = 'The caller was revoked or lost its permission while the purge ran.';
const REVIEW_PURGE: Refusal = {
  code: 'review_required',
  error: 'A purge deletes history for good. Review what goes, then confirm.',
};
const NOT_PAIRED: Refusal = {
  code: 'conflict',
  error: 'That System is not paired, so there is no delivery to silence.',
};
const SILENCE_END: Refusal = {
  code: 'invalid_request',
  error: 'A silence must end in the future and at most 365 days from now.',
};
const NO_DEVICE: Refusal = { code: 'not_found', error: 'No approved device has that id.' };
const PAUSED: Refusal = {
  code: 'too_many_failed_codes',
  error: 'Too many failed codes; try again later.',
};
const UNAUTHORIZED: Refusal = {
  code: 'unauthorized',
  error: 'Supply the token of an approved device or a client.',
};
const UNAVAILABLE: Refusal = {
  code: 'unavailable',
  error: 'The Hub cannot answer right now; read the current state before you try again.',
};
const UNKNOWN_OPERATION: Refusal = {
  code: 'unknown_operation',
  error: 'This Hub version has no such operation.',
};
const USED_CODE: Refusal = {
  code: 'conflict',
  error: 'That code was already used. Revoke the device it approved instead.',
};
const USED_PAIRING_CODE: Refusal = {
  code: 'conflict',
  error: 'That code was already used. Unpair the System it paired instead.',
};
const NAME_REFUSALS: Record<'invalid_name' | 'name_taken', Refusal> = {
  invalid_name: {
    code: 'invalid_name',
    error: 'Give a name of 1 to 40 characters without control characters.',
  },
  name_taken: { code: 'name_taken', error: 'Another approved device holds that name.' },
};
const CLIENT_NAME_REFUSALS: typeof NAME_REFUSALS = {
  invalid_name: NAME_REFUSALS.invalid_name,
  name_taken: { code: 'name_taken', error: 'Another client holds that name.' },
};

const SILENCE_REFUSALS: Record<Exclude<SetSilence['kind'], 'set'>, Refusal> = {
  invalid_end: SILENCE_END,
  not_found: NO_SYSTEM,
  not_paired: NOT_PAIRED,
};

const NO_STORE = { 'cache-control': 'no-store' };

const ok = (body: Record<string, unknown>) => Response.json(body, { headers: NO_STORE });

const refuse = ({ code, error, fields }: Refusal, headers: Record<string, string> = {}) =>
  Response.json(
    { code, error, ...fields },
    { headers: { ...NO_STORE, ...headers }, status: STATUS[code] },
  );

type Done = { change: ChangeRecord | null; fields?: Record<string, unknown> };

// What a change came to: its record and its own fields, or why the Hub made
// none. `finish` is what is left once the transaction is committed and no lock
// is held: a change made outside the database, which is only recorded as an
// attempt until then, or taking up a stored setting.
type Outcome =
  | { finish: (sql: SQL) => Promise<Done>; kind: 'unfinished' }
  | (Done & { kind: 'done' })
  | { kind: 'refused'; refusal: Refusal };

// The settings the running Hub uses, by area.
export type RunningAreas = {
  delivery: RunningSettingsOf<DeliverySettings>;
  limits: RunningSettingsOf<ConditionLimits>;
  prices: RunningSettingsOf<PriceSettings>;
  retention: RunningSettingsOf<RetentionWindows>;
};

type Run = (
  tx: SQL,
  context: RunningAreas & {
    actor: OperatorCaller;
    // The same caller with its grants, for a change whose grant depends on what is stored.
    caller: Caller;
    // The Hub's clock in epoch milliseconds, for work that outlasts the answer.
    clock: () => number;
    id: string;
    // Why the caller may not make this change any more. It holds the caller until the
    // transaction it is given ends.
    mayStill: (tx: SQL) => Promise<{ denied: string } | undefined>;
    now: number;
    openDelivery: OpenDelivery;
    // Runs a purge once the change's transaction has committed.
    purge: (run: PurgeRun) => void;
  },
) => Promise<Outcome>;

type Purges = ReturnType<typeof purgeRunner>;
type PurgeRun = Parameters<Parameters<Parameters<Purges['begin']>[0]>[1]>[0];

// What the Hub can send with the delivery settings it uses.
type OpenDelivery = (settings: DeliverySettings) => Promise<OpenedDelivery>;

// A change that a request's body asks for. A client needs every grant in `needs` for it,
// if the body alone says which.
type Asked = { needs?: readonly ClientGrant[]; run: Run };

type Operation = {
  // The one grant that lets a client make this change, or null for a change
  // only an approved device makes. Where it depends on what the change does, any of
  // these lets the client ask, and `Asked` or `run` decides.
  grant: ClientGrant | null | readonly ClientGrant[];
  // Taken in the change's transaction before the caller is held, so a wait
  // for it never keeps a revocation of the caller waiting.
  lock: (tx: SQL) => Promise<void>;
  method: 'DELETE' | 'POST' | 'PUT';
  name: OperationName;
  // Whether it starts a purge, which runs alone.
  purges?: true;
  // The path below the base path. A captured `id` reaches `run`: an identifier,
  // or a System's name.
  path: RegExp;
  // The change a request's body asks for, or undefined for a body it does not take.
  read: (request: Request) => Promise<Asked | undefined>;
};

const done = (change: ChangeRecord | null, fields?: Record<string, unknown>): Outcome =>
  fields === undefined ? { change, kind: 'done' } : { change, fields, kind: 'done' };

const refused = (refusal: Refusal): Outcome => ({ kind: 'refused', refusal });

const JSON_TYPE = /^application\/json\s*(?:;|$)/iu;

// The body as `schema` takes it, or undefined for any other. The type is
// checked because a page on another site can send plain text without asking.
const readInput = async <T>(request: Request, schema: z.ZodType<T>): Promise<T | undefined> => {
  if (!JSON_TYPE.test(request.headers.get('content-type') ?? '')) {
    return undefined;
  }
  const body = await readCapped(request, MAX_OPERATOR_BYTES);
  const json = body === undefined ? undefined : parseJson(body);
  return json?.kind === 'json' ? schema.safeParse(json.value).data : undefined;
};

// An operation's `read` when it takes a JSON body, or none at all.
const taking =
  <T>(
    schema: z.ZodType<T>,
    run: (input: T) => Run,
    needs: (input: T) => readonly ClientGrant[] = () => [],
  ): Operation['read'] =>
  async (request) => {
    const input = await readInput(request, schema);
    return input === undefined ? undefined : { needs: needs(input), run: run(input) };
  };

const takingNothing =
  (run: Run): Operation['read'] =>
  async (request) =>
    (await readCapped(request, MAX_OPERATOR_BYTES)) === '' ? { run } : undefined;

// The refusal that stands for a change to settings that stored nothing.
const settingsRefusal = (
  result: Exclude<DocumentChange | SettingsChange, { kind: 'stored' }>,
): Outcome => {
  switch (result.kind) {
    case 'stale': {
      return refused({ ...STALE, fields: { storedVersion: result.version } });
    }
    case 'locked': {
      const { locked, reason } = result;
      return refused({ code: 'locked', error: reason, fields: { locked } });
    }
    case 'withheld': {
      return refused({ code: result.code, error: result.reason });
    }
    default: {
      const { problems, reason } = result;
      return refused({ code: 'invalid_settings', error: reason, fields: { problems } });
    }
  }
};

// How long a preview of a deletion stands for what its reader confirms.
const REVIEW_MS = 10 * 60_000;

const NO_SHORTENING: Withheld = {
  code: 'forbidden',
  reason:
    'This client cannot shorten a retention window without the shorten_retention grant, so nothing changed.',
};
const ONLY_SHORTENING: Withheld = {
  code: 'forbidden',
  reason:
    'This client can shorten a retention window but not change one otherwise, so nothing changed. That needs the retention grant.',
};
const REVIEW_FIRST: Withheld = {
  code: 'review_required',
  reason:
    'This change deletes history, and its preview is missing, too old, or later than the Hub’s clock. Review what goes, then confirm.',
};

// Whether `caller` may shorten a retention window: a client with the grant for exactly
// that, or an approved device that reviewed at `reviewedAt` what goes.
const shorteningOf = (
  caller: Caller,
  { now, reviewedAt }: { now: number; reviewedAt?: string | undefined },
): Shortening => {
  if (caller.actor.kind !== 'device') {
    return mayPerform(caller, 'shorten_retention') ? 'allowed' : NO_SHORTENING;
  }
  const age = reviewedAt === undefined ? Number.NaN : now - Date.parse(reviewedAt);
  return age >= 0 && age <= REVIEW_MS ? 'allowed' : REVIEW_FIRST;
};

// The grant that a client needs to purge each part of a System's history.
const PURGE_GRANTS: Record<PurgeScope, ClientGrant> = {
  monitoring: 'purge_monitoring',
  transcripts: 'purge_transcripts',
};

// Has the running Hub take up the stored `version` of an area, and answers
// whether it did.
const activate = async (
  area: RunningAreas[keyof RunningAreas],
  version: number,
): Promise<AreaState> => {
  await area.refresh();
  return { ...area.stateOf(version), version };
};

// Does that before the answer, whose fields say what came of it.
const activating = (
  change: ChangeRecord | null,
  fields: () => Promise<Record<string, unknown>>,
): Outcome => ({ finish: async () => ({ change, fields: await fields() }), kind: 'unfinished' });

// `id` as the database can look it up. Nothing has id 0, so one it cannot hold
// finds nothing.
const rowId = (id: string) => (OPERATOR_ID.test(id) ? id : '0');

// Why the Hub has no channel to send a test through.
const noTest = (opened: Exclude<OpenedDelivery, { kind: 'ready' }> | undefined): Refusal => {
  switch (opened?.kind) {
    case 'off': {
      return DELIVERY_OFF;
    }
    case 'not_set_up': {
      return NO_CHANNEL;
    }
    case 'unreadable': {
      return {
        code: 'conflict',
        error: `Nothing was sent. ${unreadableText(opened.secrets)}`,
      };
    }
    default: {
      return NO_DELIVERY_SETTINGS;
    }
  }
};

// How long a change waits for a delivery pass in progress, and then for each
// row another change holds. Together they leave the answer inside the 30
// seconds a caller waits. Past them the Hub answers `unavailable` and has
// changed nothing.
const DELIVERY_WAIT_MS = 20_000;
const ROW_WAIT_MS = 2000;

const limitRowWaits = async (tx: SQL) => {
  await tx.unsafe(`SET LOCAL lock_timeout = ${String(ROW_WAIT_MS)}`);
};

// For a change after which no message may leave as it would have before: one about a
// System, or one through the channel that was in use.
const lockBehindDelivery = async (tx: SQL) => {
  await lockDelivery(tx, DELIVERY_WAIT_MS);
  await limitRowWaits(tx);
};

const lockForDeliveryTest = async (tx: SQL) => {
  await limitRowWaits(tx);
  await lockDeliveryTest(tx);
};

const GrantListSchema = z.array(ClientGrantSchema);
// Every grant a client is to have, or only the ones to add and to remove, none in both.
const GrantEditSchema = z.union([
  z.strictObject({ grants: GrantListSchema }),
  z
    .strictObject({ added: GrantListSchema, removed: GrantListSchema })
    .refine(({ added, removed }) => !added.some((grant) => removed.includes(grant))),
]);

// Every operation a caller's credential can authorize. An operation belongs
// here once: its route, its authority, and its place in `GET /self` follow.
const OPERATIONS: readonly Operation[] = [
  {
    grant: null,
    lock: lockApprovals,
    method: 'POST',
    name: 'issue_approval_code',
    path: /^\/approval-codes$/u,
    read: taking(z.strictObject({}), () => async (tx, { actor, now }) => {
      const { change, code, expiresAt, id } = await issueApprovalCode(tx, { actor, now });
      return done(change, {
        approvalCode: {
          code: showCode(code),
          expiresAt: new Date(expiresAt).toISOString(),
          id,
        },
      });
    }),
  },
  {
    grant: null,
    lock: lockApprovals,
    method: 'DELETE',
    name: 'withdraw_approval_code',
    path: /^\/approval-codes\/(?<id>[^/]+)$/u,
    read: takingNothing(async (tx, { actor, id, now }) => {
      if (!OPERATOR_ID.test(id)) {
        return done(null);
      }
      const result = await withdrawApprovalCode(tx, { actor, id, now });
      if (result.kind === 'used') {
        return refused(USED_CODE);
      }
      return done(result.kind === 'gone' ? null : result.change);
    }),
  },
  {
    grant: null,
    lock: lockApprovals,
    method: 'PUT',
    name: 'rename_device',
    path: /^\/devices\/(?<id>[^/]+)\/name$/u,
    read: taking(z.strictObject({ name: z.string() }), ({ name }) => async (tx, context) => {
      const result = await renameDevice(tx, { ...context, id: rowId(context.id), name });
      switch (result.kind) {
        case 'renamed': {
          return done(result.change, { device: result.device });
        }
        case 'not_found': {
          return refused(NO_DEVICE);
        }
        default: {
          return refused(NAME_REFUSALS[result.kind]);
        }
      }
    }),
  },
  {
    grant: null,
    lock: lockApprovals,
    method: 'DELETE',
    name: 'revoke_device',
    path: /^\/devices\/(?<id>[^/]+)$/u,
    read: takingNothing(async (tx, { actor, id, now }) =>
      done((OPERATOR_ID.test(id) ? await revokeDevice(tx, { actor, id, now }) : undefined) ?? null),
    ),
  },
  {
    grant: null,
    lock: lockApprovals,
    method: 'POST',
    name: 'create_client',
    path: /^\/clients$/u,
    read: taking(z.strictObject({ name: z.string() }), ({ name }) => async (tx, { actor, now }) => {
      const result = await createClient(tx, { actor, name, now });
      return result.kind === 'created'
        ? done(result.change, { client: result.client, token: result.token })
        : refused(CLIENT_NAME_REFUSALS[result.kind]);
    }),
  },
  {
    grant: null,
    lock: lockApprovals,
    method: 'PUT',
    name: 'set_client_grants',
    path: /^\/clients\/(?<id>[^/]+)\/grants$/u,
    read: taking(GrantEditSchema, (edit) => async (tx, context) => {
      const set = await setClientGrants(tx, { ...context, edit, id: rowId(context.id) });
      return set === undefined ? refused(NO_CLIENT) : done(set.change, { client: set.client });
    }),
  },
  {
    grant: null,
    lock: lockApprovals,
    method: 'POST',
    name: 'replace_client_token',
    path: /^\/clients\/(?<id>[^/]+)\/token$/u,
    read: taking(z.strictObject({}), () => async (tx, context) => {
      const replaced = await replaceClientToken(tx, { ...context, id: rowId(context.id) });
      return replaced === undefined
        ? refused(NO_CLIENT)
        : done(replaced.change, { client: replaced.client, token: replaced.token });
    }),
  },
  {
    grant: null,
    lock: lockApprovals,
    method: 'DELETE',
    name: 'revoke_client',
    path: /^\/clients\/(?<id>[^/]+)$/u,
    read: takingNothing(async (tx, context) =>
      done((await revokeClient(tx, { ...context, id: rowId(context.id) })) ?? null),
    ),
  },
  {
    grant: 'silence',
    lock: lockBehindDelivery,
    method: 'PUT',
    name: 'set_silence',
    path: /^\/systems\/(?<id>[^/]+)\/silence$/u,
    read: taking(
      z.strictObject({ until: z.iso.datetime({ offset: true }) }),
      ({ until }) =>
        async (tx, { actor, id: system, now }) => {
          const result = await setSilence(tx, { actor, now, system, until: Date.parse(until) });
          return result.kind === 'set'
            ? done(result.change, { silence: result.silence })
            : refused(SILENCE_REFUSALS[result.kind]);
        },
    ),
  },
  {
    grant: 'silence',
    // Ending a silence sends nothing by itself, so it waits for no pass.
    lock: limitRowWaits,
    method: 'DELETE',
    name: 'clear_silence',
    path: /^\/silences\/(?<id>[^/]+)$/u,
    read: takingNothing(async (tx, context) =>
      done((await clearSilence(tx, { ...context, id: rowId(context.id) })) ?? null),
    ),
  },
  {
    grant: 'delivery_test',
    lock: lockForDeliveryTest,
    method: 'POST',
    name: 'test_delivery',
    path: /^\/delivery-tests$/u,
    read: taking(z.strictObject({}), () => async (tx, { actor, delivery, now, openDelivery }) => {
      const settings = delivery.inForce();
      const opened = 'value' in settings ? await openDelivery(settings.value) : undefined;
      if (opened?.kind !== 'ready') {
        return refused(noTest(opened));
      }
      const started = await startDeliveryTest(tx, { actor, now });
      return started.kind === 'busy'
        ? refused(TEST_IN_PROGRESS)
        : {
            finish: async (sql) => ({
              change: await finishDeliveryTest(sql, started.change, await sendTest(opened)),
            }),
            kind: 'unfinished',
          };
    }),
  },
  {
    grant: 'pairing_codes',
    lock: limitRowWaits,
    method: 'POST',
    name: 'issue_pairing_code',
    path: /^\/pairing-codes$/u,
    read: taking(IssuePairingCodeInputSchema, ({ system }) => async (tx, { actor, now }) => {
      const { change, code, expiresAt, id, paired } = await issueCode(tx, { actor, now, system });
      const pairingCode: PairingCodeIssued['pairingCode'] = {
        code: showCode(code),
        expiresAt: new Date(expiresAt).toISOString(),
        id,
        paired,
        system,
      };
      return done(change, { pairingCode });
    }),
  },
  {
    grant: 'pairing_codes',
    lock: limitRowWaits,
    method: 'DELETE',
    name: 'withdraw_pairing_code',
    path: /^\/pairing-codes\/(?<id>[^/]+)$/u,
    read: takingNothing(async (tx, context) => {
      const result = await withdrawCode(tx, { ...context, id: rowId(context.id) });
      if (result.kind === 'used') {
        return refused(USED_PAIRING_CODE);
      }
      return done(result.kind === 'gone' ? null : result.change);
    }),
  },
  {
    grant: 'unpair',
    lock: lockBehindDelivery,
    method: 'DELETE',
    name: 'unpair_system',
    path: /^\/pairings\/(?<id>[^/]+)$/u,
    read: takingNothing(async (tx, context) =>
      done((await endPairing(tx, { ...context, id: rowId(context.id) })) ?? null),
    ),
  },
  {
    grant: 'condition_limits',
    lock: limitRowWaits,
    method: 'PUT',
    name: 'change_condition_limits',
    path: /^\/condition-limits$/u,
    read: taking(
      ChangeConditionLimitsInputSchema,
      ({ edits, version: readVersion }) =>
        async (tx, { actor, limits, now }) => {
          const result = await changeSettings(tx, limits.area, {
            actor,
            edits,
            now,
            operation: 'change_condition_limits',
            readVersion,
            section: limits.section,
          });
          return result.kind === 'stored'
            ? activating(result.change, async () => ({
                conditionLimits: await activate(limits, result.version),
              }))
            : settingsRefusal(result);
        },
    ),
  },
  {
    grant: 'delivery_settings',
    lock: lockBehindDelivery,
    method: 'PUT',
    name: 'change_delivery_settings',
    path: /^\/delivery-settings$/u,
    read: taking(
      ChangeDeliverySettingsInputSchema,
      ({ version: readVersion, ...input }) =>
        async (tx, { actor, delivery, now }) => {
          const result = await changeSettings(tx, delivery.area, {
            actor,
            edits: deliveryEdits(input),
            now,
            operation: 'change_delivery_settings',
            readVersion,
            section: delivery.section,
          });
          return result.kind === 'stored'
            ? activating(result.change, async () => ({
                delivery: await activate(delivery, result.version),
              }))
            : settingsRefusal(result);
        },
    ),
  },
  {
    grant: 'prices',
    lock: limitRowWaits,
    method: 'PUT',
    name: 'change_prices',
    path: /^\/prices$/u,
    read: taking(
      ChangePricesInputSchema,
      ({ version: readVersion, ...input }) =>
        async (tx, { actor, now, prices }) => {
          const result = await changeSettings(tx, prices.area, {
            ...priceEdits(input),
            actor,
            now,
            operation: 'change_prices',
            readVersion,
            section: prices.section,
          });
          return result.kind === 'stored'
            ? activating(result.change, async () => ({
                prices: await activate(prices, result.version),
              }))
            : settingsRefusal(result);
        },
    ),
  },
  {
    grant: ['retention', 'shorten_retention'],
    lock: limitRowWaits,
    method: 'PUT',
    name: 'change_retention',
    path: /^\/retention$/u,
    read: taking(
      ChangeRetentionInputSchema,
      ({ edits, reviewedAt, version: readVersion }) =>
        async (tx, { actor, caller, now, retention }) => {
          const result = await changeSettings(tx, retention.area, {
            actor,
            edits: retentionEdits(edits),
            now,
            operation: 'change_retention',
            otherwise: mayPerform(caller, 'retention') ? 'allowed' : ONLY_SHORTENING,
            readVersion,
            section: retention.section,
            shortening: shorteningOf(caller, { now, reviewedAt }),
          });
          return result.kind === 'stored'
            ? activating(result.change, async () => ({
                retention: await activate(retention, result.version),
              }))
            : settingsRefusal(result);
        },
    ),
  },
  {
    grant: CLIENTS_ONLY,
    // Any document: whether it changes delivery is known only once it is planned, and
    // this lock comes first.
    lock: lockBehindDelivery,
    method: 'PUT',
    name: 'apply_configuration_document',
    path: /^\/configuration-document$/u,
    read: taking(
      ConfigurationDocumentSchema,
      (document) =>
        async (tx, { actor, caller, delivery, limits, now, prices, retention }) => {
          const manager = actor.name;
          const result = await applyDocument(
            tx,
            [
              { area: limits.area, document: documentLimits(document), section: limits.section },
              {
                area: delivery.area,
                document: documentDelivery(document),
                section: delivery.section,
              },
              { ...documentPrices(document), area: prices.area, section: prices.section },
              {
                area: retention.area,
                document: documentRetention(document),
                section: retention.section,
                shortening: shorteningOf(caller, { now }),
              },
            ],
            { actor, manager, now },
          );
          if (result.kind !== 'stored') {
            return settingsRefusal(result);
          }
          const { areas, change } = result;
          return activating(change, async () => ({
            conditions: {
              ...areas.conditions,
              ...(await activate(limits, areas.conditions.version)),
            },
            delivery: { ...areas.delivery, ...(await activate(delivery, areas.delivery.version)) },
            manager,
            prices: { ...areas.prices, ...(await activate(prices, areas.prices.version)) },
            retention: {
              ...areas.retention,
              ...(await activate(retention, areas.retention.version)),
            },
          }));
        },
    ),
  },
  {
    grant: null,
    lock: limitRowWaits,
    method: 'POST',
    name: 'release_setting',
    path: /^\/setting-releases$/u,
    read: taking(
      ReleaseSettingInputSchema,
      ({ area: name, field, system, version: readVersion }) =>
        async (tx, { actor, delivery, limits, now, prices, retention }) => {
          const running = { conditions: limits, delivery, prices, retention }[name];
          const result = await releaseSetting(tx, running.area, {
            actor,
            field,
            now,
            readVersion,
            system,
          });
          return result.kind === 'stored'
            ? activating(result.change, async () => ({
                [name]: await activate(running, result.version),
              }))
            : settingsRefusal(result);
        },
    ),
  },
  {
    grant: Object.values(PURGE_GRANTS),
    lock: limitRowWaits,
    method: 'POST',
    name: 'purge_system',
    path: /^\/system-purges$/u,
    purges: true,
    read: taking(
      PurgeSystemInputSchema,
      ({ review, ...input }) =>
        async (tx, { actor, clock, mayStill, now, purge }) => {
          if (review === undefined) {
            return refused(REVIEW_PURGE);
          }
          const reviewed = { ...input, review };
          const started = await startPurge(tx, { ...reviewed, actor, now });
          switch (started.kind) {
            case 'started': {
              purge({ change: started.change, clock, mayStill, purge: reviewed });
              return done(started.change);
            }
            case 'nothing':
            case 'transcripts_only': {
              return done(null);
            }
            default: {
              return refused(PURGE_REFUSALS[started.kind]);
            }
          }
        },
      ({ scope }) => scope.map((part) => PURGE_GRANTS[part]),
    ),
  },
];

// Whether `caller` may ask for `operation`.
const mayAsk = (caller: Caller, { grant }: Operation): boolean =>
  grant === null || typeof grant === 'string'
    ? mayPerform(caller, grant)
    : grant.some((each) => mayPerform(caller, each));

// Why `caller` may not make a change, or undefined when it may. `needs` are the grants
// that the request's body asks for, once it is read.
const denial = (
  caller: Caller | undefined,
  operation: Operation,
  needs: readonly ClientGrant[] = [],
): Refusal | undefined => {
  if (caller === undefined) {
    return UNAUTHORIZED;
  }
  if (!mayAsk(caller, operation)) {
    return caller.actor.kind === 'device' ? FORBIDDEN_TO_DEVICES : FORBIDDEN;
  }
  const lacked = lackedBy(caller, needs);
  return lacked === undefined
    ? undefined
    : {
        code: 'forbidden',
        error: `This client cannot make that change without the ${lacked} grant.`,
      };
};

// The caller `token` names, held until `tx` ends: an approved device or a
// client, never a Collector.
const holdCaller = async (tx: SQL, token: string): Promise<Caller | undefined> => {
  const device = await holdDeviceForToken(tx, token);
  return device === undefined ? holdClientForToken(tx, token) : { actor: device, grants: [] };
};

// Failed redemptions the Hub allows in any rolling minute, across every
// browser, as for Pairing codes and counted apart from them.
const FAILURES_PER_MINUTE = 10;

const RedemptionSchema = z.strictObject({ code: z.string(), name: z.string() });

// Whether a path is the operator API's to answer.
export const isOperatorPath = (pathname: string) =>
  pathname === OPERATOR_PATH || pathname.startsWith(`${OPERATOR_PATH}/`);

export type OperatorDependencies = RunningAreas & {
  // A monotonic clock in milliseconds, for the failure cap.
  elapsed: () => number;
  // The Hub's clock in epoch milliseconds.
  now: () => number;
  onError: (error: unknown) => void;
  onWarn: (message: string) => void;
  openDelivery: OpenDelivery;
  purges: Purges;
  sql: SQL;
};

export const createOperator = ({
  delivery,
  elapsed,
  limits,
  now,
  onError,
  onWarn,
  openDelivery,
  prices,
  purges,
  retention,
  sql,
}: OperatorDependencies) => {
  const failures = failureCap({
    clock: elapsed,
    limit: FAILURES_PER_MINUTE,
    windowMs: 60_000,
  });
  // Whether the pause in force has been logged.
  let pauseLogged = false;

  // The caller a request's credential names, noting that it used the API.
  // Devices and clients have ids of their own, so each notes its use apart.
  const callerOf = async (token: string | undefined): Promise<Caller | undefined> => {
    if (token === undefined) {
      return undefined;
    }
    const device = await deviceForToken(sql, token);
    if (device !== undefined) {
      await noteDeviceUse(sql, { id: device.id, now: now() });
      return { actor: device, grants: [] };
    }
    const client = await clientForToken(sql, token);
    if (client !== undefined) {
      await noteClientUse(sql, { id: client.actor.id, now: now() });
    }
    return client;
  };

  // `GET /self`: who the request's credential names and what it may do. No
  // credential is a reader; one the Hub does not know is refused, which tells a
  // revoked device from a browser that was never approved.
  const self = async (request: Request) => {
    const caller = await callerOf(bearerToken(request));
    if (caller === undefined && request.headers.has('authorization')) {
      return refuse(UNAUTHORIZED);
    }
    const answer: OperatorSelf = {
      caller: caller?.actor ?? null,
      operations:
        caller === undefined
          ? []
          : OPERATIONS.filter((operation) => mayAsk(caller, operation)).map(({ name }) => name),
    };
    return ok(answer);
  };

  // Makes the change `operation` asks for. The caller is checked once before
  // the body is read, and again in the change's own transaction, which holds
  // it: a caller that was revoked or lost its grant in between changes nothing.
  const change = async (request: Request, operation: Operation, id: string) => {
    const token = bearerToken(request);
    const caller = await callerOf(token);
    const denied = denial(caller, operation);
    if (denied !== undefined || caller === undefined || token === undefined) {
      return deny(caller?.actor, operation.name, denied ?? UNAUTHORIZED);
    }
    const asked = await operation.read(request);
    if (asked === undefined) {
      return refuse(INVALID_REQUEST);
    }
    const { needs, run } = asked;
    const lacking = denial(caller, operation, needs);
    if (lacking !== undefined) {
      return deny(caller.actor, operation.name, lacking);
    }
    const work = async (tx: SQL, purge: (run: PurgeRun) => void): Promise<Outcome> => {
      await operation.lock(tx);
      const held = await holdCaller(tx, token);
      const late = denial(held, operation, needs);
      return held === undefined || late !== undefined
        ? refused(late ?? UNAUTHORIZED)
        : run(tx, {
            actor: held.actor,
            caller: held,
            clock: now,
            delivery,
            id,
            limits,
            mayStill: async (later) => {
              const still = denial(await holdCaller(later, token), operation, needs);
              return still === undefined ? undefined : { denied: LOST_AUTHORITY };
            },
            now: now(),
            openDelivery,
            prices,
            purge,
            retention,
          });
    };
    const outcome =
      operation.purges === true
        ? ((await purges.begin(work)) ?? refused(PURGE_RUNNING))
        : await sql.begin((tx) => work(tx, () => {}));
    if (outcome.kind === 'refused') {
      return deny(caller.actor, operation.name, outcome.refusal);
    }
    const { change: made, fields } =
      outcome.kind === 'unfinished' ? await outcome.finish(sql) : outcome;
    return ok({ change: made, ...fields });
  };

  // The answer to a refused change. Only a known caller's want of authority
  // is recorded.
  const deny = async (
    actor: OperatorCaller | undefined,
    operation: OperationName,
    refusal: Refusal,
  ) => {
    if (actor !== undefined && refusal.code === 'forbidden') {
      await recordRefusal(sql, { actor, now: now(), operation, reason: refusal.error });
    }
    return refuse(refusal);
  };

  // `POST /devices`: redeems an approval code, which is its own authority, so
  // a credential is ignored. Only a wrong code counts as a failure: not a
  // request of another shape, a bad name with a good code, or an outage.
  const redeem = async (request: Request) => {
    const input = await readInput(request, RedemptionSchema);
    if (input === undefined) {
      return refuse(INVALID_REQUEST);
    }
    const slot = failures.begin();
    if (slot.kind === 'refused') {
      return refuse(PAUSED, { 'retry-after': String(Math.ceil(slot.retryAfterMs / 1000)) });
    }
    pauseLogged = false;
    const result = await sql
      .begin(async (tx) => {
        await lockApprovals(tx);
        return redeemApprovalCode(tx, { ...input, now: now() });
      })
      .catch((error: unknown) => {
        slot.succeeded();
        throw error;
      });
    if (result.kind === 'invalid_code') {
      if (failures.full() && !pauseLogged) {
        pauseLogged = true;
        onWarn(
          `Paused approval of browsers: ${String(FAILURES_PER_MINUTE)} approval codes failed within a minute.`,
        );
      }
      return refuse(INVALID_CODE);
    }
    slot.succeeded();
    return result.kind === 'approved'
      ? ok({ change: result.change, device: result.device, token: result.token })
      : refuse(NAME_REFUSALS[result.kind]);
  };

  // `GET /retention-preview`: what two windows would delete. A read, so it needs no
  // credential.
  const preview = async (request: Request) => {
    const given = [...new URL(request.url).searchParams].map(
      ([name, value]) => [name, /^\d{1,5}$/u.test(value) ? Number(value) : value] as const,
    );
    const { data: windows } = RetentionPreviewQuerySchema.safeParse(Object.fromEntries(given));
    return windows === undefined
      ? refuse(INVALID_REQUEST)
      : ok(await previewRetention(sql, { now: now(), windows }));
  };

  // `GET /system-purge-preview`: what a purge would delete. A read too.
  const purgePreview = async (request: Request) => {
    const { data } = SystemPurgePreviewQuerySchema.safeParse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    return data === undefined
      ? refuse(INVALID_REQUEST)
      : ok(await previewPurge(sql, { now: now(), system: data.system }));
  };

  const route = async (request: Request, path: string) => {
    if (path === '/system-purge-preview' && request.method === 'GET') {
      return purgePreview(request);
    }
    if (path === '/retention-preview' && request.method === 'GET') {
      return preview(request);
    }
    if (path === '/self' && request.method === 'GET') {
      return self(request);
    }
    if (path === '/devices' && request.method === 'POST') {
      return redeem(request);
    }
    for (const operation of OPERATIONS) {
      const match = operation.method === request.method ? operation.path.exec(path) : null;
      if (match !== null) {
        return change(request, operation, match.groups?.id ?? '');
      }
    }
    return refuse(UNKNOWN_OPERATION);
  };

  // The answer to any request at or below the operator path.
  return async (request: Request): Promise<Response> => {
    try {
      return await route(request, new URL(request.url).pathname.slice(OPERATOR_PATH.length));
    } catch (error) {
      onError(error);
      return refuse(error instanceof SecretKeyError ? NO_KEY : UNAVAILABLE);
    }
  };
};
