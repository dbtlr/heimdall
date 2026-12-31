import { MAX_DURATION_MS } from '@heimdall/schema';
import type { ChangeRecord, OperatorSilence, SilenceSetter } from '@heimdall/schema';
import type { SQL } from 'bun';

import { recordChange } from './change-records.ts';
import type { Actor } from './change-records.ts';
import { DELIVERY_LOCK } from './delivery.ts';

// Silences: each holds one System's alert delivery until it ends. The CLI and
// the operator API share these functions. Each that changes one takes the
// change's transaction and records the change in it.

// Every transaction that changes who may change what, a pairing, a silence, or a
// Hub setting
// takes its locks in this order and skips those it does not need, so a
// silence, an unpairing, a delivery pass, and a revocation never wait for each
// other in a ring:
// 1. The delivery lock, which a delivery pass holds while it sends.
// 2. The approvals lock (`lockApprovals`), or the delivery test lock
//    (`lockDeliveryTest`). Nothing takes both.
// 3. The caller's row, then other devices' and clients' rows.
// 4. The System's row in `pairing_codes`, then in `paired_systems`. Clearing
//    away other Systems' expired codes comes last and waits for none of them. A
//    revocation, a new token for a client, and the loss of its grant to issue codes take
//    the row of every System whose waiting code the changed device or client issued, in
//    no order: two of them never meet there, because each holds the approvals lock.
// 5. The System's row in `silences`.
// 6. The System's open rows in `deliveries`.
// 7. The area's row in `hub_settings_areas`, then its rows in `hub_settings`.
// A purge takes 4 first and 3 only at its end, so that it never keeps a revocation
// waiting for as long as it runs. Nothing that holds 3 waits for the System of a purge
// for longer than the row waits of the operator API.

// Waits up to `waitMs` for a delivery pass in progress, then keeps new ones
// from starting until `tx` ends. The wait can outlast the pool's statement
// timeout: a pass makes two sends of up to 10 s each, behind queries that may
// wait on a lock. Later statements keep `waitMs` as their timeout.
export const lockDelivery = async (tx: SQL, waitMs: number): Promise<void> => {
  await tx.unsafe(`SET LOCAL statement_timeout = ${String(waitMs)}`);
  await tx`SELECT pg_advisory_xact_lock(hashtext(${DELIVERY_LOCK}))`;
};

type SilenceRow = {
  created_at: Date;
  id: string;
  setter_id: string | null;
  setter_kind: Exclude<SilenceSetter['kind'], 'unknown'> | null;
  setter_name: string | null;
  until: Date;
};

const silenceOf = (system: string, row: SilenceRow): OperatorSilence => ({
  id: row.id,
  setAt: row.created_at.toISOString(),
  setBy: { id: row.setter_id, kind: row.setter_kind ?? 'unknown', name: row.setter_name },
  system,
  until: row.until.toISOString(),
});

export type SetSilence =
  | { change: ChangeRecord | null; kind: 'set'; silence: OperatorSilence }
  | { kind: 'invalid_end' }
  | { kind: 'not_found' }
  | { kind: 'not_paired' };

