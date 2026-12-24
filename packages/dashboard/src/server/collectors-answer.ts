import {
  COLLECTORS_MAX_CODES,
  COLLECTORS_MAX_PURGED,
  COLLECTORS_MAX_PURGES,
  COLLECTORS_MAX_SYSTEMS,
} from '@heimdall/schema';
import type {
  CollectorsQuery,
  CollectorsRead as CollectorsAnswer,
  CollectorsSystem,
} from '@heimdall/schema';
import type { SQL } from 'bun';

import { collectorState } from '../lib/collectors.ts';
import { isAsleep } from '../lib/fleet.ts';
import type { CollectorCondition, CollectorRow } from './collectors-types.ts';
import { readCollectors } from './collectors.ts';

// The answer of the `collectors` MCP tool, built from the read the
// Collectors page uses.

const isoOrNull = (ms: number | undefined) =>
  ms === undefined ? null : new Date(ms).toISOString();

const conditionOf = (condition: CollectorCondition | undefined) =>
  condition === undefined
    ? null
    : {
        latestAt: new Date(condition.latestAt).toISOString(),
        level: condition.level,
        raisedAt: new Date(condition.raisedAt).toISOString(),
        reason: condition.reason,
      };

const FIRST_REPORT = { at: 'recorded', pending: 'none_yet', unknown: 'unknown' } as const;

const systemOf = (row: CollectorRow, now: number): CollectorsSystem => ({
  asleepInferred: isAsleep({ lastSeenAt: row.lastSeenAt, sleeps: row.sleeps }, now),
  clockOffsetMeasuredAt: isoOrNull(row.clockOffsetAt),
  clockOffsetMs: row.clockOffsetMs ?? null,
  collector: {
    arch: row.arch ?? null,
    platform: row.platform ?? null,
    version: row.version ?? null,
  },
  firstAcceptedReport:
    row.firstReport === undefined ? 'not_paired' : FIRST_REPORT[row.firstReport.kind],
  firstAcceptedReportAt: row.firstReport?.kind === 'at' ? isoOrNull(row.firstReport.at) : null,
  lastAcceptedReportAt: isoOrNull(row.lastReportAt),
  lastSeenAt: isoOrNull(row.lastSeenAt),
  paired: row.pairedAt !== undefined,
  pairedAt: isoOrNull(row.pairedAt),
  pairingId: row.pairingId ?? null,
  replacementCodeExpiresAt: isoOrNull(row.replacementExpiresAt),
  replacementCodeId: row.replacementId ?? null,
  reportsRejected: conditionOf(row.rejected),
  sleeps: row.sleeps,
  stale: conditionOf(row.stale),
  state: collectorState(row, now),
  system: row.name,
  transcriptSpool:
    row.spool === undefined
      ? null
      : { bytes: row.spool.bytes, oldestAt: isoOrNull(row.spool.oldestAt) },
});

// Every System, waiting code and purge, or those of `query.system`, in one
// snapshot, each list capped with a count of what it left out. Undefined when
// none of them is of the narrowed System.
export const readCollectorsAnswer = async (
  sql: SQL,
  { now, query }: { now: number; query: CollectorsQuery },
): Promise<CollectorsAnswer | undefined> => {
  const read = await readCollectors(sql, now);
  const named = <T>(items: T[], name: (item: T) => string) =>
    query.system === undefined ? items : items.filter((item) => name(item) === query.system);
  const systems = named(read.collectors, (row) => row.name);
  const codes = named(read.newSystemCodes, (code) => code.system);
  const purged = named(read.purged, (each) => each.name);
  // The newest first, so a cap leaves out the oldest.
  const purges = named(read.purges, (purge) => purge.system).toSorted((a, b) => b.at - a.at);
  if (
    query.system !== undefined &&
    [systems, codes, purged, purges].every((found) => found.length === 0)
  ) {
    return undefined;
  }
  return {
    newSystemCodes: codes.slice(0, COLLECTORS_MAX_CODES).map(({ expiresAt, id, system }) => ({
      expiresAt: new Date(expiresAt).toISOString(),
      id,
      system,
    })),
    now: new Date(now).toISOString(),
    omitted: {
      newSystemCodes: Math.max(0, codes.length - COLLECTORS_MAX_CODES),
      purged: Math.max(0, purged.length - COLLECTORS_MAX_PURGED),
      purges: Math.max(0, purges.length - COLLECTORS_MAX_PURGES),
      systems: Math.max(0, systems.length - COLLECTORS_MAX_SYSTEMS),
    },
    purged: purged
      .slice(0, COLLECTORS_MAX_PURGED)
      .map(({ bytes, files, name, purged: last, sessions }) => ({
        purgedAt: isoOrNull(last?.at),
        purgedBy: last?.by ?? null,
        system: name,
        transcripts: { bytes, files, sessions },
      })),
    purges: purges
      .slice(0, COLLECTORS_MAX_PURGES)
      .map(({ at, by, id, outcome, reason, system }) => ({
        by,
        changeId: id,
        outcome,
        reason: reason ?? null,
        startedAt: new Date(at).toISOString(),
        system,
      })),
    systems: systems.slice(0, COLLECTORS_MAX_SYSTEMS).map((row) => systemOf(row, now)),
  };
};
