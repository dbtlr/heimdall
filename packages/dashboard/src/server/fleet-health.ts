import {
  conditionSubject,
  FLEET_HEALTH_MAX_CONDITIONS,
  FLEET_HEALTH_MAX_EVIDENCE_GAPS,
  FLEET_HEALTH_MAX_SYSTEMS,
} from '@heimdall/schema';
import type {
  ConditionLevel,
  FleetHealthCondition,
  FleetHealthEvidenceGap,
  FleetHealthQuery,
  FleetHealthRead,
  FleetHealthSystem,
} from '@heimdall/schema';
import type { SQL } from 'bun';

import type { Attention } from './attention-types.ts';
import type { FleetGlance, SystemGlance } from './fleet-overview-types.ts';
import { readFleetGlance } from './fleet-overview.ts';

// The answer of the `fleet_health` MCP tool, built from the glance
// Home reads.

type ConditionItem = Extract<Attention, { conditionId: string }>;
type GapItem = Exclude<Attention, ConditionItem>;

const isGap = (item: Attention): item is GapItem =>
  item.kind === 'file_unreadable' || item.kind === 'checks_missing';

const LEVEL_RANK: Record<ConditionLevel, number> = { alert: 0, note: 2, warning: 1 };
const NO_OPEN_CONDITION = 3;

const isoOrNull = (ms: number | undefined) =>
  ms === undefined ? null : new Date(ms).toISOString();

// Alerts first, then warnings, then notes, each newest raised first.
const byLevelThenNewest = (a: ConditionItem, b: ConditionItem) =>
  LEVEL_RANK[a.level] - LEVEL_RANK[b.level] ||
  b.firstDetected - a.firstDetected ||
  a.conditionId.localeCompare(b.conditionId);

const byCodeUnit = (a: string, b: string) => Number(a > b) - Number(a < b);

const conditionOf = (item: ConditionItem): FleetHealthCondition => ({
  evidence: item.evidence,
  evidenceAt: isoOrNull(item.checkedAt),
  id: item.conditionId,
  kind: item.kind,
  level: item.level,
  raisedAt: new Date(item.firstDetected).toISOString(),
  reason: item.reason,
  subject: conditionSubject(item),
});

const gapOf = (item: GapItem): FleetHealthEvidenceGap => ({
  evidence: item.evidence,
  evidenceAt: isoOrNull(item.checkedAt),
  kind: item.kind,
  since: new Date(item.firstDetected).toISOString(),
  subject: item.kind === 'checks_missing' ? item.set : item.subject,
});

// One System's lane with everything open on it.
type Held = { conditions: ConditionItem[]; gaps: GapItem[]; lane: SystemGlance; paired: boolean };

const worstRank = ({ conditions }: Held) =>
  Math.min(NO_OPEN_CONDITION, ...conditions.map(({ level }) => LEVEL_RANK[level]));

// Paired Systems first, then by worst open level, then by name.
const bySystemOrder = (a: Held, b: Held) =>
  Number(b.paired) - Number(a.paired) ||
  worstRank(a) - worstRank(b) ||
  byCodeUnit(a.lane.name, b.lane.name);

const systemOf = (
  { conditions, gaps, lane }: Held,
  kept: { conditions: ReadonlySet<ConditionItem>; gaps: ReadonlySet<GapItem> },
): FleetHealthSystem => {
  const open = { alert: 0, note: 0, warning: 0 };
  for (const { level } of conditions) {
    open[level] += 1;
  }
  return {
    conditions: conditions.filter((item) => kept.conditions.has(item)).map(conditionOf),
    evidenceGaps: gaps.filter((item) => kept.gaps.has(item)).map(gapOf),
    lastSeenAt: isoOrNull(lane.lastSeenAt),
    open,
    silence:
      lane.silence === undefined
        ? null
        : {
            id: lane.silence.id ?? null,
            setAt: new Date(lane.silence.setAt).toISOString(),
            setBy: lane.silence.setBy,
            until: new Date(lane.silence.until).toISOString(),
          },
    sleeps: lane.sleeps,
    status: lane.status,
    system: lane.name,
    vitalsAt: isoOrNull(lane.latest?.t),
  };
};

// The answer for the Systems of `glance`, or for `system` alone; undefined
// when `glance` holds no System of that name. An answer keeps the first
// Systems, Conditions, and evidence gaps up to their caps and counts the rest.
export const fleetHealthOf = (
  glance: FleetGlance,
  system?: string,
): FleetHealthRead | undefined => {
  const lanes = [
    ...glance.lanes.map((lane) => ({ lane, paired: true })),
    ...glance.unpairedLanes.map((lane) => ({ lane, paired: false })),
  ].filter(({ lane }) => system === undefined || lane.name === system);
  if (system !== undefined && lanes.length === 0) {
    return undefined;
  }
  const held = lanes
    .map(({ lane, paired }): Held => {
      const items = glance.attention.filter((item) => item.system === lane.name);
      return {
        conditions: items.filter((item) => !isGap(item)).toSorted(byLevelThenNewest),
        gaps: items.filter(isGap).toSorted((a, b) => b.firstDetected - a.firstDetected),
        lane,
        paired,
      };
    })
    .toSorted(bySystemOrder);
  const shown = held.slice(0, FLEET_HEALTH_MAX_SYSTEMS);
  const conditions = shown.flatMap((one) => one.conditions).toSorted(byLevelThenNewest);
  const gaps = shown
    .flatMap((one) => one.gaps)
    .toSorted((a, b) => b.firstDetected - a.firstDetected);
  const kept = {
    conditions: new Set(conditions.slice(0, FLEET_HEALTH_MAX_CONDITIONS)),
    gaps: new Set(gaps.slice(0, FLEET_HEALTH_MAX_EVIDENCE_GAPS)),
  };
  return {
    now: new Date(glance.now).toISOString(),
    omitted: {
      conditions: conditions.length - kept.conditions.size,
      evidenceGaps: gaps.length - kept.gaps.size,
      systems: held.length - shown.length,
    },
    systems: shown.map((one) => systemOf(one, kept)),
    unpairedSystems: glance.unpairedCount,
  };
};

// What `fleet_health` answers `query` at `now`, in the glance's one snapshot;
// undefined when `query` names a System the Hub does not hold. A named System
// is found paired or not.
export const readFleetHealth = async (
  sql: SQL,
  { now, query }: { now: number; query: FleetHealthQuery },
): Promise<FleetHealthRead | undefined> => {
  const unpaired = query.system !== undefined || query.unpaired === true;
  return fleetHealthOf(await readFleetGlance(sql, { now, unpaired }), query.system);
};
