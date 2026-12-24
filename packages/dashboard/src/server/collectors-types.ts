import type { ConditionLevel } from '@heimdall/schema';

// What the Collectors page and the `collectors` MCP tool read of each
// System's Collector and pairing. Times are epoch milliseconds. A Pairing
// code's value is never read: the Hub keeps only its digest, and this read
// does not select that either.

// The current pairing's first accepted Report: its arrival, none yet, or
// unknown because the pairing began before the Hub recorded it.
export type FirstReport = { kind: 'at'; at: number } | { kind: 'pending' } | { kind: 'unknown' };

// An open Condition of the Hub's that bears on the Collector, with the level
// the Hub set.
export type CollectorCondition = {
  id: string;
  level: ConditionLevel;
  // When the Hub raised it, and when it last took new evidence.
  raisedAt: number;
  latestAt: number;
  reason: string;
};

// One System paired now, or unpaired with its history kept.
export type CollectorRow = {
  name: string;
  // When the current pairing began; undefined once unpaired.
  pairedAt: number | undefined;
  // The id that unpairs this one pairing; undefined once unpaired.
  pairingId: string | undefined;
  // Undefined once unpaired: the first Report belongs to a pairing.
  firstReport: FirstReport | undefined;
  // When the Hub last accepted a Report from the System, under any pairing.
  lastReportAt: number | undefined;
  // When the Hub last heard from the System, accepted or not (glossary: Last seen).
  lastSeenAt: number | undefined;
  version: string | undefined;
  platform: string | undefined;
  arch: string | undefined;
  clockOffsetMs: number | undefined;
  clockOffsetAt: number | undefined;
  // Transcripts waiting on the System, as its latest Report said; undefined
  // when no Report has said.
  spool: { bytes: number; oldestAt: number | undefined } | undefined;
  sleeps: boolean;
  // The Hub's open Stale System and Reports rejected Conditions.
  stale: CollectorCondition | undefined;
  rejected: CollectorCondition | undefined;
  // A Pairing code waiting to replace this pairing: when it expires, and the
  // id that withdraws it. Both or neither.
  replacementExpiresAt: number | undefined;
  replacementId: string | undefined;
  // When the silence that holds its alerts now ends, which unpairing ends too.
  silencedUntil: number | undefined;
};

// A Pairing code waiting for a System that holds no token: its name and expiry,
// and the id that withdraws it.
export type NewSystemCode = { id: string; system: string; expiresAt: number };

// Who made a change, as its record names them.
export type ChangedBy = { kind: 'cli' | 'client' | 'device'; name: string | null };

// What an unpaired System left: who unpaired it when, and the span of its Vitals.
// Undefined where no record or no Vitals say.
export type RetiredSystem = {
  name: string;
  unpaired: { at: number; by: ChangedBy } | undefined;
  history: { from: number; to: number } | undefined;
};

// A System whose monitoring history is purged and whose transcripts are kept. `purged`
// is undefined when no record says when.
export type PurgedSystem = {
  name: string;
  // As the Hub stores them, compressed.
  bytes: number;
  files: number;
  purged: { at: number; by: ChangedBy } | undefined;
  sessions: number;
};

// The latest purge of one System, whatever came of it.
export type SystemPurge = {
  at: number;
  by: ChangedBy;
  // The Hub numbers records as it makes them.
  id: string;
  outcome: 'applied' | 'failed' | 'running';
  reason: string | undefined;
  system: string;
};

export type CollectorsRead = {
  now: number;
  // Paired Systems first, then unpaired ones, each by name.
  collectors: CollectorRow[];
  // By expiry, the soonest first.
  newSystemCodes: NewSystemCode[];
  // Of the unpaired Systems in `collectors`.
  retired: RetiredSystem[];
  // By name.
  purged: PurgedSystem[];
  purges: SystemPurge[];
};
