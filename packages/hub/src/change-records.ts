import type { ChangeRecord, OperatorCaller } from '@heimdall/schema';
import type { SQL } from 'bun';

import { storableJson } from './storable.ts';

// Who makes a change: the local CLI, or the caller a credential names.
export type Actor = OperatorCaller | { id: null; kind: 'cli'; name: null };

export const CLI_ACTOR: Actor = { id: null, kind: 'cli', name: null };

// Every operation a change record can name.
export type OperationName =
  | 'apply_configuration_document'
  | 'approve_device'
  | 'change_condition_limits'
  | 'change_delivery_settings'
  | 'change_prices'
  | 'change_retention'
  | 'clear_silence'
  | 'create_client'
  | 'issue_approval_code'
  | 'issue_pairing_code'
  | 'purge_system'
  | 'release_setting'
  | 'rename_device'
  | 'replace_client_token'
  | 'revoke_client'
  | 'revoke_device'
  | 'set_client_grants'
  | 'set_silence'
  | 'test_delivery'
  | 'unpair_system'
  | 'withdraw_approval_code'
  | 'withdraw_pairing_code';

type Change = {
  actor: Actor;
  // The operation's own settings, never a credential.
  detail?: Record<string, unknown>;
  now: number;
  operation: OperationName;
  target: { id: string | null; kind: string; name: string | null };
};

type Result = Pick<ChangeRecord, 'reason'> & {
  outcome: Exclude<ChangeRecord['outcome'], 'refused'>;
};

const insertRecord = async (
  tx: SQL,
  { actor, detail, now, operation, target }: Change,
  { outcome, reason }: Result,
): Promise<ChangeRecord> => {
  const at = new Date(now);
  const [row]: { id: string }[] = await tx`
    INSERT INTO change_records (at, last_at, actor_kind, actor_id, actor_name, operation,
      target_kind, target_id, target_name, detail, outcome, reason)
    VALUES (${at}, ${at}, ${actor.kind}, ${actor.id}, ${actor.name}, ${operation},
      ${target.kind}, ${target.id}, ${target.name},
      ${detail === undefined ? null : storableJson(detail)}::text::jsonb, ${outcome}, ${reason})
    RETURNING id::text
  `;
  if (row === undefined) {
    throw new Error('The change record was not stored.');
  }
  return {
    actor: { id: actor.id, kind: actor.kind, name: actor.name },
    at: at.toISOString(),
    count: 1,
    detail: detail ?? null,
    id: row.id,
    lastAt: at.toISOString(),
    operation,
    outcome,
    reason,
    target,
  };
};

// Records an applied change at `now` (epoch milliseconds). `tx` is the
// change's own transaction, so neither exists without the other.
export const recordChange = (tx: SQL, change: Change): Promise<ChangeRecord> =>
  insertRecord(tx, change, { outcome: 'applied', reason: null });

// Records a change about to be made outside the database as `unknown`, which
// stays true if its result never comes. `tx` must commit before the change is made.
export const recordAttempt = (
  tx: SQL,
  { reason, ...change }: Change & { reason: string },
): Promise<ChangeRecord> => insertRecord(tx, change, { outcome: 'unknown', reason });

// Replaces the `unknown` of `attempt` with what came of it. One that already has a
// result keeps it, and this throws.
export const settleAttempt = async (
  sql: SQL,
  attempt: ChangeRecord,
  { outcome, reason }: Result,
): Promise<ChangeRecord> => {
  const settled: unknown[] = await sql`
    UPDATE change_records SET outcome = ${outcome}, reason = ${reason}
    WHERE id = ${attempt.id}::bigint AND outcome = 'unknown' RETURNING 1
  `;
  if (settled.length === 0) {
    throw new Error(`The change record ${attempt.id} already has a result.`);
  }
  return { ...attempt, outcome, reason };
};

// Counts a refusal of `actor` at `now`, for want of authority or, with
// `detail`, of a change that would not be valid: one record for each caller,
// operation, and UTC day, so a caller that keeps trying cannot fill the table.
// The record gives the reason and detail of the latest. Without authority it
// says nothing of the target, which the Hub never checked. The local CLI has no
// identifier, so each of its refusals has its own record.
export const recordRefusal = async (
  sql: SQL,
  {
    actor,
    detail,
    now,
    operation,
    reason,
  }: {
    actor: Actor;
    detail?: Record<string, unknown>;
    now: number;
    operation: OperationName;
    reason: string;
  },
): Promise<void> => {
  const at = new Date(now);
  await sql`
    INSERT INTO change_records (at, last_at, actor_kind, actor_id, actor_name, operation,
      detail, outcome, reason, refused_on)
    VALUES (${at}, ${at}, ${actor.kind}, ${actor.id}, ${actor.name}, ${operation},
      ${detail === undefined ? null : storableJson(detail)}::text::jsonb,
      'refused', ${reason}, ${at.toISOString().slice(0, 10)}::date)
    ON CONFLICT (actor_kind, actor_id, operation, refused_on) WHERE refused_on IS NOT NULL
    DO UPDATE SET count = change_records.count + 1, detail = excluded.detail,
      last_at = greatest(change_records.last_at, excluded.last_at), reason = excluded.reason
  `;
};
