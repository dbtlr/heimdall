import type { ChangeRecord, OperatorCaller, WithdrawnPairingCode } from '@heimdall/schema';
import type { SQL } from 'bun';

import { recordChange } from './change-records.ts';
import type { Actor } from './change-records.ts';
import { closeDeliveries } from './delivery.ts';
import { endSilence } from './silences.ts';
import { digest, newToken, storeToken, whenPaired } from './tokens.ts';

// Crockford's base32 alphabet: no I, L, O, or U, which read as other characters.
export const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const CODE_LENGTH = 8;

// A Pairing code typed by hand: any case, an optional dash after the fourth
// character, and whitespace around it.
const TYPED_CODE = /^(?<head>[0-9A-HJKMNP-TV-Z]{4})-?(?<tail>[0-9A-HJKMNP-TV-Z]{4})$/u;

// A new Pairing code of 8 characters, 40 random bits. Each character takes the
// low 5 bits of its own random byte; 256 is a multiple of 32, so every
// character is equally likely. Tests pass `fill` to choose the bytes.
export const newCode = (
  fill: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes),
): string =>
  Array.from(fill(new Uint8Array(CODE_LENGTH)), (byte) => CODE_ALPHABET[byte & 31]).join('');

// A code as the operator sees it: XXXX-XXXX.
export const showCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

// The code `typed` holds, in the form `newCode` returns, or undefined when it
// is not a code.
export const readCode = (typed: unknown): string | undefined => {
  if (typeof typed !== 'string') {
    return undefined;
  }
  // Only ASCII letters change case: `toUpperCase` would turn ß into SS.
  const upper = typed.trim().replaceAll(/[a-z]/gu, (letter) => letter.toUpperCase());
  const groups = TYPED_CODE.exec(upper)?.groups;
  return groups === undefined ? undefined : `${groups.head}${groups.tail}`;
};

// How long a Pairing code stays redeemable after it is issued.
export const CODE_LIFETIME_MS = 10 * 60_000;

// A code just issued, with when it stops redeeming (epoch milliseconds), and
// whether its System already holds a token, which redeeming the code replaces.
export type IssuedCode = {
  change: ChangeRecord;
  code: string;
  expiresAt: number;
  id: string;
  paired: boolean;
};

// A code's System and the new token redeeming it gave that System.
export type Pairing = { system: string; token: string };

// Codes past their expiry redeem nothing, so issuing and redeeming delete them
// as they go. It comes last and skips a code another change holds, so it never
// waits while `tx` holds a code of its own.
const deleteExpired = async (tx: SQL, now: number) => {
  await tx`
    DELETE FROM pairing_codes WHERE id IN (
      SELECT id FROM pairing_codes WHERE expires_at <= ${new Date(now)} FOR UPDATE SKIP LOCKED
    )
  `;
};

type CodeRow = { expires_at: Date; fresh: boolean; id: string };

// Takes `system`'s row in `pairing_codes` until `tx` ends. A row it has is
// answered unchanged. Otherwise this stores one with `codeHash` and
// `expiresAt`, which is `fresh`. Either way nothing else can issue, redeem, or
// withdraw a code for the System meanwhile.
const holdCodeRow = async (
  tx: SQL,
  { codeHash, expiresAt, system }: { codeHash: Buffer; expiresAt: Date; system: string },
): Promise<CodeRow> => {
  const [row]: CodeRow[] = await tx`
    INSERT INTO pairing_codes (code_hash, system, expires_at)
    VALUES (${codeHash}, ${system}, ${expiresAt})
    ON CONFLICT (system) DO UPDATE SET system = excluded.system
    RETURNING id::text, expires_at, code_hash = ${codeHash} AS fresh
  `;
  if (row === undefined) {
    throw new Error('The Pairing code was not stored.');
  }
  return row;
};

// Keeps `system` from being paired until `tx` ends, and answers why its history may
// not go: it is paired, or a code waits that could pair it. An expired code pairs
// nothing, so it is cleared away.
export const holdUnpaired = async (
  tx: SQL,
  system: string,
  now: number,
): Promise<'code_waiting' | 'paired' | undefined> => {
  const code = await holdCodeRow(tx, {
    codeHash: digest(newToken()),
    expiresAt: new Date(now),
    system,
  });
  const paired: unknown[] = await tx`
    SELECT 1 FROM paired_systems WHERE system = ${system} FOR UPDATE
  `;
  const waiting = !code.fresh && code.expires_at.getTime() > now;
  if (!waiting) {
    // Deleting it here still keeps others waiting for this transaction.
    await tx`DELETE FROM pairing_codes WHERE system = ${system}`;
  }
  if (paired.length > 0) {
    return 'paired';
  }
  return waiting ? 'code_waiting' : undefined;
};

