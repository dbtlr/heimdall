import { ConditionLevelSchema } from '@heimdall/schema';
import type { SQL } from 'bun';

import { selection } from '../lib/collectors.ts';
import type { CollectorUsage } from './collector-usage-types.ts';
import { readCollectorUsageSnapshot } from './collector-usage.ts';
import type {
  CollectorCondition,
  CollectorRow,
  CollectorsRead,
  FirstReport,
} from './collectors-types.ts';
import type { Range } from './fleet-overview-types.ts';
import { readSnapshot } from './snapshot.ts';

type Row = {
  name: string;
  paired_at: Date | null;
  pairing_id: string | null;
  first_report_at: Date | null;
  first_report_unknown: boolean | null;
  last_report_at: Date | null;
  last_seen_at: Date | null;
  collector_version: string | null;
  collector_platform: string | null;
  collector_arch: string | null;
  clock_offset_ms: number | null;
  clock_offset_at: Date | null;
  sleeps: boolean | null;
  spool_bytes: string | null;
  spool_oldest_at: Date | null;
  replacement_expires_at: Date | null;
  replacement_id: string | null;
  silenced_until: Date | null;
};

type ConditionRow = {
  id: string;
  system: string;
  kind: 'system_stale' | 'reports_rejected';
  level: string;
  raised_at: Date;
  latest_at: Date;
  latest_reason: string;
};

const ms = (at: Date | null) => at?.getTime();

const firstReportOf = (row: Row): FirstReport | undefined => {
  if (row.paired_at === null) {
    return undefined;
  }
  // An older Hub's redemption leaves the pairing before's first Report, earlier
  // than paired_at; that Hub may have accepted this pairing's first since.
  if (row.first_report_at !== null && row.first_report_at >= row.paired_at) {
    return { at: row.first_report_at.getTime(), kind: 'at' };
  }
  return row.first_report_unknown === true || row.first_report_at !== null
    ? { kind: 'unknown' }
    : { kind: 'pending' };
};

const conditionOf = (row: ConditionRow | undefined): CollectorCondition | undefined =>
  row === undefined
    ? undefined
    : {
        id: row.id,
        latestAt: row.latest_at.getTime(),
        level: ConditionLevelSchema.parse(row.level),
        raisedAt: row.raised_at.getTime(),
        reason: row.latest_reason,
      };

// Every paired System and every unpaired one with history, its pairing, its
// Collector's latest facts, and the Hub's open stale and rejection
// Conditions, with the Pairing codes waiting for Systems that hold no token.
// Only a code's id, System and expiry are selected, never its digest, nor a
// token's. Read inside a snapshot, as readCollectors does.
export const readCollectorsSnapshot = async (sql: SQL, now: number): Promise<CollectorsRead> => {
  const at = new Date(now);
  const rows: Row[] = await sql`
    SELECT coalesce(p.system, s.name) AS name, p.paired_at,
      p.id::text AS pairing_id, p.first_report_at,
      p.first_report_unknown, s.last_report_at, s.last_seen_at, s.collector_version,
      s.collector_platform, s.collector_arch, s.clock_offset_ms::float8 AS clock_offset_ms,
      s.clock_offset_at, s.sleeps,
      t.spool_bytes::text, t.spool_oldest_at, c.expires_at AS replacement_expires_at,
      c.id::text AS replacement_id, q.until AS silenced_until
    FROM paired_systems p
    FULL JOIN systems s ON s.name = p.system
    LEFT JOIN transcript_sources t ON t.system = coalesce(p.system, s.name)
    LEFT JOIN pairing_codes c ON c.system = p.system AND c.expires_at > ${at}
    LEFT JOIN silences q ON q.system = p.system AND q.until > ${at}
    ORDER BY p.system IS NULL, 1`;
  const conditions: ConditionRow[] = await sql`
    SELECT id::text, system, kind, level, raised_at, latest_at, latest_reason FROM conditions
    WHERE cleared_at IS NULL AND kind IN ('system_stale', 'reports_rejected') AND subject = ''`;
  const codes: { id: string; system: string; expires_at: Date }[] = await sql`
    SELECT c.id::text, c.system, c.expires_at FROM pairing_codes c
    WHERE c.expires_at > ${at}
      AND NOT EXISTS (SELECT 1 FROM paired_systems p WHERE p.system = c.system)
    ORDER BY c.expires_at, c.system`;
  const open = (system: string, kind: ConditionRow['kind']) =>
    conditionOf(conditions.find((c) => c.system === system && c.kind === kind));
  const collectors = rows.map((row): CollectorRow => ({
    arch: row.collector_arch ?? undefined,
    clockOffsetAt: ms(row.clock_offset_at),
    clockOffsetMs: row.clock_offset_ms ?? undefined,
    firstReport: firstReportOf(row),
    lastReportAt: ms(row.last_report_at),
    lastSeenAt: ms(row.last_seen_at),
    name: row.name,
    pairedAt: ms(row.paired_at),
    pairingId: row.pairing_id ?? undefined,
    platform: row.collector_platform ?? undefined,
    rejected: row.paired_at === null ? undefined : open(row.name, 'reports_rejected'),
    replacementExpiresAt: ms(row.replacement_expires_at),
    replacementId: row.replacement_id ?? undefined,
    silencedUntil: ms(row.silenced_until),
    sleeps: row.sleeps === true,
    spool:
      row.spool_bytes === null
        ? undefined
        : { bytes: Number(row.spool_bytes), oldestAt: ms(row.spool_oldest_at) },
    stale: row.paired_at === null ? undefined : open(row.name, 'system_stale'),
    version: row.collector_version ?? undefined,
  }));
  return {
    collectors,
    newSystemCodes: codes.map((c) => ({
      expiresAt: c.expires_at.getTime(),
      id: c.id,
      system: c.system,
    })),
    now,
  };
};

export const readCollectors = (sql: SQL, now: number): Promise<CollectorsRead> =>
  readSnapshot(sql, (tx) => readCollectorsSnapshot(tx, now));

// The Collectors page: every Collector, and the selected one's own use over
// `range`, the one `system` names, else the one the page selects by default,
// in one snapshot. The long ranges' buckets follow `timeZone`, the viewer's.
export const readCollectorsPage = (
  sql: SQL,
  {
    now,
    range,
    system,
    timeZone,
  }: { now: number; range: Range; system: string | undefined; timeZone: string | undefined },
): Promise<CollectorsRead & { usage?: CollectorUsage | undefined }> =>
  readSnapshot(sql, async (tx) => {
    const read = await readCollectorsSnapshot(tx, now);
    const row = selection(read, system)?.row;
    return {
      ...read,
      usage:
        row === undefined
          ? undefined
          : await readCollectorUsageSnapshot(tx, { name: row.name, now, range, timeZone }),
    };
  });
