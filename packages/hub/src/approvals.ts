import { readDisplayName } from '@heimdall/schema';
import type { ChangeRecord, OperatorCaller } from '@heimdall/schema';
import type { SQL } from 'bun';

import { recordChange } from './change-records.ts';
import type { Actor } from './change-records.ts';
import { CODE_LIFETIME_MS, newCode, readCode, withdrawCodesOf } from './pairing.ts';
import { digest, newToken } from './tokens.ts';

// Approved devices and approval codes. Each function that changes one takes
// the change's transaction, which already holds `lockApprovals`, and records
// the change in it. The Hub keeps only digests of tokens and codes.

// Makes changes to devices, approval codes, and clients take turns. Two redemptions of
// one code, two devices taking one name, and two devices revoking each other
// then each see what the one before left, and none can deadlock.
export const lockApprovals = async (tx: SQL): Promise<void> => {
  await tx`SELECT pg_advisory_xact_lock(hashtext('heimdall-approvals'))`;
};

// The approved device `token` belongs to, or undefined for a token none holds.
export const deviceForToken = async (
  sql: SQL,
  token: string,
): Promise<OperatorCaller | undefined> => {
  const [row]: { id: string; name: string }[] = await sql`
    SELECT id::text, name FROM approved_devices WHERE token_hash = ${digest(token)}
  `;
  return row === undefined ? undefined : { id: row.id, kind: 'device', name: row.name };
};

// `deviceForToken`, holding the device until `tx` ends: a revocation waits for
// a change in flight, and a change that starts after it finds no device.
export const holdDeviceForToken = async (
  tx: SQL,
  token: string,
): Promise<OperatorCaller | undefined> => {
  const [row]: { id: string; name: string }[] = await tx`
    SELECT id::text, name FROM approved_devices WHERE token_hash = ${digest(token)}
    FOR KEY SHARE
  `;
  return row === undefined ? undefined : { id: row.id, kind: 'device', name: row.name };
};

// How far a device's stored last use can trail its real one, so a page that
// asks on every load writes at most this often.
export const LAST_USE_STEP_MS = 60 * 60_000;

// Notes that a device used the operator API at `now` (epoch milliseconds).
export const noteDeviceUse = async (
  sql: SQL,
  { id, now }: { id: string; now: number },
): Promise<void> => {
  await sql`
    UPDATE approved_devices SET last_used_at = ${new Date(now)}
    WHERE id = ${id}::bigint
      AND (last_used_at IS NULL OR last_used_at <= ${new Date(now - LAST_USE_STEP_MS)})
  `;
};

const issuerOf = (actor: Actor) => (actor.kind === 'device' ? actor.id : null);

export type IssuedApproval = {
  change: ChangeRecord;
  code: string;
  expiresAt: number;
  id: string;
};

// Issues an approval code at `now` (epoch milliseconds), replacing the one
// `actor` has waiting. The replacement gets its own id, so withdrawing the old
// one never touches it.
export const issueApprovalCode = async (
  tx: SQL,
  { actor, now }: { actor: Actor; now: number },
): Promise<IssuedApproval> => {
  const code = newCode();
  const expiresAt = now + CODE_LIFETIME_MS;
  const [row]: { id: string }[] = await tx`
    INSERT INTO approval_codes (code_hash, issuer_device, expires_at)
    VALUES (${digest(code)}, ${issuerOf(actor)}::bigint, ${new Date(expiresAt)})
    ON CONFLICT (issuer_device) DO UPDATE SET
      id = DEFAULT, code_hash = excluded.code_hash, expires_at = excluded.expires_at
    RETURNING id::text
  `;
  if (row === undefined) {
    throw new Error('The approval code was not stored.');
  }
  const change = await recordChange(tx, {
    actor,
    detail: { expiresAt: new Date(expiresAt).toISOString() },
    now,
    operation: 'issue_approval_code',
    target: { id: row.id, kind: 'approval_code', name: null },
  });
  return { change, code, expiresAt, id: row.id };
};

