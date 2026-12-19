import { ConditionLevelSchema, parseProcessSubject, parseUpdateSubject } from '@heimdall/schema';
import type { ConditionKind } from '@heimdall/schema';
import type { SQL } from 'bun';

import { packageLabel, systemArchitecture } from '../lib/package-names.ts';
import { aroundSpan } from '../lib/vitals-window.ts';
import { readAttention } from './attention.ts';
import type {
  ConditionDetail,
  ConditionSeries,
  LabelledPackage,
} from './condition-detail-types.ts';
import { readConditionLimits } from './condition-limits.ts';
import { readConditionTransitions } from './condition-transitions.ts';
import { readDiskTrends } from './disk-trends.ts';
import { bucketStart, inSnapshot, readDeliveryFailingSince } from './fleet-overview.ts';
import { conditionKind, field } from './hub-rows.ts';
import { readMemoryHoldersAsOf } from './memory-holders.ts';
import { readSilencedUntil } from './silences.ts';
import { settleAll } from './snapshot.ts';
import { parseUpdateObservations, pendingPackageOf } from './update-observations.ts';
import { readPlatform, readVitalsWindow } from './vitals-window.ts';

const DAY_MS = 24 * 60 * 60_000;

// The Hub numbers occurrences with a bigint; this many digits always fit one.
const MAX_ID_DIGITS = 18;

// The System and occurrence a Condition page asks for.
export const parseConditionDetailInput = (input: unknown): { name: string; id: string } => {
  const name = field(input, 'name');
  if (typeof name !== 'string' || name === '') {
    throw new Error('The request names no System.');
  }
  const id = field(input, 'id');
  if (typeof id !== 'string' || !new RegExp(`^\\d{1,${MAX_ID_DIGITS}}$`, 'u').test(id)) {
    throw new Error(`The Condition ${JSON.stringify(id)} is not an occurrence number.`);
  }
  return { id, name };
};

type OccurrenceRow = {
  cleared_at: Date | null;
  id: string;
  kind: string;
  latest_at: Date;
  latest_reason: string;
  level: string;
  raised_at: Date;
  subject: string;
};

// `cleared` when the window ends at the occurrence's clearing.
type Window = { cleared: boolean; from: number; to: number };

// The chart's window: 7 days of disk history, 24 hours of anything else.
const windowOf = (kind: ConditionKind, to: number, cleared: boolean): Window => ({
  cleared,
  from: to - (kind === 'low_disk' ? 7 * DAY_MS : DAY_MS),
  to,
});

// Readings whose bucket starts within the window; the first rollup bucket
// fetched may begin before it. A cleared window also leaves out the bucket it
// cleared in, which can hold readings from after the clearing.
const withinWindow = <Row extends { bucket: Date }>(rows: Row[], { cleared, from, to }: Window) =>
  rows.filter(
    (row) => row.bucket.getTime() >= from && (!cleared || row.bucket.getTime() < bucketStart(to)),
  );

// Rollup buckets overlapping the window: the one holding `from` through the
// one holding `to`.
const bucketsIn = ({ from, to }: Window) => [new Date(bucketStart(from)), new Date(to)] as const;

const diskSeries = async (
  sql: SQL,
  { mount, system, window }: { mount: string; system: string; window: Window },
): Promise<ConditionSeries> => {
  const [first, last] = bucketsIn(window);
  const rows: { bucket: Date; total: number; used: number }[] = await sql`
    SELECT bucket, used_max::float8 AS used, total_max::float8 AS total
    FROM disk_rollups
    WHERE system = ${system} AND mount = ${mount} AND bucket >= ${first} AND bucket <= ${last}
    ORDER BY bucket
  `;
  return {
    kind: 'disk',
    points: withinWindow(rows, window).map((row) => ({
      t: row.bucket.getTime(),
      totalBytes: row.total,
      usedBytes: row.used,
    })),
  };
};

// Busy CPU or used memory as a percentage, averaged over each bucket.
const percentSeries = async (
  sql: SQL,
  { kind, system, window }: { kind: 'high_cpu' | 'high_memory'; system: string; window: Window },
): Promise<ConditionSeries> => {
  const [first, last] = bucketsIn(window);
  const rows: { bucket: Date; percent: number | null }[] =
    kind === 'high_cpu'
      ? await sql`
          SELECT bucket, (cpu_busy_sum / samples)::float8 AS percent
          FROM vitals_rollups
          WHERE system = ${system} AND bucket >= ${first} AND bucket <= ${last}
          ORDER BY bucket
        `
      : await sql`
          SELECT bucket,
                 (memory_used_sum / samples / NULLIF(memory_total_max, 0) * 100)::float8 AS percent
          FROM vitals_rollups
          WHERE system = ${system} AND bucket >= ${first} AND bucket <= ${last}
          ORDER BY bucket
        `;
  return {
    kind: 'percent',
    points: withinWindow(rows, window).map((row) => ({
      percent: row.percent,
      t: row.bucket.getTime(),
    })),
  };
};

