import type { ConditionLevel } from '@heimdall/schema';
import type { SQL } from 'bun';

import { isMaintenanceNote } from '../lib/attention.ts';
import { joinStretches, stretchGapMs } from '../lib/axis-stretches.ts';
import { diskForecast, isQuietReading } from '../lib/disk-forecast.ts';
import type { DiskBands } from '../lib/disk-forecast.ts';
import { diskReading, resourceLevels } from '../lib/fleet-tile.ts';
import { isAsleep, vitalsCurrent } from '../lib/fleet.ts';
import { shownRunning } from '../lib/home-agents.ts';
import { homeFigures, pickAttention, servicesUnknown } from '../lib/home.ts';
import type { AxisStretch } from './activity-types.ts';
import type { AgentsSession, PeriodTotals } from './agents-overview-types.ts';
import { periodTotals, readRunningSessions } from './agents-overview.ts';
import type { Attention } from './attention-types.ts';
import { readConditionLimitsOf } from './condition-limits.ts';
import { readDiskTrendsOf } from './disk-trends.ts';
import type { FittedDiskTrend } from './disk-trends.ts';
import {
  ACTIVE_PROJECTS_PER_SYSTEM,
  BOARD_HISTORY_MS,
  DISKS_SHOWN,
  EXCEPTIONS_SHOWN,
  JOBS_SHOWN,
  PROJECTS_SHOWN,
} from './fleet-board-types.ts';
import type {
  DiskOutlook,
  FleetAgents,
  FleetBoard,
  FleetJob,
  FleetView,
  FleetSystemRow,
  FullestDisk,
  JobFigures,
  ProjectCost,
  ServiceFigures,
} from './fleet-board-types.ts';
import { BUCKET_MS, inSnapshot, readStretches } from './fleet-overview.ts';
import type { StretchRow } from './fleet-overview.ts';
import { readAgentWork } from './home-agents.ts';
import { readRecordedJobs } from './home-cards.ts';
import type { RecordedJob, TileGlance } from './home-types.ts';
import { readTilesAndUpdates } from './home.ts';
import type { ServiceCoverage } from './services.ts';

// `all` lifts the cap on the exceptions or the disk outlooks, for the page's
// links to every one it left out. `view` is the Systems section's view; only
// Trends reads Session stretches.
export type FleetInput = {
  all?: { disks?: boolean; exceptions?: boolean };
  now: number;
  timeZone?: string | undefined;
  unpaired: boolean;
  view?: FleetView | undefined;
};

// Each System's stretches as the shared axis draws them over `windowMs`: one
// bar per Harness for those closer than it tells apart (see joinStretches),
// so the page carries what the axis can show, however many Sessions ran.
const axisStretchesOf = (rows: readonly StretchRow[], windowMs: number) => {
  const gapMs = stretchGapMs(windowMs);
  const bySystem = Map.groupBy(rows, ({ system }) => system);
  return (system: string): AxisStretch[] =>
    joinStretches(
      (bySystem.get(system) ?? []).map((row) => ({
        endedAt: row.ended_at.getTime(),
        harness: row.harness,
        startedAt: row.started_at.getTime(),
      })),
      gapMs,
    );
};

const noJobs = (): JobFigures => ({
  due: 0,
  failing: 0,
  ok: 0,
  overdue: 0,
  total: 0,
  unknown: 0,
});
const noTotals = (): PeriodTotals => ({ pricedCostUsd: 0, requests: 0, unpricedRequests: 0 });

const addJob = (figures: JobFigures, { state }: Pick<RecordedJob, 'state'>): JobFigures => ({
  ...figures,
  [state]: figures[state] + 1,
  total: figures.total + 1,
});

// A System's Services by status. `coverage` is read with the same evidence as
// the counts, so up, down and unknown add up to the total; last known is a
// part of up, and restarted can sit beside any status.
const serviceFigures = (
  lane: TileGlance,
  coverage: ServiceCoverage | undefined,
): ServiceFigures => ({
  down: coverage?.down ?? 0,
  lastKnown: coverage?.lastKnown ?? 0,
  restarted: coverage?.restarted ?? 0,
  total: lane.services.total,
  unknown: coverage?.unknown ?? 0,
  up: lane.services.up,
});