// Withdraws the waiting code `id`, whoever issued it. A code that an approved
// device redeemed is `used`; one that expired, was replaced or withdrawn, or
// whose device is revoked since, is `gone`.
export const withdrawApprovalCode = async (
  tx: SQL,
  { actor, id, now }: { actor: Actor; id: string; now: number },
): Promise<{ change: ChangeRecord; kind: 'withdrawn' } | { kind: 'gone' } | { kind: 'used' }> => {
  const withdrawn: unknown[] = await tx`
    DELETE FROM approval_codes WHERE id = ${id}::bigint AND expires_at > ${new Date(now)}
    RETURNING id
  `;
  if (withdrawn.length === 0) {
    const used: unknown[] =
      await tx`SELECT id FROM approved_devices WHERE approval_code = ${id}::bigint`;
    return { kind: used.length > 0 ? 'used' : 'gone' };
  }
  const change = await recordChange(tx, {
    actor,
    now,
    operation: 'withdraw_approval_code',
    target: { id, kind: 'approval_code', name: null },
  });
  return { change, kind: 'withdrawn' };
};

type NameProblem = { kind: 'invalid_name' } | { kind: 'name_taken' };

// `typed` as a name device `own` can hold, or what is wrong with it. Names are
// compared without case.
const takeName = async (
  tx: SQL,
  { own, typed }: { own: string | null; typed: string },
): Promise<NameProblem | { key: string; kind: 'free'; name: string }> => {
  const name = readDisplayName(typed);
  if (name === undefined) {
    return { kind: 'invalid_name' };
  }
  const key = name.toLowerCase();
  const holders: unknown[] = await tx`
    SELECT id FROM approved_devices
    WHERE name_key = ${key} AND id IS DISTINCT FROM ${own}::bigint
  `;
  return holders.length > 0 ? { kind: 'name_taken' } : { key, kind: 'free', name };
};

// Redeems an approval code at `now`: it is spent, and a device named `name`
// holds a new token. An unknown, expired, replaced, withdrawn, or used code is
// `invalid_code`, whatever the name. A bad name leaves a good code waiting.
export const redeemApprovalCode = async (
  tx: SQL,
  { code: typed, name: typedName, now }: { code: string; name: string; now: number },
): Promise<
  | NameProblem
  | { change: ChangeRecord; device: { id: string; name: string }; kind: 'approved'; token: string }
  | { kind: 'invalid_code' }
> => {
  const code = readCode(typed);
  if (code === undefined) {
    return { kind: 'invalid_code' };
  }
  const [waiting]: { id: string; issuer_device: string | null; issuer_name: string | null }[] =
    await tx`
      SELECT c.id::text, c.issuer_device::text, d.name AS issuer_name
      FROM approval_codes c LEFT JOIN approved_devices d ON d.id = c.issuer_device
      WHERE c.code_hash = ${digest(code)} AND c.expires_at > ${new Date(now)}
    `;
  if (waiting === undefined) {
    return { kind: 'invalid_code' };
  }
  const taken = await takeName(tx, { own: null, typed: typedName });
  if (taken.kind !== 'free') {
    return taken;
  }
  await tx`DELETE FROM approval_codes WHERE id = ${waiting.id}::bigint`;
  const token = newToken();
  const [row]: { id: string }[] = await tx`
    INSERT INTO approved_devices
      (name, name_key, token_hash, approval_code, issuer_device, issuer_name, approved_at)
    VALUES (${taken.name}, ${taken.key}, ${digest(token)}, ${waiting.id}::bigint,
      ${waiting.issuer_device}::bigint, ${waiting.issuer_name}, ${new Date(now)})
    RETURNING id::text
  `;
  if (row === undefined) {
    throw new Error('The approved device was not stored.');
  }
  const device = { id: row.id, name: taken.name };
  const issuedBy =
    waiting.issuer_device === null
      ? { id: null, kind: 'cli', name: null }
      : { id: waiting.issuer_device, kind: 'device', name: waiting.issuer_name };
  const change = await recordChange(tx, {
    actor: { ...device, kind: 'device' },
    detail: { issuedBy },
    now,
    operation: 'approve_device',
    target: { ...device, kind: 'device' },
  });
  return { change, device, kind: 'approved', token };
};