// Issues a Pairing code for `system` at `now` (epoch milliseconds), replacing
// the one the System has waiting, whoever issued it. The replacement gets its
// own id, so withdrawing the old one never touches it. The Hub keeps only the
// code's digest. `tx` is the change's own transaction, which holds the record.
export const issueCode = async (
  tx: SQL,
  { actor, now, system }: { actor: Actor; now: number; system: string },
): Promise<IssuedCode> => {
  const code = newCode();
  const expiresAt = new Date(now + CODE_LIFETIME_MS);
  // Held first, so what the new code replaces is exact even when two are issued at once.
  const held = await holdCodeRow(tx, { codeHash: digest(code), expiresAt, system });
  const [row]: { id: string }[] = held.fresh
    ? [held]
    : await tx`
        UPDATE pairing_codes
        SET id = DEFAULT, code_hash = ${digest(code)}, expires_at = ${expiresAt}
        WHERE system = ${system}
        RETURNING id::text
      `;
  if (row === undefined) {
    throw new Error('The Pairing code was not stored.');
  }
  const replaced = !held.fresh && held.expires_at.getTime() > now;
  const paired = (await whenPaired(tx, system)) !== undefined;
  const change = await recordChange(tx, {
    actor,
    detail: {
      expiresAt: expiresAt.toISOString(),
      replaced: replaced ? { expiresAt: held.expires_at.toISOString(), id: held.id } : null,
    },
    now,
    operation: 'issue_pairing_code',
    target: { id: row.id, kind: 'pairing_code', name: system },
  });
  await deleteExpired(tx, now);
  return { change, code, expiresAt: expiresAt.getTime(), id: row.id, paired };
};

// Withdraws the waiting code `id`, whoever issued it, and leaves its System's
// token alone. A code whose token the System still holds is `used`; one that
// expired, was replaced or withdrawn, or whose pairing has ended or been
// replaced since, is `gone`.
export const withdrawCode = async (
  tx: SQL,
  { actor, id, now }: { actor: Actor; id: string; now: number },
): Promise<{ change: ChangeRecord; kind: 'withdrawn' } | { kind: 'gone' } | { kind: 'used' }> => {
  const [withdrawn]: { expires_at: Date; system: string }[] = await tx`
    DELETE FROM pairing_codes WHERE id = ${id}::bigint AND expires_at > ${new Date(now)}
    RETURNING system, expires_at
  `;
  if (withdrawn === undefined) {
    // A redemption stores its token before it lets the code go, so a withdrawal
    // that waited for one finds it here.
    const used: unknown[] =
      await tx`SELECT 1 FROM paired_systems WHERE pairing_code = ${id}::bigint`;
    return { kind: used.length > 0 ? 'used' : 'gone' };
  }
  const change = await recordChange(tx, {
    actor,
    detail: { expiresAt: withdrawn.expires_at.toISOString() },
    now,
    operation: 'withdraw_pairing_code',
    target: { id, kind: 'pairing_code', name: withdrawn.system },
  });
  return { change, kind: 'withdrawn' };
};

// Withdraws every code `issuer` issued that still waits, in the transaction that revokes
// it, replaces its token, or takes its grant to issue codes, and answers them by System.
// Only the record of an issue says who made it. That record names one code, so a newer one
// from someone else for the same System stays. Call it after that change to the issuer's
// row, which waits for a code it is issuing and refuses the next, so none is missed.
export const withdrawCodesOf = async (
  tx: SQL,
  { issuer, now }: { issuer: Pick<OperatorCaller, 'id' | 'kind'>; now: number },
): Promise<WithdrawnPairingCode[]> => {
  const withdrawn: { expires_at: Date; id: string; system: string }[] = await tx`
    WITH withdrawn AS (
      DELETE FROM pairing_codes c USING change_records r
      WHERE r.operation = 'issue_pairing_code' AND r.target_name = c.system
        AND r.target_id = c.id::text AND r.actor_kind = ${issuer.kind}
        AND r.actor_id = ${issuer.id} AND c.expires_at > ${new Date(now)}
      RETURNING c.id::text, c.system, c.expires_at
    )
    SELECT * FROM withdrawn ORDER BY system
  `;
  return withdrawn.map(({ expires_at: expiresAt, id, system }) => ({
    expiresAt: expiresAt.toISOString(),
    id,
    system,
  }));
};

