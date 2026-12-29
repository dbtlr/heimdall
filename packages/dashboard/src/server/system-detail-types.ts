// The data the System detail page renders: one System's Vitals, Harness
// processes, agent Sessions, and Conditions on one time axis; the sample the
// inspector shows; and what its provisioner recorded. Times are epoch
// milliseconds.

import type { ConditionKind, ConditionLevel } from '@heimdall/schema';

import type { DiskBands } from '../lib/disk-forecast.ts';
import type { DiskGrowth } from '../lib/disk-growth.ts';
import type { LatestRun } from '../lib/job-result.ts';
import type {
  ConditionMark,
  CpuBucket,
  Gap,
  LaneStatus,
  Link,
  Range,
} from './fleet-overview-types.ts';
import type { ServiceChange } from './home-types.ts';
import type { Silence } from './silences-types.ts';

// One Vitals bucket, starting at `t`: memory used on average, at its lowest
// and highest, and the memory the System had.
export type MemoryBucket = {
  highBytes: number;
  lowBytes: number;
  t: number;
  totalBytes: number;
  usedBytes: number;
};

// One Vitals bucket, starting at `t`: the 1-minute load average over its
// samples, and its lowest and highest.
export type LoadBucket = { high: number; low: number; t: number; value: number };

// The list-price cost of one Harness's requests on the System in one bucket,
// starting at `t`; `unpriced` counts those of its `requests` with no list price.
export type CostBucket = {
  costUsd: number;
  harness: string;
  requests: number;
  t: number;
  unpriced: number;
};

// What the 30 d and 1 y ranges draw in place of Session lanes and
// per-Condition spans, which a year holds too many of to read.
export type LongHistory = {
  // The edges of the change counts' bins: the local days over 30 d, and the
  // weeks from Monday over 1 y (see LongEdges).
  changeEdges: number[];
  // Request cost per local day and Harness, each starting at an edge of
  // `dayEdges`.
  costs: CostBucket[];
  dayEdges: number[];
  // When the System rebooted, by the 5-minute rollups: each one whose smallest
  // uptime is below the one before it, or, for the System's first rollup,
  // under 5 minutes.
  reboots: number[];
  // How many Sessions had a request in the range.
  sessions: number;
};

// One Harness process over the window: the CPU cores its process tree kept
// busy in each bucket, null where the bucket before is missing. Over the long
// ranges, past the busiest few, the rest are summed into one series with the
// harness `other` and process id 0.
export type ProcessSeries = {
  harness: string;
  pid: number;
  points: { cores: number | null; t: number }[];
  processId: number;
  project: string | undefined;
};

// One agent Session over the window, with each stretch of it that falls in it.
export type SessionRow = {
  branch: string | undefined;
  // The Session's cost at list price, undefined when any request is unpriced.
  costUsd: number | undefined;
  harness: string;
  project: string | undefined;
  sessionId: string;
  source: string;
  stretches: { endedAt: number; link: Link; startedAt: number }[];
};

// One mount of the newest Vitals sample.
export type Disk = { mount: string; totalBytes: number; usedBytes: number };

// How fast a mount filled over up to seven days ending at the System’s
// newest disk reading, after its last material size change. The fitted span
// excludes the mixed change bucket; under a day yields no growth.
export type DiskTrend = {
  growth: Pick<DiskGrowth, 'bytesPerDay'> | undefined;
  mount: string;
  spanMs: number;
  sizeChanged: boolean;
};

// One install of a Harness: which, its version, and the kind of place the
// Collector found it in, such as npm or native.
export type HarnessInstall = { harness: string; location: string; version: string };

export type SystemDetail = {
  // The width of each Vitals and process bucket: 5 minutes up to 7 d, wider
  // over the long ranges, where it is the usual width and `edges` the real one.
  bucketMs: number;
  // The System's Service changes over the range: versions and stops.
  changes: ServiceChange[];
  // The Collector's version, undefined until a Report from it is stored.
  collectorVersion: string | undefined;
  conditions: ConditionMark[];
  cpu: CpuBucket[];
  // The latest reported logical CPU count, undefined until a valid count is stored.
  cpuCores: number | undefined;
  // Each mount's growth over the 7 days up to its newest reading, for the
  // mounts with readings.
  diskTrends: DiskTrend[];
  // Over 30 d and 1 y, the edges of the Vitals and process buckets in the
  // viewer's zone, local days or 3 hours of the local clock (see LongEdges);
  // undefined up to 7 d, whose buckets are `bucketMs` wide from the epoch.
  edges: number[] | undefined;
  from: number;
  gaps: Gap[];
  // Each installed Harness, as the Collector last found them: empty for a
  // Collector that found none, undefined for one that never said.
  harnesses: HarnessInstall[] | undefined;
  lastSeenAt: number | undefined;
  // The newest Vitals sample, undefined for a System that never sent one.
  latest:
    | {
        cpuBusyPercent: number;
        disks: Disk[];
        // Load averages over 1, 5, and 15 minutes.
        load: [number, number, number];
        memoryTotalBytes: number;
        memoryUsedBytes: number;
        t: number;
        uptimeSeconds: number;
      }
    | undefined;
  // The CPU and memory percent and the Low disk bands the Hub judges this
  // System by, its own limits else the fleet's; undefined while the Hub has
  // stored none.
  limitPercent: { cpu: number; disk: DiskBands; memory: number } | undefined;
  // The 1-minute load average per bucket.
  load: LoadBucket[];
  // What the long ranges add; undefined up to 7 d.
  long: LongHistory | undefined;
  memory: MemoryBucket[];
  name: string;
  now: number;
  // Whether the System still holds a token. An unpaired System keeps its
  // history, and its page says so in a banner.
  paired: boolean;
  // The Collector's operating system and architecture, such as linux and x64.
  platform: { arch: string; os: string } | undefined;
  processes: ProcessSeries[];
  range: Range;
  // Each Session's stretches; empty over the long ranges, which count cost
  // per bucket instead.
  sessions: SessionRow[];
  // The silence holding this System's alerts; undefined when none does.
  silence: Silence | undefined;
  sleeps: boolean;
  status: LaneStatus;
  to: number;
};