// One process lifetime's CPU: the busiest reading in each bucket among the
// samples whose top processes include that boot, PID, start, and name. Buckets
// where it was not among the top have no point.
const coresSeries = async (
  sql: SQL,
  { subject, system, window }: { subject: string; system: string; window: Window },
): Promise<ConditionSeries | undefined> => {
  const identity = parseProcessSubject(subject);
  if (identity === undefined) {
    return undefined;
  }
  const [first, last] = bucketsIn(window);
  const rows: { bucket: Date; cores: number }[] = await sql`
    SELECT date_bin('5 minutes', s.t, timestamptz '2000-01-01 00:00:00+00') AS bucket,
           max((e->>'cpuCores')::float8) AS cores
    FROM vitals_samples s
    CROSS JOIN LATERAL jsonb_array_elements(s.processes->'top') e
    WHERE s.system = ${system} AND s.t >= ${first} AND s.t <= ${last}
      AND s.processes->>'bootId' = ${identity.bootId}
      AND (e->>'pid')::bigint = ${identity.pid}
      AND e->>'start' = ${identity.start}
      AND e->>'name' = ${identity.name}
    GROUP BY 1
    ORDER BY 1
  `;
  return {
    kind: 'cores',
    points: withinWindow(rows, window).map((row) => ({
      cores: row.cores,
      t: row.bucket.getTime(),
    })),
  };
};

type SeriesRead = { subject: string; system: string; window: Window };

// How each kind that charts its own culprit reads it. Every other kind has
// nothing of its own to chart and shows the System's Vitals around it instead.
const SERIES_READERS: Partial<
  Record<ConditionKind, (sql: SQL, read: SeriesRead) => Promise<ConditionSeries | undefined>>
> = {
  high_cpu: (sql, { system, window }) => percentSeries(sql, { kind: 'high_cpu', system, window }),
  high_memory: (sql, { system, window }) =>
    percentSeries(sql, { kind: 'high_memory', system, window }),
  hot_process: coresSeries,
  low_disk: (sql, { subject, system, window }) =>
    diskSeries(sql, { mount: subject, system, window }),
};

// The packages the Hub holds as pending in the package source an open
// pending_update Condition names, security updates first.
//
// One statement reads the packages and, for APT, what decides their labels: the
// System's own dpkg architecture, by the installed census of its APT sources,
// else by what its Collector reports (as Maintenance decides it). One statement
// is one snapshot, so a Report landing mid-read cannot let one pass's census
// label another pass's packages.
export const readPackages = async (
  sql: SQL,
  { subject, system }: { subject: string; system: string },
): Promise<LabelledPackage[]> => {
  const source = parseUpdateSubject(subject);
  if (source === undefined) {
    return [];
  }
  // Only APT names carry an architecture to hide.
  const isApt = source.manager === 'apt';
  const [read]: {
    collector_arch: string | null;
    packages: {
      name: string;
      pending_update: unknown;
      security_since: string | null;
    }[];
    sources: unknown[];
  }[] = await sql`
    SELECT
      (SELECT coalesce(
         jsonb_agg(
           jsonb_build_object(
             'name', name, 'pending_update', pending_update, 'security_since', security_since
           ) ORDER BY security_since IS NULL, name
         ), '[]'::jsonb)
       FROM update_subjects
       WHERE system = ${system} AND manager = ${source.manager} AND installation = ${source.installation}
      ) AS packages,
      (SELECT coalesce(jsonb_agg(observation), '[]'::jsonb)
       FROM update_managers WHERE ${isApt} AND system = ${system} AND NOT withdrawn
      ) AS sources,
      (SELECT collector_arch FROM systems WHERE ${isApt} AND name = ${system}) AS collector_arch
  `;
  // A SELECT with no FROM returns exactly one row; this only narrows the type.
  if (read === undefined) {
    return [];
  }
  const census = parseUpdateObservations(read.sources).flatMap((observation) =>
    observation.manager === 'apt' ? (observation.installed?.names ?? []) : [],
  );
  const own = systemArchitecture(census, read.collector_arch);
  return read.packages.map((row) =>
    Object.assign(
      pendingPackageOf({
        ...row,
        security_since: row.security_since === null ? null : new Date(row.security_since),
      }),
      packageLabel(row.name, source.manager, own),
    ),
  );
};

// The open occurrence's attention item, the way the System page builds it.
const readOpenAttention = async (
  sql: SQL,
  { id, name, now }: { id: string; name: string; now: number },
) => {
  const [system]: { paired: boolean }[] = await sql`
    SELECT EXISTS (SELECT 1 FROM paired_systems WHERE system = ${name}) AS paired
  `;
  const items = await readAttention(sql, {
    now,
    systems: [{ name, paired: system?.paired === true }],
  });
  return items.find((item) => item.conditionId === id);
};

// The time of System `system`'s newest sample at or before `now`, or undefined
// when it has none. Read-only.
const readNewestSampleAt = async (
  sql: SQL,
  { now, system }: { now: number; system: string },
): Promise<number | undefined> => {
  const [row]: { t: Date | null }[] = await sql`
    SELECT max(t) AS t FROM vitals_samples WHERE system = ${system} AND t <= ${new Date(now)}
  `;
  return row?.t?.getTime() ?? undefined;
};

