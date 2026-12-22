import { MAX_OPERATOR_BYTES, OPERATOR_PATH } from '@heimdall/schema';
import type {
  ChangeRecord,
  OperatorCaller,
  OperatorErrorCode,
  OperatorSelf,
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
import { recordRefusal } from './change-records.ts';
import type { OperationName } from './change-records.ts';
import { failureCap } from './failure-cap.ts';
import { showCode } from './pairing.ts';
import { bearerToken, parseJson } from './request.ts';

// The operator API: who may change Hub state, decided here alone
// (docs/reference/http.md#operator-api).

type Refusal = { code: OperatorErrorCode; error: string };

const STATUS: Record<OperatorErrorCode, number> = {
  conflict: 409,
  cross_origin: 403,
  forbidden: 403,
  hub_unreachable: 502,
  invalid_code: 400,
  invalid_name: 400,
  invalid_request: 400,
  name_taken: 409,
  not_found: 404,
  too_many_failed_codes: 429,
  unauthorized: 401,
  unavailable: 503,
  unknown_operation: 404,
};

const FORBIDDEN: Refusal = { code: 'forbidden', error: 'This caller cannot make that change.' };
const INVALID_CODE: Refusal = { code: 'invalid_code', error: 'Invalid or expired approval code.' };
const INVALID_REQUEST: Refusal = {
  code: 'invalid_request',
  error: 'The request is not one this operation takes.',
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
const NAME_REFUSALS: Record<'invalid_name' | 'name_taken', Refusal> = {
  invalid_name: {
    code: 'invalid_name',
    error: 'Give a name of 1 to 40 characters without control characters.',
  },
  name_taken: { code: 'name_taken', error: 'Another approved device holds that name.' },
};

const NO_STORE = { 'cache-control': 'no-store' };

const ok = (body: Record<string, unknown>) => Response.json(body, { headers: NO_STORE });

const refuse = ({ code, error }: Refusal, headers: Record<string, string> = {}) =>
  Response.json({ code, error }, { headers: { ...NO_STORE, ...headers }, status: STATUS[code] });

// What a change came to: its record and its own fields, or why the Hub made none.
type Outcome =
  | { change: ChangeRecord | null; fields?: Record<string, unknown>; kind: 'done' }
  | { kind: 'refused'; refusal: Refusal };

type Run = (
  tx: SQL,
  context: { actor: OperatorCaller; id: string; now: number },
) => Promise<Outcome>;

type Operation = {
  // Taken in the change's transaction before the caller is held, so a wait
  // for it never keeps a revocation of the caller waiting.
  lock: (tx: SQL) => Promise<void>;
  method: 'DELETE' | 'POST' | 'PUT';
  name: OperationName;
  // The path below the base path. A captured `id` reaches `run`.
  path: RegExp;
  // The change a request's body asks for, or undefined for a body it does not take.
  read: (request: Request) => Promise<Run | undefined>;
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
  <T>(schema: z.ZodType<T>, run: (input: T) => Run): Operation['read'] =>
  async (request) => {
    const input = await readInput(request, schema);
    return input === undefined ? undefined : run(input);
  };

const takingNothing =
  (run: Run): Operation['read'] =>
  async (request) =>
    (await readCapped(request, MAX_OPERATOR_BYTES)) === '' ? run : undefined;

// The identifiers the database gives: one past its range names nothing.
const ROW_ID = /^[1-9]\d{0,17}$/u;

// Every operation a caller's credential can authorize. An operation belongs
// here once: its route, its authority, and its place in `GET /self` follow.
const OPERATIONS: readonly Operation[] = [
  {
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
    lock: lockApprovals,
    method: 'DELETE',
    name: 'withdraw_approval_code',
    path: /^\/approval-codes\/(?<id>[^/]+)$/u,
    read: takingNothing(async (tx, { actor, id, now }) => {
      if (!ROW_ID.test(id)) {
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
    lock: lockApprovals,
    method: 'PUT',
    name: 'rename_device',
    path: /^\/devices\/(?<id>[^/]+)\/name$/u,
    read: taking(z.strictObject({ name: z.string() }), ({ name }) => async (tx, context) => {
      // No device has id 0, so an id the database cannot hold finds none.
      const id = ROW_ID.test(context.id) ? context.id : '0';
      const result = await renameDevice(tx, { ...context, id, name });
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
    lock: lockApprovals,
    method: 'DELETE',
    name: 'revoke_device',
    path: /^\/devices\/(?<id>[^/]+)$/u,
    read: takingNothing(async (tx, { actor, id, now }) =>
      done((ROW_ID.test(id) ? await revokeDevice(tx, { actor, id, now }) : undefined) ?? null),
    ),
  },
];

// Whether `caller` may make a change: an approved device, every one there is;
// a client, none.
const mayPerform = (caller: OperatorCaller, _operation: OperationName): boolean =>
  caller.kind === 'device';

// Why `caller` may not make a change, or undefined when it may.
const denial = (
  caller: OperatorCaller | undefined,
  operation: OperationName,
): Refusal | undefined => {
  if (caller === undefined) {
    return UNAUTHORIZED;
  }
  return mayPerform(caller, operation) ? undefined : FORBIDDEN;
};

// Failed redemptions the Hub allows in any rolling minute, across every
// browser, as for Pairing codes and counted apart from them.
const FAILURES_PER_MINUTE = 10;

const RedemptionSchema = z.strictObject({ code: z.string(), name: z.string() });

// Whether a path is the operator API's to answer.
export const isOperatorPath = (pathname: string) =>
  pathname === OPERATOR_PATH || pathname.startsWith(`${OPERATOR_PATH}/`);

export type OperatorDependencies = {
  // A monotonic clock in milliseconds, for the failure cap.
  elapsed: () => number;
  // The Hub's clock in epoch milliseconds.
  now: () => number;
  onError: (error: unknown) => void;
  onWarn: (message: string) => void;
  sql: SQL;
};

export const createOperator = ({ elapsed, now, onError, onWarn, sql }: OperatorDependencies) => {
  const failures = failureCap({
    clock: elapsed,
    limit: FAILURES_PER_MINUTE,
    windowMs: 60_000,
  });
  // Whether the pause in force has been logged.
  let pauseLogged = false;

  // The caller a request's credential names, noting that it used the API.
  const callerOf = async (token: string | undefined) => {
    const caller = token === undefined ? undefined : await deviceForToken(sql, token);
    if (caller !== undefined) {
      await noteDeviceUse(sql, { id: caller.id, now: now() });
    }
    return caller;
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
      caller: caller ?? null,
      operations:
        caller === undefined
          ? []
          : OPERATIONS.map(({ name }) => name).filter((name) => mayPerform(caller, name)),
    };
    return ok(answer);
  };

  // Makes the change `operation` asks for. The caller is checked once before
  // the body is read, and again in the change's own transaction, which holds
  // it: a caller revoked in between changes nothing.
  const change = async (request: Request, operation: Operation, id: string) => {
    const token = bearerToken(request);
    const caller = await callerOf(token);
    const denied = denial(caller, operation.name);
    if (denied !== undefined || caller === undefined || token === undefined) {
      return deny(caller, operation.name, denied ?? UNAUTHORIZED);
    }
    const run = await operation.read(request);
    if (run === undefined) {
      return refuse(INVALID_REQUEST);
    }
    const outcome = await sql.begin(async (tx): Promise<Outcome> => {
      await operation.lock(tx);
      const actor = await holdDeviceForToken(tx, token);
      const late = denial(actor, operation.name);
      return actor === undefined || late !== undefined
        ? refused(late ?? UNAUTHORIZED)
        : run(tx, { actor, id, now: now() });
    });
    return outcome.kind === 'refused'
      ? deny(caller, operation.name, outcome.refusal)
      : ok({ change: outcome.change, ...outcome.fields });
  };

  // The answer to a refused change. Only a known caller's want of authority
  // is recorded.
  const deny = async (
    caller: OperatorCaller | undefined,
    operation: OperationName,
    refusal: Refusal,
  ) => {
    if (caller !== undefined && refusal.code === 'forbidden') {
      await recordRefusal(sql, { actor: caller, now: now(), operation, reason: refusal.error });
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

  const route = async (request: Request, path: string) => {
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
      return refuse(UNAVAILABLE);
    }
  };
};