// A Harness process running at the inspected sample, with the Sessions the Hub
// links to it then, and the requests it answered in the sample.
export type SampleProcess = {
  // CPU cores the process tree kept busy since its reading before.
  cores: number | undefined;
  harness: string;
  pid: number;
  processId: number;
  project: string | undefined;
  requests: number;
  rssBytes: number | undefined;
  sessions: { branch: string | undefined; project: string | undefined }[];
};

// A Session working at the sample that the Hub could not link to one process.
export type UnlinkedSession = {
  branch: string | undefined;
  // How many processes it could have been, for an ambiguous one.
  candidates: number;
  harness: string;
  link: Exclude<Link, 'linked'>;
  project: string | undefined;
  requests: number;
  sessionId: string;
};

// The processes holding the most memory, largest first, as the newest sample
// carrying them at or before an inspected one named them. Resident memory
// counts shared pages in every process that maps them, so the rows overlap and
// are never summed.
export type MemoryHolders = {
  processes: { name: string; pid: number; rssBytes: number }[];
  // The time of the sample that carried them.
  t: number;
};

// The raw Vitals sample nearest the time asked for, as the inspector shows it.
export type SampleInspection = {
  // The 5-minute bucket that holds the sample: CPU busy average and high.
  bucket: { average: number; high: number } | undefined;
  cpuBusyPercent: number;
  load1: number;
  // Undefined when no sample close enough carries a list, or its list is empty.
  memoryHolders: MemoryHolders | undefined;
  memoryTotalBytes: number;
  memoryUsedBytes: number;
  processes: SampleProcess[];
  t: number;
  unlinked: UnlinkedSession[];
};

// A Harness process that ran in an inspected bucket: the CPU time its tree
// used there and its largest resident memory there, from the 5-minute
// rollups (undefined with fewer than two readings or none), and how many
// Sessions the Hub linked to it in the bucket.
export type BucketProcess = {
  cpuHours: number | undefined;
  harness: string;
  peakRssBytes: number | undefined;
  pid: number;
  processId: number;
  project: string | undefined;
  sessions: number;
};

// An average with the lowest and highest value it was taken over.
export type Spread = { average: number; high: number; low: number };

// One bucket of a long range, as the inspector shows it: its Vitals from the
// 5-minute rollups it holds, any reboot in it, the agent cost of its requests
// and the Sessions working in it, its Harness processes, and the Conditions
// open in it.
export type BucketInspection = {
  // The usual width of the range's buckets; `t` to `end` is this one's.
  bucketMs: number;
  conditions: { kind: ConditionKind; level: ConditionLevel; subject: string }[];
  costUsd: number;
  cpu: Spread | undefined;
  // Over 30 d, the local day holding the bucket, whose cost its cost bar
  // shows; undefined over 1 y, where the bucket is that day.
  day:
    | { costUsd: number; end: number; requests: number; start: number; unpricedRequests: number }
    | undefined;
  end: number;
  load1: Spread | undefined;
  memory: (Spread & { totalBytes: number }) | undefined;
  processes: BucketProcess[];
  // The start of the first 5-minute rollup in it whose uptime says the System
  // had just booted.
  rebootedAt: number | undefined;
  // Those whose cost it gives.
  requests: number;
  // How many 5-minute rollups it holds.
  rollups: number;
  // Whether the bucket ends before the raw samples kept, so the top CPU
  // processes and the memory holders of its samples are gone.
  samplesPruned: boolean;
  // Sessions with a stretch in it.
  sessions: number;
  t: number;
  unpricedRequests: number;
};

export type ServiceCheck = {
  check: string;
  detail: string;
  since: number;
  state: string;
};

export type RecordedService = {
  checks: ServiceCheck[];
  name: string;
  // The supervisor the record names: systemd, launchd, docker, or none.
  supervisor: string;
};

// A recorded Service on its System's page: with the installed version the Hub
// derived (null while unknown) and the newer one its upstream or package
// manager offers, as the Services page finds it (undefined when none).
export type ListedService = RecordedService & {
  update: string | undefined;
  version: string | null;
};

export type JobRun = { exitStatus: number; finished: number; started: number };

export type ScheduleEntry = {
  day?: number;
  hour?: number;
  minute?: number;
  month?: number;
  weekday?: number;
};

export type RecordedJob = {
  latestRun: LatestRun;
  name: string;
  // When the job is next due after the page's time, in its System's time zone;
  // undefined when the zone is unknown or the schedule names no time.
  nextRunAt: number | undefined;
  // The job Conditions open on it now.
  open: Extract<ConditionKind, 'job_failing' | 'job_overdue'>[];
  schedule: ScheduleEntry[];
};

// A recorded file the Collector found not matching its record.
export type FileIssue = { path: string; since: number; state: string };

export type RecordedFiles = {
  // Whether the latest checks judged the version of the record the Hub
  // mirrors; until they do, its files are neither matching nor Drift.
  checked: boolean;
  count: number;
  issues: FileIssue[];
  name: string;
};

export type RecordedApplication = {
  name: string;
  provenance: { by: string; revision: string | undefined } | undefined;
  source: string | undefined;
  version: string;
};

export type Recorded = {
  applications: RecordedApplication[];
  files: RecordedFiles[];
  jobs: RecordedJob[];
  services: ListedService[];
};

export type SystemRecords = { recorded: Recorded };