// A delivery can span several occurrences of the same Condition. The recovery
// links to the last one, even when the push went out during the first.
const readAlerts = async (
  sql: SQL,
  {
    clearedAt,
    kind,
    now,
    raisedAt,
    subject,
    system,
  }: {
    clearedAt: Date | null;
    kind: string;
    now: number;
    raisedAt: Date;
    subject: string;
    system: string;
  },
): Promise<ConditionDetail['delivery']['alerts']> => {
  const rows: { pushed_at: Date; recovered_at: Date | null }[] = await sql`
    SELECT pushed_at, recovered_at FROM deliveries
    WHERE system = ${system} AND kind = ${kind} AND subject = ${subject}
      AND pushed_at <= ${clearedAt ?? new Date(now)}
      AND (closed_at IS NULL OR closed_at >= ${raisedAt})
    ORDER BY pushed_at, id
  `;
  return rows.map((row) => ({
    pushedAt: row.pushed_at.getTime(),
    recoveredAt: row.recovered_at?.getTime(),
  }));
};

// One Condition occurrence of a System, with its history of transitions, the
// evidence and next steps while it is open, the limits the Hub judges by now,
// the readings around it, what became of its alerts, and for high memory the
// processes holding the most. Undefined when the System has no such
// occurrence. Read-only; call it inside a snapshot, as readConditionDetail and
// Home do, so the occurrence and its evidence agree.
export const readConditionDetailSnapshot = async (
  sql: SQL,
  { id, name, now }: { id: string; name: string; now: number },
): Promise<ConditionDetail | undefined> => {
  const [row]: OccurrenceRow[] = await sql`
    SELECT id, kind, subject, level, raised_at, latest_at, latest_reason, cleared_at
    FROM conditions
    WHERE id = ${id}::bigint AND system = ${name}
  `;
  if (row === undefined) {
    return undefined;
  }
  const kind = conditionKind(row.kind);
  const clearedAt = row.cleared_at?.getTime();
  const window = windowOf(kind, clearedAt ?? now, clearedAt !== undefined);
  const readSeries = SERIES_READERS[kind];
  const [
    transitions,
    limits,
    series,
    attention,
    packages,
    platform,
    memoryHolders,
    diskTrends,
    newestSampleAt,
    alerts,
    silenced,
    failingSince,
  ] = await settleAll([
    readConditionTransitions(sql, [row]),
    readConditionLimits(sql, name),
    readSeries?.(sql, { subject: row.subject, system: name, window }),
    clearedAt === undefined ? readOpenAttention(sql, { id: row.id, name, now }) : undefined,
    clearedAt === undefined && kind === 'pending_update'
      ? readPackages(sql, { subject: row.subject, system: name })
      : undefined,
    readPlatform(sql, name),
    // The chart's newest sample: the System's newest while open.
    kind === 'high_memory'
      ? readMemoryHoldersAsOf(sql, { at: clearedAt, system: name })
      : undefined,
    kind === 'low_disk' && clearedAt === undefined
      ? readDiskTrends(sql, { mount: row.subject, now, system: name })
      : undefined,
    kind === 'low_disk' && clearedAt === undefined
      ? readNewestSampleAt(sql, { now, system: name })
      : undefined,
    readAlerts(sql, {
      clearedAt: row.cleared_at,
      kind: row.kind,
      now,
      raisedAt: row.raised_at,
      subject: row.subject,
      system: name,
    }),
    readSilencedUntil(sql, { now, systems: [name] }),
    readDeliveryFailingSince(sql),
  ]);
  const vitals =
    readSeries === undefined
      ? await readVitalsWindow(sql, {
          ...aroundSpan({ from: row.raised_at.getTime(), to: clearedAt ?? now }, now),
          limits,
          now,
          platform,
          system: name,
        })
      : undefined;
  return {
    attention,
    clearedAt,
    delivery: { alerts, failingSince, silencedUntil: silenced.get(name) },
    diskTrend: diskTrends?.map(
      ({ mount, growth, spanMs, sizeChanged, latestUsedBytes, totalBytes, lastAt }) => ({
        daysUntilFull:
          growth !== undefined && growth.bytesPerDay > 0 && totalBytes > 0
            ? Math.max(0, totalBytes - latestUsedBytes) / growth.bytesPerDay
            : undefined,
        growth,
        mount,
        // The System page dates its disks from the newest sample, not the start
        // of the newest 5-minute disk bucket, so the two pages judge quiet alike.
        newestSampleAt: newestSampleAt ?? lastAt,
        sizeChanged,
        spanMs,
      }),
    )[0],
    from: window.from,
    id: row.id,
    kind,
    latestAt: row.latest_at.getTime(),
    latestReason: row.latest_reason,
    level: ConditionLevelSchema.parse(row.level),
    limits,
    memoryHolders,
    packages,
    platform,
    raisedAt: row.raised_at.getTime(),
    series,
    subject: row.subject,
    system: name,
    to: window.to,
    transitions: transitions.get(row.id) ?? [],
    vitals,
  };
};

// One Condition occurrence, opened, read in one snapshot.
export const readConditionDetail = inSnapshot(readConditionDetailSnapshot);
