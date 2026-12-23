import { COLLECTOR_USAGE_MAX_GAPS, SYSTEM_MAX_DISKS, SYSTEM_MAX_SERVICES } from '@heimdall/schema';
import type {
  CollectorUsageQuery,
  CollectorUsageRead,
  ServiceCheck,
  SystemJobsQuery,
  SystemJobsRead,
  SystemServicesQuery,
  SystemServicesRead,
  SystemVitalsQuery,
  SystemVitalsRead,
} from '@heimdall/schema';
import type { SQL } from 'bun';

import { bucketFor } from '../lib/bucket-width.ts';
import { currentServiceStatus } from '../lib/services.ts';
import { MAX_POINTS, ROLLUP_MS } from '../lib/vitals-window.ts';
import { readLatestUsage, readUsageBuckets } from './collector-usage.ts';
import { readConditionLimits } from './condition-limits.ts';
import { RANGE_MS } from './fleet-overview-types.ts';
import { findGaps, laneStatus } from './fleet-overview.ts';
import { byCheck } from './hub-rows.ts';
import { readJobEvidence, readRunCounts } from './jobs.ts';
import { instantOf } from './read-answer.ts';
import { readRetention } from './retention.ts';
import { readStopWindow } from './service-stops.ts';
import { currentChecks, latestServiceEvidence, serviceSubjects } from './services.ts';
import { readSnapshot } from './snapshot.ts';
import type { JobRun } from './system-detail-types.ts';
import { readLatestSample, readSystemRow } from './system-detail.ts';
import { readVitalsBuckets } from './vitals-window.ts';

const DAY_MS = 86_400_000;

const iso = (ms: number) => new Date(ms).toISOString();

type System = NonNullable<Awaited<ReturnType<typeof readSystemRow>>>;
const header = (system: string, row: System, now: number) => ({
  lastSeenAt: row.last_seen_at?.toISOString() ?? null,
  now: iso(now),
  sleeps: row.sleeps ?? false,
  status: laneStatus({
    hasOpenCondition: row.needs_attention,
    lastSeenAt: row.last_seen_at?.getTime(),
    now,
    paired: row.paired,
    sleeps: row.sleeps ?? false,
  }),
  system,
});

// Read the status and the evidence it describes at one instant. Undefined
// means no such System, and a string explains a refused query.
const onSystem =
  <Query extends { system: string }, Read>(
    read: (tx: SQL, row: System, now: number, query: Query) => Promise<Read | string>,
  ) =>
  (sql: SQL, { now, query }: { now: number; query: Query }): Promise<Read | string | undefined> =>
    readSnapshot(sql, async (tx) => {
      const row = await readSystemRow(tx, query.system);
      return row === undefined ? undefined : read(tx, row, now, query);
    });

// The window a query asks for: `range` wide, by default 12 hours, ending at
// `until` or `now`, never past `now`; a string explains a refused query.
const windowOf = async (
  tx: SQL,
  { range = '12h', until }: { range?: SystemVitalsQuery['range']; until?: string | undefined },
  now: number,
): Promise<{ from: number; to: number } | string> => {
  const end = until === undefined ? now : instantOf(until)?.getTime();
  if (end === undefined) {
    return 'Give until as an ISO 8601 date and time, such as 2026-10-24T07:40:05Z.';
  }
  const to = Math.min(now, end);
  const from = to - RANGE_MS[range];
  const { rollupDays } = (await readRetention(tx)).windows;
  // The widest range ending now is always one to ask for, however little is kept.
  if (from < now - Math.max(rollupDays * DAY_MS, RANGE_MS[range])) {
    return `The window starts more than ${rollupDays.toLocaleString('en-US')} days ago, before the Vitals the Hub keeps.`;
  }
  return { from, to };
};

