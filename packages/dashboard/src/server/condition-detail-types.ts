// One Condition occurrence, opened: the facts its page shows. Times are epoch
// milliseconds.

import type {
  ConditionLevel,
  ConditionLimitSet,
  ConditionTransition,
  ConditionKind,
} from '@heimdall/schema';

import type { Attention } from './attention-types.ts';
import type { Silence } from './silences-types.ts';
import type { DiskTrend, MemoryHolders } from './system-detail-types.ts';
import type { VitalsWindow } from './vitals-window-types.ts';

// The culprit's readings over the chart's window, oldest first, by what the
// kind measures: a mount's used and total bytes (5-minute maxima from
// disk_rollups), the System's busy CPU or used memory as a percentage
// (5-minute averages), or one process's CPU in cores (5-minute maxima). A null
// value marks a bucket with no reading. Kinds with nothing to chart have none.
export type ConditionSeries =
  | { kind: 'disk'; points: { t: number; totalBytes: number; usedBytes: number }[] }
  | { kind: 'percent'; points: { t: number; percent: number | null }[] }
  | { kind: 'cores'; points: { cores: number | null; t: number }[] };

// One package a pending_update Condition's source has pending: the versions it
// would move between (null when unknown), whether it is a security update
// (null when unknown), and when the Hub first confirmed a security update.
export type PendingPackage = {
  available: string | null;
  installed: string | null;
  name: string;
  security: boolean | null;
  securitySince: number | null;
};

// A pending package with the short name people know it by, as Maintenance shows
// it, and whether it is a Homebrew cask.
export type LabelledPackage = PendingPackage & { cask: boolean; label: string };

export type ConditionDetail = {
  // The open item's evidence and next steps, as the System page builds them;
  // undefined once the occurrence has cleared.
  attention: Attention | undefined;
  clearedAt: number | undefined;
  // Deliveries open during the occurrence, oldest first, the System's active
  // silence, and when the Hub's current run of failed sends began.
  delivery: {
    alerts: { pushedAt: number; recoveredAt: number | undefined }[];
    failingSince: number | undefined;
    silence: Silence | undefined;
  };
  // The shared SQL fit; chart buckets are only for drawing and current use.
  diskTrend?:
    | (DiskTrend & { daysUntilFull: number | undefined; newestSampleAt: number })
    | undefined;
  // The chart's window: the 7 days (disk) or 24 hours (other series) ending
  // at the clearing time, or at the read time while open.
  from: number;
  id: string;
  kind: ConditionKind;
  latestAt: number;
  latestReason: string;
  level: ConditionLevel;
  // The limits the Hub stores now for the System: its own row, else the fleet's.
  // They may differ from the ones that set a past level.
  // Undefined when the Hub has stored none, as before it first starts on a
  // version that stores them.
  limits: ConditionLimitSet | undefined;
  // For high_memory, the processes holding the most memory at the newest
  // sample of the chart's window; undefined for other kinds, or when no sample
  // close enough carries a list, or its list is empty.
  memoryHolders: MemoryHolders | undefined;
  // The packages an open pending_update Condition's source has pending, security
  // updates first; undefined for any other Condition and once cleared.
  packages: LabelledPackage[] | undefined;
  // The System Collector's platform, such as linux or darwin; undefined
  // before a Collector reports one. It says how the Hub judges memory.
  platform: string | undefined;
  raisedAt: number;
  series: ConditionSeries | undefined;
  subject: string;
  system: string;
  to: number;
  // In recording order.
  transitions: ConditionTransition[];
  // The System's Vitals while the occurrence was open, with 30 minutes either
  // side, for a kind with no series of its own to chart; undefined for the others.
  vitals: VitalsWindow | undefined;
};