// Holds delivery for `system` until `until` (epoch milliseconds), replacing any
// silence it has. The replacement gets its own id, so clearing the old one
// never touches it. The end an active silence already has changes nothing, so
// `change` is null. The end must follow `now` by at most 365 days. `tx` already
// holds `lockDelivery`: a pass reads the silences before it sends, so once this
// commits no pass can send for the System.
export const setSilence = async (
  tx: SQL,
  { actor, now, system, until }: { actor: Actor; now: number; system: string; until: number },
): Promise<SetSilence> => {
  // Written so that an end that is not a number fails it too.
  const inRange = until > now && until - now <= MAX_DURATION_MS;
  if (!inRange) {
    return { kind: 'invalid_end' };
  }
  // Held, so an unpairing waits and then ends this silence with the pairing.
  const paired: unknown[] =
    await tx`SELECT 1 FROM paired_systems WHERE system = ${system} FOR KEY SHARE`;
  if (paired.length === 0) {
    const [row]: { known: boolean }[] = await tx`
      SELECT EXISTS (SELECT 1 FROM systems WHERE name = ${system}) OR EXISTS (
        SELECT 1 FROM pairing_codes WHERE system = ${system} AND expires_at > ${new Date(now)}
      ) AS known
    `;
    return { kind: row?.known === true ? 'not_paired' : 'not_found' };
  }
  const [held]: SilenceRow[] = await tx`
    SELECT s.id::text, s.until, s.created_at, s.setter_kind, s.setter_id::text,
      coalesce(d.name, s.setter_name) AS setter_name
    FROM silences s
    LEFT JOIN approved_devices d ON s.setter_kind = 'device' AND d.id = s.setter_id
    WHERE s.system = ${system} AND s.until > ${new Date(now)}
    FOR UPDATE OF s
  `;
  if (held?.until.getTime() === until) {
    return { change: null, kind: 'set', silence: silenceOf(system, held) };
  }
  const [row]: SilenceRow[] = await tx`
    INSERT INTO silences (system, until, created_at, setter_kind, setter_id, setter_name)
    VALUES (${system}, ${new Date(until)}, ${new Date(now)}, ${actor.kind}, ${actor.id}::bigint,
      ${actor.name})
    ON CONFLICT (system) DO UPDATE SET
      id = DEFAULT, until = excluded.until, created_at = excluded.created_at,
      setter_kind = excluded.setter_kind, setter_id = excluded.setter_id,
      setter_name = excluded.setter_name
    RETURNING id::text, until, created_at, setter_kind, setter_id::text, setter_name
  `;
  if (row === undefined) {
    throw new Error('The silence was not stored.');
  }
  const silence = silenceOf(system, row);
  const change = await recordChange(tx, {
    actor,
    detail: {
      replaced: held === undefined ? null : { id: held.id, until: held.until.toISOString() },
      until: silence.until,
    },
    now,
    operation: 'set_silence',
    target: { id: silence.id, kind: 'silence', name: system },
  });
  return { change, kind: 'set', silence };
};

// Ends the silence `id`, so the next delivery pass sends what is true then.
// Undefined when it already ended, was replaced or cleared, or never was: an
// ended silence holds nothing and is not cleared.
export const clearSilence = async (
  tx: SQL,
  { actor, id, now }: { actor: Actor; id: string; now: number },
): Promise<ChangeRecord | undefined> => {
  const [cleared]: { system: string; until: Date }[] = await tx`
    DELETE FROM silences WHERE id = ${id}::bigint AND until > ${new Date(now)}
    RETURNING system, until
  `;
  return cleared === undefined
    ? undefined
    : recordChange(tx, {
        actor,
        detail: { until: cleared.until.toISOString() },
        now,
        operation: 'clear_silence',
        target: { id, kind: 'silence', name: cleared.system },
      });
};

// Ends the silence of a System whose pairing is ending, and answers it if it
// still held delivery at `now`. The unpairing records it, so this leaves no
// record. `tx` holds the System's row in `paired_systems`.
export const endSilence = async (
  tx: SQL,
  system: string,
  now: number,
): Promise<{ id: string; until: Date } | undefined> => {
  const [ended]: { id: string; until: Date }[] = await tx`
    DELETE FROM silences WHERE system = ${system} RETURNING id::text, until
  `;
  return ended !== undefined && ended.until.getTime() > now ? ended : undefined;
};

// The id of the silence holding `system`'s delivery at `now`, held until `tx`
// ends so that no other can replace it, or undefined.
export const holdActiveSilence = async (
  tx: SQL,
  system: string,
  now: number,
): Promise<string | undefined> => {
  const [row]: { id: string }[] = await tx`
    SELECT id::text FROM silences WHERE system = ${system} AND until > ${new Date(now)} FOR UPDATE
  `;
  return row?.id;
};

export type Silence = { system: string; until: Date };

// The silences holding delivery at `now`, by System.
export const activeSilences = (sql: SQL, now: number): Promise<Silence[]> => sql`
  SELECT system, until FROM silences WHERE until > ${new Date(now)} ORDER BY system
`;