export const readSystemVitals = onSystem<SystemVitalsQuery, SystemVitalsRead>(
  async (tx, row, now, query) => {
    const { system, range = '12h' } = query;
    const window = await windowOf(tx, query, now);
    if (typeof window === 'string') {
      return window;
    }
    const { from, to } = window;
    const [latest] = await readLatestSample(tx, system);
    const { rows, limits, bucketMs, source } = await readVitalsBuckets(tx, {
      from,
      limits: await readConditionLimits(tx, system),
      now,
      platform: row.collector_platform ?? undefined,
      system,
      to,
    });
    const gaps = findGaps(
      rows.map(({ bucket }) => bucket.getTime()),
      { from, now: to, widthMs: bucketMs },
    );
    return {
      ...header(system, row, now),
      cpuCores: row.cpu_cores,
      gaps: gaps.map((gap) => ({ from: iso(gap.from), to: iso(gap.to) })),
      latest:
        latest === undefined
          ? null
          : {
              at: latest.t.toISOString(),
              cpuBusyPercent: latest.cpu_busy_percent,
              disks: latest.disks
                .slice(0, SYSTEM_MAX_DISKS)
                .map(({ mount, usedBytes, totalBytes }) => ({ mount, totalBytes, usedBytes })),
              load: [latest.load_1, latest.load_5, latest.load_15],
              memoryTotalBytes: latest.memory_total_bytes,
              memoryUsedBytes: latest.memory_used_bytes,
              uptimeSeconds: latest.uptime_seconds,
            },
      limits: {
        cpuPercent: limits.cpuPercent ?? null,
        memoryPercent: limits.memoryPercent ?? null,
      },
      omitted: { disks: Math.max(0, (latest?.disks.length ?? 0) - SYSTEM_MAX_DISKS) },
      points: rows.map(({ bucket, cpu, memory, load, samples }) => ({
        at: bucket.toISOString(),
        cpuPercent: cpu,
        load1: load,
        memoryPercent: memory,
        samples,
      })),
      window: { bucketMs, from: iso(from), range, source, to: iso(to) },
    };
  },
);

// The Collector's own CPU and resident memory over the window, read with the
// Collectors page's reader from the 5-minute rollups, in buckets wide enough
// for at most 181 points: the page's 5 minutes up to 12 h, wider beyond.
export const readCollectorUsage = onSystem<CollectorUsageQuery, CollectorUsageRead>(
  async (tx, row, now, query) => {
    const { system, range = '12h' } = query;
    const window = await windowOf(tx, query, now);
    if (typeof window === 'string') {
      return window;
    }
    const { from, to } = window;
    const bucketMs = Math.max(ROLLUP_MS, bucketFor(to - from, MAX_POINTS));
    const [buckets, latest] = await Promise.all([
      readUsageBuckets(tx, { from, name: system, to, widthMs: bucketMs }),
      readLatestUsage(tx, system),
    ]);
    const gaps = findGaps(
      buckets.map(({ t }) => t),
      { from, now: to, widthMs: bucketMs },
    );
    return {
      ...header(system, row, now),
      cpuCores: row.cpu_cores,
      gaps: gaps
        .slice(0, COLLECTOR_USAGE_MAX_GAPS)
        .map((gap) => ({ from: iso(gap.from), to: iso(gap.to) })),
      latest:
        latest === undefined
          ? null
          : { at: iso(latest.t), cpuPercent: latest.cpuPercent, rssBytes: latest.rssBytes },
      omitted: { gaps: Math.max(0, gaps.length - COLLECTOR_USAGE_MAX_GAPS) },
      points: buckets.map((bucket) => ({
        at: iso(bucket.t),
        cpuPercent: { average: bucket.cpuAverage, highest: bucket.cpuHigh },
        rssBytes: { average: bucket.rssAverage, highest: bucket.rssHigh },
        samples: bucket.samples,
      })),
      window: { bucketMs, from: iso(from), range, to: iso(to) },
    };
  },
);

type Service = SystemServicesRead['services'][number];
type Condition = NonNullable<Service['down']>;
type ServiceRow = {
  name: string;
  supervisor: Service['supervisor'];
  version: string | null;
  latest_stop_at: Date | null;
  down_id: string | null;
  down_since: Date | null;
  down_reason: string | null;
  restart_id: string | null;
  restart_since: Date | null;
  restart_reason: string | null;
};
const conditionOf = (
  id: string | null,
  since: Date | null,
  reason: string | null,
): Condition | null =>
  id === null || since === null || reason === null
    ? null
    : { id, raisedAt: since.toISOString(), reason };

const rank = (item: Service) => {
  if (item.down) {
    return 0;
  }
  if (item.restarted) {
    return 1;
  }
  return item.status === 'unknown' ? 2 : 3;
};

