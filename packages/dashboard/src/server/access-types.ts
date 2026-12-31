import type { ChangeRecord, ClientGrant } from '@heimdall/schema';

// What the dashboard reads of who may change Hub state and what they changed.
// Times are epoch milliseconds. No token, code, or digest of one is selected.

// Who issued an approval code or created a client: the local CLI, which creates
// none, or an approved device by the name it has now, or had when it was revoked.
export type Issuer = { kind: 'cli' } | { id: string; kind: 'device'; name: string };

export type AccessDevice = {
  // The id of the code it was approved with, never the code.
  approvalCode: string;
  approvedAt: number;
  id: string;
  issuer: Issuer;
  // When it last used the operator API, which the Hub stores at most once an
  // hour; undefined when it never has.
  lastUsedAt: number | undefined;
  name: string;
  // The Systems whose waiting Pairing code it issued, which revoking it withdraws.
  pairingCodes: string[];
};

export type AccessClient = {
  createdAt: number;
  creator: Issuer;
  // What it may change; empty when it can only read.
  grants: ClientGrant[];
  id: string;
  // As for a device.
  lastUsedAt: number | undefined;
  name: string;
  // As for a device. A new token, or the loss of `pairing_codes`, withdraws them too.
  pairingCodes: string[];
};

export type WaitingApproval = { expiresAt: number; id: string; issuer: Issuer };

// Where a page of change records starts: after the record it names.
export type ChangeCursor = { id: string; lastAt: number };

type Json = Json[] | boolean | number | string | { [key: string]: Json } | null;

export type AccessChange = Omit<ChangeRecord, 'at' | 'detail' | 'lastAt'> & {
  at: number;
  // The operation's own settings, as the Hub recorded them.
  detail: Record<string, Json> | null;
  lastAt: number;
};

export type AccessRead = {
  // The latest change first, by its latest attempt.
  changes: AccessChange[];
  clients: AccessClient[];
  devices: AccessDevice[];
  // The cursor of the next page of changes; undefined on the last.
  next: ChangeCursor | undefined;
  now: number;
  // What the caps left out: clients, devices, codes, and changes older than this page.
  omitted: { changes: number; clients: number; devices: number; waiting: number };
  waiting: WaitingApproval[];
};
