import type { ClientGrant } from '@heimdall/schema';
import type { SQL } from 'bun';

import type {
  AccessChange,
  AccessClient,
  AccessDevice,
  AccessRead,
  ChangeCursor,
  Issuer,
  WaitingApproval,
} from './access-types.ts';
import { readSnapshot } from './snapshot.ts';

export const ACCESS_MAX_DEVICES = 100;
export const ACCESS_MAX_CLIENTS = 100;
export const ACCESS_MAX_CHANGES = 50;

type IssuerRow = { issuer_device: string | null; issuer_name: string | null };

const issuerOf = (row: IssuerRow): Issuer =>
  row.issuer_device === null
    ? { kind: 'cli' }
    : { id: row.issuer_device, kind: 'device', name: row.issuer_name ?? '' };

// How many rows a capped read left out, from the whole count each row carries.
const omittedOf = (rows: { total: number }[]) => (rows[0]?.total ?? 0) - rows.length;

// The Systems of the Pairing codes that wait at `now`, by the kind and id of the caller
// that issued each, as the Hub finds the codes to withdraw when it revokes one.
const readPairingCodes = async (tx: SQL, now: number) => {
  const rows: { actor_id: string; actor_kind: string; system: string }[] = await tx`
    SELECT c.system, r.actor_kind, r.actor_id
    FROM pairing_codes c JOIN change_records r ON r.operation = 'issue_pairing_code'
      AND r.target_name = c.system AND r.target_id = c.id::text
    WHERE c.expires_at > ${new Date(now)} AND r.actor_id IS NOT NULL
    ORDER BY c.system`;
  return (kind: 'client' | 'device', id: string) =>
    rows.filter((row) => row.actor_kind === kind && row.actor_id === id).map((row) => row.system);
};

type CodesOf = Awaited<ReturnType<typeof readPairingCodes>>;

const readDevices = async (tx: SQL, codesOf: CodesOf) => {
  const rows: (IssuerRow & {
    approval_code: string;
    approved_at: Date;
    id: string;
    last_used_at: Date | null;
    name: string;
    total: number;
  })[] = await tx`
    SELECT d.id::text, d.name, d.approval_code::text, d.approved_at, d.last_used_at,
      d.issuer_device::text,
      coalesce(i.name, d.issuer_name) AS issuer_name, count(*) OVER ()::int AS total
    FROM approved_devices d LEFT JOIN approved_devices i ON i.id = d.issuer_device
    ORDER BY d.approved_at DESC, d.id DESC LIMIT ${ACCESS_MAX_DEVICES}`;
  return {
    items: rows.map((row): AccessDevice => ({
      approvalCode: row.approval_code,
      approvedAt: row.approved_at.getTime(),
      id: row.id,
      issuer: issuerOf(row),
      lastUsedAt: row.last_used_at?.getTime(),
      name: row.name,
      pairingCodes: codesOf('device', row.id),
    })),
    omitted: omittedOf(rows),
  };
};

const readClients = async (tx: SQL, codesOf: CodesOf) => {
  const rows: (IssuerRow & {
    created_at: Date;
    grants: ClientGrant[];
    id: string;
    last_used_at: Date | null;
    name: string;
    total: number;
  })[] = await tx`
    SELECT c.id::text, c.name, c.grants, c.created_at, c.last_used_at,
      c.creator_device::text AS issuer_device, coalesce(d.name, c.creator_name) AS issuer_name,
      count(*) OVER ()::int AS total
    FROM clients c LEFT JOIN approved_devices d ON d.id = c.creator_device
    ORDER BY c.created_at DESC, c.id DESC LIMIT ${ACCESS_MAX_CLIENTS}`;
  return {
    items: rows.map((row): AccessClient => ({
      createdAt: row.created_at.getTime(),
      creator: issuerOf(row),
      grants: row.grants,
      id: row.id,
      lastUsedAt: row.last_used_at?.getTime(),
      name: row.name,
      pairingCodes: codesOf('client', row.id),
    })),
    omitted: omittedOf(rows),
  };
};