// Names device `id`. Its current name again changes nothing, so `change` is null.
export const renameDevice = async (
  tx: SQL,
  { actor, id, name: typed, now }: { actor: Actor; id: string; name: string; now: number },
): Promise<
  | NameProblem
  | { change: ChangeRecord | null; device: { id: string; name: string }; kind: 'renamed' }
  | { kind: 'not_found' }
> => {
  const taken = await takeName(tx, { own: id, typed });
  if (taken.kind === 'invalid_name') {
    return taken;
  }
  const [held]: { name: string }[] =
    await tx`SELECT name FROM approved_devices WHERE id = ${id}::bigint`;
  if (held === undefined) {
    return { kind: 'not_found' };
  }
  if (taken.kind === 'name_taken') {
    return taken;
  }
  const device = { id, name: taken.name };
  if (held.name === taken.name) {
    return { change: null, device, kind: 'renamed' };
  }
  await tx`
    UPDATE approved_devices SET name = ${taken.name}, name_key = ${taken.key}
    WHERE id = ${id}::bigint
  `;
  const change = await recordChange(tx, {
    actor,
    detail: { previousName: held.name },
    now,
    operation: 'rename_device',
    target: { ...device, kind: 'device' },
  });
  return { change, device, kind: 'renamed' };
};

// Revokes device `id`, and withdraws the approval code and the Pairing codes it has
// waiting. The devices it approved, the clients it created, and the silences it set
// stay, and keep the name it had last. Undefined when no approved device has that id.
export const revokeDevice = async (
  tx: SQL,
  { actor, id, now }: { actor: Actor; id: string; now: number },
): Promise<ChangeRecord | undefined> => {
  await tx`
    UPDATE approved_devices a SET issuer_name = d.name FROM approved_devices d
    WHERE d.id = ${id}::bigint AND a.issuer_device = d.id
  `;
  await tx`
    UPDATE clients c SET creator_name = d.name FROM approved_devices d
    WHERE d.id = ${id}::bigint AND c.creator_device = d.id
  `;
  const [revoked]: { name: string }[] = await tx`
    DELETE FROM approved_devices WHERE id = ${id}::bigint RETURNING name
  `;
  if (revoked === undefined) {
    return undefined;
  }
  // After the delete, which waits for a change the device is making. Before
  // it, the two could wait for each other (silences.ts gives the lock order).
  const pairingCodes = await withdrawCodesOf(tx, { issuer: { id, kind: 'device' }, now });
  await tx`
    UPDATE silences SET setter_name = ${revoked.name}
    WHERE setter_kind = 'device' AND setter_id = ${id}::bigint
  `;
  await tx`SELECT 1 FROM hub_settings_areas ORDER BY area FOR UPDATE`;
  await tx`
    UPDATE hub_settings SET actor_name = ${revoked.name}
    WHERE actor_kind = 'device' AND actor_id = ${id}
  `;
  return recordChange(tx, {
    actor,
    detail: { pairingCodes },
    now,
    operation: 'revoke_device',
    target: { id, kind: 'device', name: revoked.name },
  });
};

export type ApprovedDevice = {
  approvedAt: Date;
  id: string;
  issuer: string | null;
  lastUsedAt: Date | null;
  name: string;
};

// Every approved device, oldest approval first, with the name of the device
// that issued its code, or null for the local CLI.
export const approvedDevices = (sql: SQL): Promise<ApprovedDevice[]> => sql`
  SELECT d.id::text, d.name, d.approved_at AS "approvedAt", d.last_used_at AS "lastUsedAt",
    coalesce(i.name, d.issuer_name) AS issuer
  FROM approved_devices d LEFT JOIN approved_devices i ON i.id = d.issuer_device
  ORDER BY d.approved_at, d.id
`;
