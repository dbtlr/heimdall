import type { SQL } from 'bun';

import { joinStretches, stretchGapMs } from '../lib/axis-stretches.ts';
import { bucketFor } from '../lib/bucket-width.ts';
import { isAsleep } from '../lib/fleet.ts';
import { ACTIVITY_RANGE_MS } from './activity-types.ts';
import type { ActivityPage, ActivityRange, AxisStretch } from './activity-types.ts';
import { readActivitySnapshot } from './activity.ts';
import { readConditionLimitsOf } from './condition-limits.ts';
import { findGaps, readCpuBuckets, toBucket } from './fleet-overview.ts';
import { readSnapshot } from './snapshot.ts';

// The axis draws about this many CPU buckets across, whatever the range, so
// the read returns what the axis shows and not what the range holds.
const AXIS_BUCKETS = 144;

// The width of an axis CPU bucket over a range of `rangeMs`: 10 minutes over
// 24 hours, 2 hours over 7 days, and 6 hours over 30. Each width divides a
// day, so a bucket holds whole 5-minute rollups.
const axisBucketMs = (rangeMs: number): number => bucketFor(rangeMs, AXIS_BUCKETS);

type StretchRow = { ended_at: Date; harness: string; started_at: Date; system: string };

// The stretches of Sessions that overlap `from` to `to` on every System, by
// System, those of one Harness closer than the axis tells apart joined (see
// joinStretches), so what the page carries follows the axis's width and not
// the number of Sessions. The index on a stretch's end finds them, so the read
// costs the stretches of the window. A System with Sessions needs no
// `systems` row.
const readAxisStretches = async (
  sql: SQL,
  { from, to }: { from: number; to: number },
): Promise<Map<string, AxisStretch[]>> => {
  const rows: StretchRow[] = await sql`
    SELECT system, harness, started_at, ended_at
    FROM insight.session_stretches
    WHERE ended_at >= ${new Date(from)} AND started_at <= ${new Date(to)}
    ORDER BY system, started_at
  `;
  const gapMs = stretchGapMs(to - from);
  const bySystem = Map.groupBy(rows, (row) => row.system);
  return new Map(
    [...bySystem].map(([system, own]) => [
      system,
      joinStretches(
        own.map((row) => ({
          endedAt: row.ended_at.getTime(),
          harness: row.harness,
          startedAt: row.started_at.getTime(),
        })),
        gapMs,
      ),
    ]),
  );
};

const byName = (a: string, b: string) => a.localeCompare(b);

type ContactRow = { last_seen_at: Date | null; name: string; sleeps: boolean | null };

// Only a paired System can report again. An unpaired System's last contact
// marks the end of its history, never the start of a known sleep interval.
const readContact = (sql: SQL, names: readonly string[]): Promise<ContactRow[]> => sql`
  SELECT name, last_seen_at, sleeps FROM systems WHERE name IN ${sql(names)}
`;

// The Activity page: every change in the range that ends at `now`, and a lane
// on the shared axis for each System the changes, the Sessions, or the Hub's
// pairings name, paired Systems first, then the unpaired ones, each by name.
// A lane holds the System's CPU in axis buckets, the CPU limit the Hub judges
// it by (its own, else the fleet's), the buckets with no Vitals, when it fell
// asleep if it sleeps and has been quiet since, and its Session stretches. A System's
// Activity tab reads readActivitySnapshot alone, as it draws no axis.
export const readActivityPage = (
  sql: SQL,
  { now, range }: { now: number; range: ActivityRange },
): Promise<ActivityPage> =>
  readSnapshot(sql, async (tx) => {
    const from = now - ACTIVITY_RANGE_MS[range];
    const [activity, stretches] = await Promise.all([
      readActivitySnapshot(tx, { now, range }),
      readAxisStretches(tx, { from, to: now }),
    ]);
    const unpairedOnes = new Set(activity.unpaired);
    const paired = activity.systems.filter((system) => !unpairedOnes.has(system));
    for (const system of stretches.keys()) {
      if (!activity.systems.includes(system)) {
        unpairedOnes.add(system);
      }
    }
    const unpaired = [...unpairedOnes].toSorted(byName);
    const names = [...paired.toSorted(byName), ...unpaired];
    const bucketMs = axisBucketMs(now - from);
    const [rows, limitsOf, contact] = await Promise.all([
      names.length === 0
        ? Promise.resolve([])
        : readCpuBuckets(tx, { from, names, to: now, widthMs: bucketMs }),
      readConditionLimitsOf(tx, names),
      paired.length === 0 ? Promise.resolve([]) : readContact(tx, paired),
    ]);
    const bucketsOf = Map.groupBy(rows, (row) => row.system);
    const contactOf = new Map(contact.map((row) => [row.name, row]));
    const asleepSince = (system: string): number | undefined => {
      const row = contactOf.get(system);
      const lane = { lastSeenAt: row?.last_seen_at?.getTime(), sleeps: row?.sleeps === true };
      return isAsleep(lane, now) ? lane.lastSeenAt : undefined;
    };
    return {
      ...activity,
      bucketMs,
      lanes: names.map((system) => {
        const buckets = (bucketsOf.get(system) ?? []).map(toBucket);
        return {
          asleepSince: asleepSince(system),
          buckets,
          cpuLimit: limitsOf(system)?.cpu.percent,
          gaps: findGaps(
            buckets.map(({ t }) => t),
            { from, now, widthMs: bucketMs },
          ),
          stretches: stretches.get(system) ?? [],
          system,
          unpaired: unpairedOnes.has(system),
        };
      }),
      systems: names.toSorted(byName),
      unpaired,
    };
  });