const readWaiting = async (tx: SQL, now: number) => {
  const rows: (IssuerRow & { expires_at: Date; id: string; total: number })[] = await tx`
    SELECT c.id::text, c.expires_at, c.issuer_device::text, i.name AS issuer_name,
      count(*) OVER ()::int AS total
    FROM approval_codes c LEFT JOIN approved_devices i ON i.id = c.issuer_device
    WHERE c.expires_at > ${new Date(now)}
    ORDER BY c.expires_at, c.id LIMIT ${ACCESS_MAX_DEVICES}`;
  return {
    items: rows.map((row): WaitingApproval => ({
      expiresAt: row.expires_at.getTime(),
      id: row.id,
      issuer: issuerOf(row),
    })),
    omitted: omittedOf(rows),
  };
};

type ChangeRow = {
  actor_id: string | null;
  actor_kind: AccessChange['actor']['kind'];
  actor_name: string | null;
  at: Date;
  count: number;
  detail: AccessChange['detail'];
  id: string;
  last_at: Date;
  operation: string;
  outcome: AccessChange['outcome'];
  reason: string | null;
  target_id: string | null;
  target_kind: string | null;
  target_name: string | null;
};

const changeOf = (row: ChangeRow): AccessChange => ({
  actor: { id: row.actor_id, kind: row.actor_kind, name: row.actor_name },
  at: row.at.getTime(),
  count: row.count,
  detail: row.detail,
  id: row.id,
  lastAt: row.last_at.getTime(),
  operation: row.operation,
  outcome: row.outcome,
  reason: row.reason,
  target:
    row.target_kind === null
      ? null
      : { id: row.target_id, kind: row.target_kind, name: row.target_name },
});

const readChanges = async (tx: SQL, after: ChangeCursor | undefined) => {
  // The first page starts after a point no record reaches.
  const at = after === undefined ? 'infinity' : new Date(after.lastAt).toISOString();
  const id = after?.id ?? '0';
  const rows: ChangeRow[] = await tx`
    SELECT id::text, at, last_at, count, actor_kind, actor_id, actor_name, operation,
      target_kind, target_id, target_name, detail, outcome, reason
    FROM change_records WHERE (last_at, id) < (${at}::timestamptz, ${id}::bigint)
    ORDER BY change_records.last_at DESC, change_records.id DESC LIMIT ${ACCESS_MAX_CHANGES}`;
  const [rest]: { n: number }[] = await tx`
    SELECT count(*)::int AS n FROM change_records
    WHERE (last_at, id) < (${at}::timestamptz, ${id}::bigint)`;
  const items = rows.map(changeOf);
  const omitted = (rest?.n ?? 0) - items.length;
  const last = items.at(-1);
  return {
    items,
    next: omitted > 0 && last !== undefined ? { id: last.id, lastAt: last.lastAt } : undefined,
    omitted,
  };
};

// Every approved device and client, newest first, the approval codes waiting at
// `now` (epoch milliseconds), and one page of change records after `after`, in
// one snapshot. Undefined when the Hub predates them, which is not the same as
// having none. Clients came last, so their table stands for all of them.
export const readAccess = (
  sql: SQL,
  { after, now }: { after?: ChangeCursor | undefined; now: number },
): Promise<AccessRead | undefined> =>
  readSnapshot(sql, async (tx) => {
    const [held]: { present: boolean }[] =
      await tx`SELECT to_regclass('clients') IS NOT NULL AS present`;
    if (held?.present !== true) {
      return undefined;
    }
    const codesOf = await readPairingCodes(tx, now);
    const devices = await readDevices(tx, codesOf);
    const clients = await readClients(tx, codesOf);
    const waiting = await readWaiting(tx, now);
    const changes = await readChanges(tx, after);
    return {
      changes: changes.items,
      clients: clients.items,
      devices: devices.items,
      next: changes.next,
      now,
      omitted: {
        changes: changes.omitted,
        clients: clients.omitted,
        devices: devices.omitted,
        waiting: waiting.omitted,
      },
      waiting: waiting.items,
    };
  });
