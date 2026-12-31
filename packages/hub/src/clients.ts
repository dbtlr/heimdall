import { CLIENT_GRANTS, readDisplayName } from '@heimdall/schema';
import type { ChangeRecord, ClientGrant, OperatorCaller } from '@heimdall/schema';
import type { SQL } from 'bun';

import { LAST_USE_STEP_MS } from './approvals.ts';
import type { Caller } from './authority.ts';
import { recordChange } from './change-records.ts';
import type { Actor } from './change-records.ts';
import { withdrawCodesOf } from './pairing.ts';
import { digest, newToken } from './tokens.ts';

// Clients: the programs that identify themselves to the Hub, each with its own
// token and grants. Each function that changes one takes the change's
// transaction, which already holds `lockApprovals`, and records the change in
// it. The Hub keeps only digests of tokens.

export type Client = { grants: ClientGrant[]; id: string; name: string };

const callerOf = (row: Client | undefined): Caller | undefined =>
  row === undefined
    ? undefined
    : { actor: { id: row.id, kind: 'client', name: row.name }, grants: row.grants };

// The client `token` belongs to, or undefined for a token none holds.
export const clientForToken = async (sql: SQL, token: string): Promise<Caller | undefined> => {
  const [row]: Client[] = await sql`
    SELECT id::text, name, grants FROM clients WHERE token_hash = ${digest(token)}
  `;
  return callerOf(row);
};

// `clientForToken`, holding the client until `tx` ends: a revocation, a new
// token, or new grants wait for a change in flight, and a change that starts
// after one goes by what it left. A weaker lock would let the grants change.
export const holdClientForToken = async (tx: SQL, token: string): Promise<Caller | undefined> => {
  const [row]: Client[] = await tx`
    SELECT id::text, name, grants FROM clients WHERE token_hash = ${digest(token)} FOR SHARE
  `;
  return callerOf(row);
};

// Notes that a client used the operator API at `now` (epoch milliseconds), at
// most once in `LAST_USE_STEP_MS`.
export const noteClientUse = async (
  sql: SQL,
  { id, now }: { id: string; now: number },
): Promise<void> => {
  await sql`
    UPDATE clients SET last_used_at = ${new Date(now)}
    WHERE id = ${id}::bigint
      AND (last_used_at IS NULL OR last_used_at <= ${new Date(now - LAST_USE_STEP_MS)})
  `;
};

const targetOf = ({ id, name }: { id: string; name: string }) => ({ id, kind: 'client', name });

// Creates a client named `name` that can only read, for the device `actor`.
// Names are compared without case, among clients alone.
export const createClient = async (
  tx: SQL,
  { actor, name: typed, now }: { actor: OperatorCaller; name: string; now: number },
): Promise<
  | { change: ChangeRecord; client: Client; kind: 'created'; token: string }
  | { kind: 'invalid_name' }
  | { kind: 'name_taken' }
> => {
  const name = readDisplayName(typed);
  if (name === undefined) {
    return { kind: 'invalid_name' };
  }
  const token = newToken();
  const [row]: { id: string }[] = await tx`
    INSERT INTO clients (name, name_key, token_hash, creator_device, creator_name, created_at)
    VALUES (${name}, ${name.toLowerCase()}, ${digest(token)}, ${actor.id}::bigint, ${actor.name},
      ${new Date(now)})
    ON CONFLICT (name_key) DO NOTHING
    RETURNING id::text
  `;
  if (row === undefined) {
    return { kind: 'name_taken' };
  }
  const client = { grants: [], id: row.id, name };
  const change = await recordChange(tx, {
    actor,
    now,
    operation: 'create_client',
    target: targetOf(client),
  });
  return { change, client, kind: 'created', token };
};

// What a client's grants become: exactly `grants`, or the ones it holds with `added` and
// without `removed`.
export type GrantEdit =
  | { added: readonly ClientGrant[]; removed: readonly ClientGrant[] }
  | { grants: readonly ClientGrant[] };