export const readSystemServices = onSystem<SystemServicesQuery, SystemServicesRead>(
  async (tx, row, now, { system, range = '24h', service }) => {
    const from = now - RANGE_MS[range];
    const [held]: { received_at: Date; services: ServiceCheck[] | null }[] = await tx`
      SELECT received_at, services FROM check_sets WHERE system = ${system}
    `;
    const current = currentChecks(
      { checks_received_at: held?.received_at ?? null, last_seen_at: row.last_seen_at },
      now,
    );
    // Read the check set once instead of returning a copy with every Service.
    const checks = Map.groupBy(held?.services ?? [], (check) => check.service);
    const rows: ServiceRow[] = await tx`
      SELECT r.name, CASE WHEN m.name IS NOT NULL THEN coalesce(m.record->>'supervisor', 'none') END AS supervisor,
        installed.version, stop.stopped_at AS latest_stop_at,
        down.id AS down_id, down.raised_at AS down_since, down.latest_reason AS down_reason,
        note.id AS restart_id, note.raised_at AS restart_since, note.latest_reason AS restart_reason
      FROM (
        ${serviceSubjects(tx, system)}
        UNION
        (SELECT system, service FROM service_stops
         WHERE system = ${system} AND service = ${service ?? null} LIMIT 1)
      ) r
      LEFT JOIN mirrored_records m ON m.system = r.system AND m.kind = 'service' AND m.name = r.name
      ${latestServiceEvidence(tx)}
      WHERE (${service ?? null}::text IS NULL OR r.name = ${service ?? null})
    `;
    if (service !== undefined && rows.length === 0) {
      return `The Hub holds no Service named ${JSON.stringify(service)} on System ${JSON.stringify(system)}.`;
    }
    const { counts, stops, omitted } = await readStopWindow(tx, { from, service, system, to: now });
    const services = rows
      .map((r): Service => {
        const down = conditionOf(r.down_id, r.down_since, r.down_reason);
        const restarted = conditionOf(r.restart_id, r.restart_since, r.restart_reason);
        const list = checks.get(r.name) ?? [];
        return {
          checks: list.toSorted(byCheck).map(({ check, state, detail, since }) => ({
            check,
            detail,
            since: iso(since),
            state,
          })),
          down,
          latestStopAt: r.latest_stop_at?.toISOString() ?? null,
          recorded: r.supervisor !== null,
          restarted,
          service: r.name,
          status: currentServiceStatus(current ? list : [], down !== null),
          stopsInWindow: counts.get(r.name) ?? 0,
          supervisor: r.supervisor,
          version: r.version,
        };
      })
      .toSorted(
        (a, b) =>
          rank(a) - rank(b) || Number(a.service > b.service) - Number(a.service < b.service),
      );
    return {
      ...header(system, row, now),
      checksAt: held?.received_at.toISOString() ?? null,
      omitted: { services: Math.max(0, services.length - SYSTEM_MAX_SERVICES), stops: omitted },
      services: services.slice(0, SYSTEM_MAX_SERVICES),
      stops,
      window: { from: iso(from), range, to: iso(now) },
    };
  },
);

const runOf = ({ started, finished, exitStatus }: JobRun) => ({
  exitStatus,
  finishedAt: iso(finished),
  startedAt: iso(started),
});
const isoOrNull = (time: number | undefined) => (time === undefined ? null : iso(time));

export const readSystemJobs = onSystem<SystemJobsQuery, SystemJobsRead>(
  async (tx, row, now, query) => {
    const { system, job } = query;
    const { jobs, conditionFor, omitted, runsFor } = await readJobEvidence(tx, now, query);
    if (job !== undefined && jobs.length === 0) {
      return `The Hub holds no job named ${JSON.stringify(job)} on System ${JSON.stringify(system)}.`;
    }
    const [set]: { received_at: Date; unreadable: string[]; over_budget_bytes: string | null }[] =
      await tx`
        SELECT received_at, unreadable, over_budget_bytes FROM run_sets WHERE system = ${system}
      `;
    const unreadable = new Set(set?.unreadable);
    const counts = await readRunCounts(tx, system, jobs);
    return {
      ...header(system, row, now),
      jobs: jobs.map((item) => {
        const condition = (kind: 'job_failing' | 'job_overdue') => {
          const held = conditionFor(item, kind);
          return held === undefined
            ? null
            : conditionOf(held.id, held.raised_at, held.latest_reason);
        };
        const runs = runsFor(item);
        return {
          failing: condition('job_failing'),
          graceMinutes: item.graceMinutes,
          job: item.name,
          latestRun: item.latestRun === undefined ? null : runOf(item.latestRun),
          missed:
            item.strip
              ?.filter((cell) => cell.kind === 'missed')
              .toReversed()
              .map((cell) => iso(cell.at)) ?? null,
          nextDueAt: isoOrNull(item.nextDue),
          omittedRuns: runs === undefined ? null : (counts.get(item.name) ?? 0) - runs.length,
          overdue: condition('job_overdue'),
          runs: runs?.map(runOf) ?? null,
          runsKnown: set?.over_budget_bytes === null && !unreadable.has(item.name),
          state: item.state,
          stateSince: isoOrNull(item.at),
          wasDueAt: isoOrNull(item.wasDueAt),
        };
      }),
      omitted: { jobs: omitted },
      runsAt: set?.received_at.toISOString() ?? null,
      timeZone: row.time_zone,
    };
  },
);
