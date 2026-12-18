import type { SQL } from 'bun';

import { diskForecast, isQuietReading } from '../lib/disk-forecast.ts';
import type { DiskBands } from '../lib/disk-forecast.ts';
import { isAsleep } from '../lib/fleet.ts';
import { shownRunning } from '../lib/home-agents.ts';
import { homeFigures, pickAttention, servicesUnknown } from '../lib/home.ts';
import type { AgentsSession, PeriodTotals } from './agents-overview-types.ts';
import { periodTotals, readRunningSessions } from './agents-overview.ts';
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
  FleetSystemRow,
  FullestDisk,
  JobFigures,
  ProjectCost,
  ServiceFigures,
} from './fleet-board-types.ts';
import { QUIET_AFTER_MS } from './fleet-overview-types.ts';
import { inSnapshot } from './fleet-overview.ts';
import { readAgentWork } from './home-agents.ts';
import { readRecordedJobs } from './home-cards.ts';
import type { RecordedJob, TileGlance } from './home-types.ts';
import { readTilesAndUpdates } from './home.ts';
import type { ServiceCoverage } from './services.ts';

export type FleetInput = { now: number; timeZone?: string | undefined; unpaired: boolean };

const noJobs = (): JobFigures => ({ due: 0, failing: 0, ok: 0, overdue: 0, total: 0 });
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

const fullestDisk = (lane: TileGlance): FullestDisk | undefined =>
  lane.latest?.disks
    .filter(({ totalBytes }) => totalBytes > 0)
    .map((disk) => ({
      mount: disk.mount,
      totalBytes: disk.totalBytes,
      usedBytes: disk.usedBytes,
      usedPercent: (disk.usedBytes / disk.totalBytes) * 100,
    }))
    .toSorted((a, b) => b.usedPercent - a.usedPercent || a.mount.localeCompare(b.mount))[0];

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

const outlookOf = (
  system: string,
  trend: FittedDiskTrend,
  bands: DiskBands | undefined,
  now: number,
): DiskOutlook => ({
  asOf: trend.lastAt,
  forecast: diskForecast({
    bands,
    disk: { mount: trend.mount, totalBytes: trend.totalBytes, usedBytes: trend.latestUsedBytes },
    growth: trend.growth,
    sizeChanged: trend.sizeChanged,
  }),
  fromNewestReading: isQuietReading(trend.lastAt, now),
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
  const { now, timeZone, unpaired } = input;
  const { coverage, tiles } = await readTilesAndUpdates(sql, {
    historyMs: BOARD_HISTORY_MS,
    now,
    unpaired,
  });
  const { attention, lanes } = tiles;
  const names = lanes.map(({ name }) => name);
  const [jobs, limitsOf, trends, work, zoneless] = await Promise.all([
    readRecordedJobs(sql, { attention, now }),
    names.length === 0 ? Promise.resolve(() => undefined) : readConditionLimitsOf(sql, names),
    readDiskTrendsOf(sql, { now, systems: names }),
    timeZone === undefined ? undefined : readAgentWork(sql, { now, timeZone }),
    // Running needs no time zone, so each row names its projects before the
    // viewer's zone is known.
    timeZone === undefined ? readRunningSessions(sql, { now }) : undefined,
  ]);
  const { lead, rest } = pickAttention(attention);
  const actionable = lead === undefined ? [] : [lead, ...rest];
  const successOf = new Map(
    jobs.map((job) => [JSON.stringify([job.system, job.name]), job.lastSuccess]),
  );
  const exceptions = actionable.slice(0, EXCEPTIONS_SHOWN).map((item) => ({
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
    const disks = fullestDisk(lane);
    return {
      asleep: isAsleep(lane, now),
      cpu: lane.cpu,
      cpuLimitPercent: limits?.cpu.percent,
      disk: disks,
      gaps: lane.gaps,
      jobs: jobsOf(lane.name),
      lastSeenAt: lane.lastSeenAt,
      latest:
        newest === undefined
          ? undefined
          : {
              cpuBusyPercent: newest.cpuBusyPercent,
              current: lane.lastSeenAt !== undefined && now - lane.lastSeenAt <= QUIET_AFTER_MS,
              memoryUsedPercent: newest.memoryUsedPercent,
              t: newest.t,
            },
      memoryLimitPercent: limits?.memory.percent,
      name: lane.name,
      open: openOf(lane.name),
      projects: projectsOf(lane.name),
      services: serviceFigures(lane, coverage.get(lane.name)),
      silencedUntil: lane.silencedUntil,
      sleeps: lane.sleeps,
      status: lane.status,
    };
  });
  const figures = homeFigures(tiles);
  const unknown = servicesUnknown(tiles);
  const reporting = figures.awake;
  const asleep = lanes.filter((lane) => isAsleep(lane, now)).length;
  const neverSeen = lanes.filter(({ lastSeenAt }) => lastSeenAt === undefined).length;
  const outlooks = names
    .flatMap((system) =>
      (trends.get(system) ?? []).map((trend) =>
        outlookOf(system, trend, limitsOf(system)?.disk, now),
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
      omitted: Math.max(0, outlooks.length - DISKS_SHOWN),
      outlook: outlooks.slice(0, DISKS_SHOWN),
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