// The mount the row's Disk meter reads, as a tile's meter picks it.
const meterDisk = (lane: TileGlance, items: readonly Attention[]): FullestDisk | undefined => {
  const disks = lane.latest?.disks ?? [];
  const reading = diskReading(disks, items);
  const disk = disks.find(({ mount }) => mount === reading?.mount);
  return disk === undefined || disk.totalBytes <= 0
    ? undefined
    : {
        mount: disk.mount,
        totalBytes: disk.totalBytes,
        usedBytes: disk.usedBytes,
        usedPercent: (disk.usedBytes / disk.totalBytes) * 100,
      };
};

// Each System's projects with a Session whose latest request is in the window,
// newest request first.
const activeProjects = (sessions: readonly AgentsSession[]) => {
  const bySystem = new Map<string, { at: number; name: string }[]>();
  for (const { lastRequestAt, project, system } of sessions) {
    if (project !== undefined) {
      bySystem.set(system, [...(bySystem.get(system) ?? []), { at: lastRequestAt, name: project }]);
    }
  }
  return (system: string) => {
    const names = [
      ...new Set(
        (bySystem.get(system) ?? []).toSorted((a, b) => b.at - a.at).map(({ name }) => name),
      ),
    ];
    return {
      names: names.slice(0, ACTIVE_PROJECTS_PER_SYSTEM),
      omitted: Math.max(0, names.length - ACTIVE_PROJECTS_PER_SYSTEM),
    };
  };
};

// Today's cost by project, the most expensive first; the rest are summed.
const projectCosts = (
  today: readonly AgentsSession[],
  running: readonly AgentsSession[],
): { omitted: FleetAgents['omitted']; projects: ProjectCost[] } => {
  const groups = new Map<string | undefined, AgentsSession[]>();
  for (const session of today) {
    groups.set(session.project, [...(groups.get(session.project) ?? []), session]);
  }
  const live = new Set(running.map(({ project }) => project));
  const all = [...groups].map(([project, sessions]): ProjectCost =>
    Object.assign(periodTotals(sessions), { project, running: live.has(project) }),
  );
  all.sort(
    (a, b) =>
      b.pricedCostUsd - a.pricedCostUsd ||
      b.requests - a.requests ||
      (a.project ?? '').localeCompare(b.project ?? ''),
  );
  const rest = all.slice(PROJECTS_SHOWN);
  return {
    omitted: {
      projects: rest.length,
      totals: rest.length === 0 ? noTotals() : periodTotals(rest),
    },
    projects: all.slice(0, PROJECTS_SHOWN),
  };
};

// A rollup bucket is dated by its start, so the newest one holding the System's
// newest sample begins up to a bucket before it; the outlook is then as of that
// sample, and counts from now while the System reports.
const asOfReading = (trend: FittedDiskTrend, newestSampleAt: number | undefined) =>
  newestSampleAt !== undefined && trend.lastAt >= newestSampleAt - BUCKET_MS
    ? Math.max(trend.lastAt, newestSampleAt)
    : trend.lastAt;

const outlookOf = (
  system: string,
  trend: FittedDiskTrend,
  bands: DiskBands | undefined,
  {
    level,
    newestSampleAt,
    now,
  }: { level: ConditionLevel | undefined; newestSampleAt: number | undefined; now: number },
): DiskOutlook => ({
  asOf: asOfReading(trend, newestSampleAt),
  forecast: diskForecast({
    bands,
    disk: { mount: trend.mount, totalBytes: trend.totalBytes, usedBytes: trend.latestUsedBytes },
    growth: trend.growth,
    sizeChanged: trend.sizeChanged,
  }),
  fromNewestReading: isQuietReading(asOfReading(trend, newestSampleAt), now),
  level,
  mount: trend.mount,
  spanMs: trend.spanMs,
  system,
  totalBytes: trend.totalBytes,
  usedBytes: trend.latestUsedBytes,
  usedPercent: trend.totalBytes > 0 ? (trend.latestUsedBytes / trend.totalBytes) * 100 : 0,
});