// The id of the code `system` has waiting at `now`, held until `tx` ends so
// that no other can replace it, or undefined.
export const holdWaitingCode = async (
  tx: SQL,
  system: string,
  now: number,
): Promise<string | undefined> => {
  const [row]: { id: string }[] = await tx`
    SELECT id::text FROM pairing_codes
    WHERE system = ${system} AND expires_at > ${new Date(now)}
    FOR UPDATE
  `;
  return row?.id;
};

// Redeems `code`, as `readCode` returns it, at `now`: a live code is spent and
// its System gets a new token, replacing its old one, all in one transaction.
// Undefined for a code that is unknown, expired, or already spent, which the
// caller must not tell apart. Of two redemptions of one code, the second waits
// on the first's delete and then finds nothing.
export const redeemCode = (
  sql: SQL,
  { code, now }: { code: string; now: number },
): Promise<Pairing | undefined> =>
  sql.begin(async (tx) => {
    const [spent]: { id: string; system: string }[] = await tx`
      DELETE FROM pairing_codes
      WHERE code_hash = ${digest(code)} AND expires_at > ${new Date(now)}
      RETURNING id::text, system
    `;
    const token = newToken();
    if (spent !== undefined) {
      await storeToken(tx, { code: spent.id, pairedAt: now, system: spent.system, token });
    }
    await deleteExpired(tx, now);
    return spent === undefined ? undefined : { system: spent.system, token };
  });

// What unpairing a System came to: its pairing ended; only a code waited, which
// is withdrawn; or there was nothing to end. A withdrawn code that had already
// expired ends nothing, so its `change` is null.
export type Unpaired =
  | { change: ChangeRecord; kind: 'unpaired' }
  | { change: ChangeRecord | null; kind: 'withdrawn' }
  | { kind: 'gone' };

// Ends `system`'s pairing at `now`: its token, the code it has waiting, its
// silence, and its open deliveries, which close without a message. Its history
// stays. With `pairing`, it ends that one pairing and touches nothing once
// another replaced it. `tx` already holds `lockDelivery`, so no message about
// the System leaves after this commits. Holding the code's row first, as
// redeeming and issuing do, makes each of those come before this or after it.
export const unpairSystem = async (
  tx: SQL,
  { actor, now, pairing, system }: { actor: Actor; now: number; pairing?: string; system: string },
): Promise<Unpaired> => {
  // Where no code waits, the row stored here keeps others out and is deleted below.
  const code = await holdCodeRow(tx, {
    codeHash: digest(newToken()),
    expiresAt: new Date(now),
    system,
  });
  const [paired]: { id: string }[] = await tx`
    SELECT id::text FROM paired_systems WHERE system = ${system} FOR UPDATE
  `;
  const deleteCode = () => tx`DELETE FROM pairing_codes WHERE system = ${system}`;
  if (pairing !== undefined && paired?.id !== pairing) {
    if (code.fresh) {
      await deleteCode();
    }
    return { kind: 'gone' };
  }
  const waiting = !code.fresh && code.expires_at.getTime() > now;
  if (paired === undefined && waiting) {
    const withdrawn = await withdrawCode(tx, { actor, id: code.id, now });
    return { change: withdrawn.kind === 'withdrawn' ? withdrawn.change : null, kind: 'withdrawn' };
  }
  await deleteCode();
  if (paired === undefined) {
    return code.fresh ? { kind: 'gone' } : { change: null, kind: 'withdrawn' };
  }
  const silence = await endSilence(tx, system, now);
  await tx`DELETE FROM paired_systems WHERE system = ${system}`;
  await closeDeliveries(tx, system, now);
  const change = await recordChange(tx, {
    actor,
    detail: {
      pairingCode: waiting ? { expiresAt: code.expires_at.toISOString(), id: code.id } : null,
      silence:
        silence === undefined ? null : { id: silence.id, until: silence.until.toISOString() },
    },
    now,
    operation: 'unpair_system',
    target: { id: paired.id, kind: 'pairing', name: system },
  });
  return { change, kind: 'unpaired' };
};

// Ends the pairing `id` as `unpairSystem` does. Undefined when it already ended
// or a newer one replaced it, which this never touches.
export const endPairing = async (
  tx: SQL,
  { actor, id, now }: { actor: Actor; id: string; now: number },
): Promise<ChangeRecord | undefined> => {
  const [row]: { system: string }[] = await tx`
    SELECT system FROM paired_systems WHERE id = ${id}::bigint
  `;
  if (row === undefined) {
    return undefined;
  }
  const ended = await unpairSystem(tx, { actor, now, pairing: id, system: row.system });
  return ended.kind === 'unpaired' ? ended.change : undefined;
};
