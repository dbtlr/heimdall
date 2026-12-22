import type { ChangeRecord } from '@heimdall/schema';
import type { SQL } from 'bun';

import { recordChange } from './change-records.ts';
import type { Actor } from './change-records.ts';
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
  // Where the System has a row, this takes it and answers it unchanged, so what
  // the new code replaces is exact even when two are issued at once.
  const [held]: { expires_at: Date; fresh: boolean; id: string }[] = await tx`
    INSERT INTO pairing_codes (code_hash, system, expires_at)
    VALUES (${digest(code)}, ${system}, ${expiresAt})
    ON CONFLICT (system) DO UPDATE SET system = excluded.system
    RETURNING id::text, expires_at, code_hash = ${digest(code)} AS fresh
  `;
  if (held === undefined) {
    throw new Error('The Pairing code was not stored.');
  }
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

// Revokes `system`'s token and withdraws its pending code, answering which of
// the two it held. The System's history stays. It takes the code row first,
// as redemption does: unpair waits for a redemption in flight to commit, then
// revokes the token it stored, and the two never lock in opposite orders.
export const unpair = (
  sql: SQL,
  system: string,
): Promise<{ revoked: boolean; withdrawn: boolean }> =>
  sql.begin(async (tx) => {
    const withdrawn: unknown[] = await tx`
      DELETE FROM pairing_codes WHERE system = ${system} RETURNING system
    `;
    const revoked: unknown[] = await tx`
      DELETE FROM paired_systems WHERE system = ${system} RETURNING system
    `;
    return { revoked: revoked.length > 0, withdrawn: withdrawn.length > 0 };
  });