// Growing mounts by how soon they reach their next limit, then the rest by how
// full they are.
const daysToReach = (outlook: DiskOutlook) =>
  outlook.forecast.kind === 'growing' ? outlook.forecast.days : Number.POSITIVE_INFINITY;

const byOutlook = (a: DiskOutlook, b: DiskOutlook) =>
  daysToReach(a) - daysToReach(b) ||
  b.usedPercent - a.usedPercent ||
  a.system.localeCompare(b.system) ||
  a.mount.localeCompare(b.mount);

const toJob = ({
  at,
  exitStatus,
  lastRunAt,
  lastSuccess,
  name,
  state,
  system,
}: RecordedJob): FleetJob => ({
  at,
  exitStatus,
  lastRunAt,
  lastSuccess,
  name,
  state,
  system,
});

// The Fleet page at `now`: Home's snapshot (its tiles, Service counts, jobs and
// agent work) over six hours of CPU, with each open alert or warning, the Hub's
// limits, and disk outlooks. A fixed number of statements however many Systems,
// Services, jobs or Sessions there are, none reading a Session's every request
// or more than seven days of disk rollups. Call it inside a snapshot.
const readFleetSnapshot = async (sql: SQL, input: FleetInput): Promise<FleetBoard> => {
  const { all = {}, now, timeZone, unpaired, view = 'systems' } = input;
  const exceptionsShown = all.exceptions === true ? Number.POSITIVE_INFINITY : EXCEPTIONS_SHOWN;
  const disksShown = all.disks === true ? Number.POSITIVE_INFINITY : DISKS_SHOWN;
  const { coverage, tiles } = await readTilesAndUpdates(sql, {
    historyMs: BOARD_HISTORY_MS,
    now,
    unpaired,
  });
  const { attention, lanes } = tiles;
  const names = lanes.map(({ name }) => name);
  const trendsShown = view === 'trends' && names.length > 0;
  const [jobs, limitsOf, trends, work, zoneless, stretchRows] = await Promise.all([
    readRecordedJobs(sql, { attention, now }),
    names.length === 0 ? Promise.resolve(() => undefined) : readConditionLimitsOf(sql, names),
    readDiskTrendsOf(sql, { now, systems: names }),
    timeZone === undefined ? undefined : readAgentWork(sql, { now, timeZone }),
    // Running needs no time zone, so each row names its projects before the
    // viewer's zone is known.
    timeZone === undefined ? readRunningSessions(sql, { now }) : undefined,
    // Trends draws the paired Systems' Sessions on the rows' CPU window, in
    // this snapshot, so the chart and the counts above it share one clock.
    trendsShown ? readStretches(sql, { from: tiles.from, systems: names, to: now }) : undefined,
  ]);
  const stretchesOf =
    view === 'trends' ? axisStretchesOf(stretchRows ?? [], now - tiles.from) : () => undefined;
  const { lead, rest } = pickAttention(attention);
  const actionable = lead === undefined ? [] : [lead, ...rest];
  const successOf = new Map(
    jobs.map((job) => [JSON.stringify([job.system, job.name]), job.lastSuccess]),
  );
  const exceptions = actionable.slice(0, exceptionsShown).map((item) => ({
    item,
    lastSuccess:
      item.kind === 'job_failing' || item.kind === 'job_overdue'
        ? (successOf.get(JSON.stringify([item.system, item.subject])) ?? {
            kind: 'unreported' as const,
          })
        : undefined,
  }));
  const projectsOf = activeProjects(
    work?.agents.running ?? shownRunning(zoneless ?? [], Number.POSITIVE_INFINITY).shown,
  );
  const jobsOf = (system: string) =>
    jobs.filter((job) => job.system === system).reduce(addJob, noJobs());
  const openOf = (system: string) => ({
    alert: actionable.filter((item) => item.system === system && item.level === 'alert').length,
    warning: actionable.filter((item) => item.system === system && item.level === 'warning').length,
  });
  const systems = lanes.map((lane): FleetSystemRow => {
    const limits = limitsOf(lane.name);
    const newest = lane.latest;
    const items = attention.filter(
      (item) => item.system === lane.name && !item.unpaired && !isMaintenanceNote(item),
    );
    return {
      asleep: isAsleep(lane, now),
      cpu: lane.cpu,
      cpuLimitPercent: limits?.cpu.percent,
      disk: meterDisk(lane, items),
      gaps: lane.gaps,
      jobs: jobsOf(lane.name),
      lastSeenAt: lane.lastSeenAt,
      latest:
        newest === undefined
          ? undefined
          : {
              cpuBusyPercent: newest.cpuBusyPercent,
              current: vitalsCurrent(lane.lastSeenAt, newest.t, now),
              memoryUsedPercent: newest.memoryUsedPercent,
              t: newest.t,
            },
      levels: resourceLevels(items),
      memoryLimitPercent: limits?.memory.percent,
      name: lane.name,
      open: openOf(lane.name),
      projects: projectsOf(lane.name),
      services: serviceFigures(lane, coverage.get(lane.name)),
      silence: lane.silence,
      sleeps: lane.sleeps,
      status: lane.status,
      stretches: stretchesOf(lane.name),
    };
  });
  const figures = homeFigures(tiles);
  const unknown = servicesUnknown(tiles);
  const reporting = figures.awake;
  const asleep = lanes.filter((lane) => isAsleep(lane, now)).length;
  const neverSeen = lanes.filter(({ lastSeenAt }) => lastSeenAt === undefined).length;
  const outlooks = lanes
    .flatMap(({ latest, name }) =>
      (trends.get(name) ?? []).map((trend) =>
        outlookOf(name, trend, limitsOf(name)?.disk, {
          level: attention.find(
            (item) =>
              item.kind === 'low_disk' && item.system === name && item.subject === trend.mount,
          )?.level,
          newestSampleAt: latest?.t,
          now,
        }),
      ),
    )
    .toSorted(byOutlook);
  const agents: FleetAgents | undefined =
    work === undefined
      ? undefined
      : {
          latestRequestAt: work.agents.latestRequestAt,
          ...projectCosts(work.todaySessions, work.agents.running),
          running: work.agents.running.length,
          timeZone: work.agents.timeZone,
          today: work.agents.today,
          usualByNow: work.agents.usualByNow,
        };
  const open = { alert: 0, note: 0, warning: 0 };
  for (const { level, unpaired: off } of attention) {
    if (!off && level !== undefined) {
      open[level] += 1;
    }
  }
  return {
    agents,
    deliveryFailingSince: tiles.deliveryFailingSince,
    disks: {
      omitted: Math.max(0, outlooks.length - disksShown),
      outlook: outlooks.slice(0, disksShown),
      withoutForecast: outlooks.filter(({ forecast }) => forecast.kind === 'none').length,
    },
    exceptions: { omitted: actionable.length - exceptions.length, shown: exceptions },
    from: tiles.from,
    jobs: {
      omitted: Math.max(0, jobs.length - JOBS_SHOWN),
      recent: jobs.slice(0, JOBS_SHOWN).map(toJob),
    },
    now,
    summary: {
      jobs: jobs.reduce(addJob, noJobs()),
      open,
      running: agents?.running,
      services: {
        down: systems.reduce((sum, row) => sum + row.services.down, 0),
        lastKnown: systems.reduce((sum, row) => sum + row.services.lastKnown, 0),
        restarted: systems.reduce((sum, row) => sum + row.services.restarted, 0),
        total: figures.services,
        unknown,
        up: figures.servicesUp,
      },
      systems: {
        asleep,
        neverSeen,
        paired: lanes.length,
        reporting,
        stale: lanes.length - reporting - asleep - neverSeen,
      },
    },
    systems,
    unpaired: tiles.unpairedLanes.map(({ cpu, gaps, lastSeenAt, name }) => ({
      cpu,
      gaps,
      lastSeenAt,
      name,
    })),
    unpairedCount: tiles.unpairedCount,
  };
};

export const readFleetBoard = inSnapshot(readFleetSnapshot);
