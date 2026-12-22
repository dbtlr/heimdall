// What the desktop Fleet page reads: the counts that lead it, the alerts and
// warnings that need the operator, one row per paired System, and the work,
// job and disk detail beside them. It is Home's snapshot, composed: its counts
// are the phone Home's, taken from the same glance at the same clock. Every
// list is bounded and says how many it left out. Times are epoch milliseconds.

import type { ConditionLevel } from '@heimdall/schema';

import type { DiskForecast } from '../lib/disk-forecast.ts';
import type { TileResource } from '../lib/fleet-tile.ts';
import type { Actionable } from '../lib/home.ts';
import type { AxisStretch } from './activity-types.ts';
import type { PeriodTotals } from './agents-overview-types.ts';
import type { Gap, CpuBucket, LaneStatus } from './fleet-overview-types.ts';
import type { JobState, JobSuccess } from './home-types.ts';
import type { Silence } from './silences-types.ts';

// How far back a row's CPU trace reaches: the six-hour comparison. Home's
// tiles and the Trends view share it, so every CPU window on the landing page
// is the same.
export const BOARD_HISTORY_MS = 6 * 60 * 60_000;

// What the Systems section shows: a row of readings per System, or Trends,
// the same Systems' CPU and Session stretches on one six-hour axis.
export const FLEET_VIEWS = ['systems', 'trends'] as const;
export type FleetView = (typeof FLEET_VIEWS)[number];

export const isFleetView = (value: unknown): value is FleetView =>
  FLEET_VIEWS.some((view) => view === value);

// How many items each list holds before it counts the rest.
export const EXCEPTIONS_SHOWN = 8;
export const PROJECTS_SHOWN = 6;
export const JOBS_SHOWN = 8;
export const DISKS_SHOWN = 6;
export const ACTIVE_PROJECTS_PER_SYSTEM = 3;

// A System's Services by what the evidence supports. `up` counts as Home does,
// so a System asleep keeps the Services its held checks said were up, which are
// `lastKnown`; none is inferred up from an absent alert. `restarted` counts
// open restart notes, an annotation that changes no other number.
export type ServiceFigures = {
  down: number;
  lastKnown: number;
  restarted: number;
  total: number;
  unknown: number;
  up: number;
};

// A System's recorded jobs by state, as Home's Jobs card states them.
export type JobFigures = Record<JobState, number> & { total: number };

// The mount a System's Disk meter reads, as of its newest reading: the one its
// worst open Low disk Condition names, else the fullest with a known size.
export type FullestDisk = {
  mount: string;
  totalBytes: number;
  usedBytes: number;
  usedPercent: number;
};

// One paired System. `latest` is its newest Vitals sample, `current` only
// while the contact and sample are both within the quiet limit. Date a
// retained reading by `t`. `disk` and the memory figure are undefined, never
// zero, when the sample lacks them.
export type FleetSystemRow = {
  asleep: boolean;
  cpu: CpuBucket[];
  // The Hub's CPU and memory limits for this System, undefined if it stores none.
  cpuLimitPercent: number | undefined;
  disk: FullestDisk | undefined;
  gaps: Gap[];
  jobs: JobFigures;
  lastSeenAt: number | undefined;
  // The worst open level on each resource the row draws, from that resource's
  // own Conditions, so a failing job leaves the CPU trace neutral.
  levels: Partial<Record<TileResource, ConditionLevel>>;
  latest:
    | { cpuBusyPercent: number; current: boolean; memoryUsedPercent: number | undefined; t: number }
    | undefined;
  memoryLimitPercent: number | undefined;
  name: string;
  // Open alerts and warnings on this System; notes do not count.
  open: { alert: number; warning: number };
  // Projects with a running Session here, newest request first, and how many more.
  projects: { names: string[]; omitted: number };
  services: ServiceFigures;
  silence: Silence | undefined;
  sleeps: boolean;
  status: LaneStatus;
  // The System's Session stretches over the six hours, those of one Harness
  // closer than the axis tells apart joined, in order of start. A stretch
  // that began before the window keeps its start. Read only for Trends;
  // undefined, not empty, in the Systems view.
  stretches: AxisStretch[] | undefined;
};

// A System no longer paired, kept apart: it is in no count or exception.
export type UnpairedRow = {
  cpu: CpuBucket[];
  gaps: Gap[];
  lastSeenAt: number | undefined;
  name: string;
};

// An open alert or warning, with, for a job, its latest success or why there
// is none to show; undefined for every other kind.
export type FleetException = { item: Actionable; lastSuccess: JobSuccess | undefined };

// One recorded job and its latest run's outcome.
export type FleetJob = {
  at: number | undefined;
  exitStatus: number | undefined;
  lastRunAt: number | undefined;
  lastSuccess: JobSuccess;
  name: string;
  state: JobState;
  system: string;
};

// A project's cost today at list prices. `unpricedRequests` says how many of
// its requests have no price, so the amount may be partial.
export type ProjectCost = PeriodTotals & { project: string | undefined; running: boolean };

export type FleetAgents = {
  // The newest request of any Session, read only while none is running.
  latestRequestAt: number | undefined;
  // The most expensive projects today and the sum of the rest.
  omitted: { projects: number; totals: PeriodTotals };
  projects: ProjectCost[];
  running: number;
  timeZone: string;
  today: PeriodTotals;
  usualByNow: number | undefined;
};

// A mount's outlook: its use at the newest reading and, when readings support
// one, an estimate of when it reaches the next of the Hub's limits. The
// estimate is a straight line fitted to up to seven days, nothing more.
export type DiskOutlook = {
  asOf: number;
  // Whether the reading is older than the quiet limit, so dates count from it.
  fromNewestReading: boolean;
  forecast: DiskForecast;
  // The level of the Low disk Condition open on this mount, so the outlook
  // colors it as the System's row does.
  level: ConditionLevel | undefined;
  mount: string;
  spanMs: number;
  system: string;
  totalBytes: number;
  usedBytes: number;
  usedPercent: number;
};

export type FleetSummary = {
  jobs: JobFigures;
  // Open alerts, warnings and notes on paired Systems.
  open: { alert: number; note: number; warning: number };
  // Sessions with a request in the last 5 minutes; undefined without a time zone.
  running: number | undefined;
  services: ServiceFigures;
  systems: {
    asleep: number;
    neverSeen: number;
    paired: number;
    reporting: number;
    // Heard from before, not asleep by policy, and quiet beyond the limit.
    stale: number;
  };
};

export type FleetBoard = {
  agents: FleetAgents | undefined;
  deliveryFailingSince: number | undefined;
  disks: { omitted: number; outlook: DiskOutlook[]; withoutForecast: number };
  exceptions: { omitted: number; shown: FleetException[] };
  from: number;
  jobs: { omitted: number; recent: FleetJob[] };
  now: number;
  summary: FleetSummary;
  systems: FleetSystemRow[];
  unpaired: UnpairedRow[];
  unpairedCount: number;
};
