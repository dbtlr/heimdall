import type { ConditionLevel } from '@heimdall/schema';

import type { Attention, AttentionKind } from '../server/attention-types.ts';
import type { SystemGlance } from '../server/fleet-overview-types.ts';
import type { Disk } from '../server/system-detail-types.ts';
import { isMaintenanceNote } from './attention.ts';
import { diskUsage, fullestDisk } from './facts.ts';
import { isAsleep, levelCounts, worstActionLevel } from './fleet.ts';
import { formatSpanShort } from './time.ts';

// The resources a System tile draws: a meter each for memory and disk, and a
// sparkline for CPU.
export type TileResource = 'cpu' | 'disk' | 'memory';

const RESOURCE_OF: Partial<Record<AttentionKind, TileResource>> = {
  high_cpu: 'cpu',
  high_memory: 'memory',
  low_disk: 'disk',
};

const WORST_FIRST = ['alert', 'warning', 'note'] satisfies ConditionLevel[];

// The worst open level of the Conditions that hold on each resource, so a
// meter or trace shows the level of what is wrong with that resource. A
// resource with none has no entry; evidence the Hub holds no Condition for has
// no level and colors nothing.
export const resourceLevels = (
  items: readonly Attention[],
): Partial<Record<TileResource, ConditionLevel>> => {
  const levels: Partial<Record<TileResource, ConditionLevel>> = {};
  for (const item of items) {
    const resource = RESOURCE_OF[item.kind];
    if (resource === undefined || item.level === undefined) {
      continue;
    }
    const held = levels[resource];
    if (held === undefined || WORST_FIRST.indexOf(item.level) < WORST_FIRST.indexOf(held)) {
      levels[resource] = item.level;
    }
  }
  return levels;
};

// The level a tile's CPU trace takes: its CPU Condition's, never the System's
// worst, so a failing job leaves the trace neutral.
export const cpuTraceLevel = (tile: SystemTile): ConditionLevel | undefined =>
  resourceLevels(tile.items).cpu;

// One System's tile: its lane, its own items less its maintenance notes, its
// worst level that calls for action, and whether it is asleep.
export type SystemTile<L extends SystemGlance = SystemGlance> = {
  asleep: boolean;
  items: Attention[];
  lane: L;
  level: 'alert' | 'warning' | undefined;
};

// What a tile says of a System no alert or warning names: "Healthy", "Asleep
// 20 h" with how long it has been quiet, "No Report yet", or "Unpaired".
export const tileStatusWords = (tile: SystemTile, now: number): string => {
  const { lastSeenAt, status } = tile.lane;
  if (tile.asleep && lastSeenAt !== undefined) {
    return `Asleep ${formatSpanShort(now - lastSeenAt)}`;
  }
  if (status === 'never_seen') {
    return 'No Report yet';
  }
  return status === 'unpaired' ? 'Unpaired' : 'Healthy';
};

// The tiles in reading order: Systems with alerts, then warnings, awake before
// asleep, then by name.
export const tileOrder = <L extends SystemGlance>(
  lanes: readonly L[],
  attention: readonly Attention[],
  now: number,
): SystemTile<L>[] =>
  lanes
    .map((lane) => {
      const items = attention.filter(
        (item) => item.system === lane.name && !isMaintenanceNote(item),
      );
      const counts = levelCounts(items);
      return { asleep: isAsleep(lane, now), counts, items, lane, level: worstActionLevel(counts) };
    })
    .toSorted(
      (a, b) =>
        Number(b.counts.alert > 0) - Number(a.counts.alert > 0) ||
        Number(b.counts.warning > 0) - Number(a.counts.warning > 0) ||
        Number(a.asleep) - Number(b.asleep) ||
        a.lane.name.localeCompare(b.lane.name),
    )
    .map(({ asleep, items, lane, level }) => ({ asleep, items, lane, level }));

// The mount the Disk meter reads and its percent used: the mount carrying the
// worst open low_disk Condition (its subject is the mount), else the fullest.
// Undefined when the sample lists no disk.
export const diskReading = (
  disks: readonly Disk[],
  items: readonly Attention[],
): { mount: string; percent: number } | undefined => {
  const named = items
    .flatMap((item) => {
      const disk = disks.find(({ mount, totalBytes }) => mount === item.subject && totalBytes > 0);
      return item.kind === 'low_disk' && item.level !== undefined && disk !== undefined
        ? [{ disk, level: item.level, percent: diskUsage(disk).percent }]
        : [];
    })
    .toSorted(
      (a, b) =>
        WORST_FIRST.indexOf(a.level) - WORST_FIRST.indexOf(b.level) || b.percent - a.percent,
    )[0];
  const disk = named?.disk ?? fullestDisk(disks);
  return disk === undefined ? undefined : { mount: disk.mount, percent: diskUsage(disk).percent };
};
