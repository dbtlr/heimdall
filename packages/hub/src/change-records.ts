import type { ChangeRecord, OperatorCaller } from '@heimdall/schema';
import type { SQL } from 'bun';

import { storableJson } from './storable.ts';

// Who makes a change: the local CLI, or the caller a credential names.
export type Actor = OperatorCaller | { id: null; kind: 'cli'; name: null };

export const CLI_ACTOR: Actor = { id: null, kind: 'cli', name: null };

// Every operation a change record can name.
export type OperationName =
  | 'approve_device'
  | 'clear_silence'
  | 'create_client'
  | 'issue_approval_code'
  | 'rename_device'
  | 'replace_client_token'
  | 'revoke_client'
  | 'revoke_device'
  | 'set_client_grants'
  | 'set_silence'
  | 'withdraw_approval_code';

type Change = {
  actor: Actor;
  // The operation's own settings, never a credential.
  detail?: Record<string, unknown>;
  now: number;
  operation: OperationName;
  target: { id: string | null; kind: string; name: string | null };
};

// Records an applied change at `now` (epoch milliseconds). `tx` is the
// change's own transaction, so neither exists without the other.
export const recordChange = async (
  tx: SQL,
  { actor, detail, now, operation, target }: Change,
): Promise<ChangeRecord> => {
  const at = new Date(now);
  const [row]: { id: string }[] = await tx`
    INSERT INTO change_records (at, last_at, actor_kind, actor_id, actor_name, operation,
      target_kind, target_id, target_name, detail, outcome)
    VALUES (${at}, ${at}, ${actor.kind}, ${actor.id}, ${actor.name}, ${operation},
      ${target.kind}, ${target.id}, ${target.name},
      ${detail === undefined ? null : storableJson(detail)}::text::jsonb, 'applied')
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
    outcome: 'applied',
    reason: null,
    target,
  };
};

// Counts a refusal of `actor` for want of authority at `now`: one record for
// each caller, operation, and UTC day, so a caller that keeps trying cannot
// fill the table. It says nothing of the target, which the Hub never checked.
export const recordRefusal = async (
  sql: SQL,
  {
    actor,
    now,
    operation,
    reason,
  }: { actor: OperatorCaller; now: number; operation: OperationName; reason: string },
): Promise<void> => {
  const at = new Date(now);
  await sql`
    INSERT INTO change_records (at, last_at, actor_kind, actor_id, actor_name, operation,
      outcome, reason, refused_on)
    VALUES (${at}, ${at}, ${actor.kind}, ${actor.id}, ${actor.name}, ${operation},
      'refused', ${reason}, ${at.toISOString().slice(0, 10)}::date)
    ON CONFLICT (actor_kind, actor_id, operation, refused_on) WHERE refused_on IS NOT NULL
    DO UPDATE SET count = change_records.count + 1,
      last_at = greatest(change_records.last_at, excluded.last_at)
  `;
};