// The grants that `edit` leaves, each once. Adding and removing keeps every other one
// `held`, even one that only a later Hub knows.
const editedGrants = (held: readonly ClientGrant[], edit: GrantEdit): ClientGrant[] =>
  'grants' in edit
    ? CLIENT_GRANTS.filter((grant) => edit.grants.includes(grant))
    : [...new Set([...held.filter((grant) => !edit.removed.includes(grant)), ...edit.added])];

// Makes `edit` to the grants that client `id` holds now. One that takes `pairing_codes`
// away withdraws the Pairing codes the client has waiting. When it leaves the grants as
// they are, `change` is null. Undefined when no client has that id.
export const setClientGrants = async (
  tx: SQL,
  { actor, edit, id, now }: { actor: Actor; edit: GrantEdit; id: string; now: number },
): Promise<{ change: ChangeRecord | null; client: Client } | undefined> => {
  const [held]: Client[] =
    await tx`SELECT id::text, name, grants FROM clients WHERE id = ${id}::bigint`;
  if (held === undefined) {
    return undefined;
  }
  const wanted = editedGrants(held.grants, edit);
  const added = wanted.filter((grant) => !held.grants.includes(grant));
  const removed = held.grants.filter((grant) => !wanted.includes(grant));
  const client = { ...held, grants: wanted };
  if (added.length === 0 && removed.length === 0) {
    return { change: null, client };
  }
  await tx`UPDATE clients SET grants = ${wanted}::text[] WHERE id = ${id}::bigint`;
  const withdrawn = removed.includes('pairing_codes')
    ? { pairingCodes: await withdrawCodesOf(tx, { issuer: { id, kind: 'client' }, now }) }
    : {};
  const change = await recordChange(tx, {
    actor,
    detail: { added, removed, ...withdrawn },
    now,
    operation: 'set_client_grants',
    target: targetOf(client),
  });
  return { change, client };
};

// Gives client `id` a new token, which ends the one it had, and withdraws the Pairing
// codes it has waiting, since whoever held the old token can hold one. Its grants stay.
// Undefined when no client has that id.
export const replaceClientToken = async (
  tx: SQL,
  { actor, id, now }: { actor: Actor; id: string; now: number },
): Promise<{ change: ChangeRecord; client: Client; token: string } | undefined> => {
  const token = newToken();
  const [client]: Client[] = await tx`
    UPDATE clients SET token_hash = ${digest(token)} WHERE id = ${id}::bigint
    RETURNING id::text, name, grants
  `;
  if (client === undefined) {
    return undefined;
  }
  const pairingCodes = await withdrawCodesOf(tx, { issuer: { id, kind: 'client' }, now });
  const change = await recordChange(tx, {
    actor,
    detail: { pairingCodes },
    now,
    operation: 'replace_client_token',
    target: targetOf(client),
  });
  return { change, client, token };
};

// Revokes client `id`, and withdraws the Pairing codes it has waiting. Undefined when no
// client has that id.
export const revokeClient = async (
  tx: SQL,
  { actor, id, now }: { actor: Actor; id: string; now: number },
): Promise<ChangeRecord | undefined> => {
  const [revoked]: { name: string }[] =
    await tx`DELETE FROM clients WHERE id = ${id}::bigint RETURNING name`;
  if (revoked === undefined) {
    return undefined;
  }
  const pairingCodes = await withdrawCodesOf(tx, { issuer: { id, kind: 'client' }, now });
  return recordChange(tx, {
    actor,
    detail: { pairingCodes },
    now,
    operation: 'revoke_client',
    target: targetOf({ id, name: revoked.name }),
  });
};

export type ListedClient = Client & {
  createdAt: Date;
  creator: string;
  lastUsedAt: Date | null;
};

// Every client, oldest first, with the name of the device that created it.
export const listClients = (sql: SQL): Promise<ListedClient[]> => sql`
  SELECT c.id::text, c.name, c.grants, c.created_at AS "createdAt",
    c.last_used_at AS "lastUsedAt", coalesce(d.name, c.creator_name) AS creator
  FROM clients c LEFT JOIN approved_devices d ON d.id = c.creator_device
  ORDER BY c.created_at, c.id
`;
