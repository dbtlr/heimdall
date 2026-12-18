import type { SQL } from 'bun';

import type { DiskTrend } from './system-detail-types.ts';

// How far back a mount's growth is fitted, whatever range a page shows.
export const GROWTH_DAYS = 7;
// Pool free space can jitter dataset sizes; only a change exceeding 1% of
// the earlier total starts a new volume's fit.
export const SIZE_CHANGE_FRACTION = 0.01;

export type FittedDiskTrend = DiskTrend & {
  count: number;
  firstAt: number;
  lastAt: number;
  latestUsedBytes: number;
  totalBytes: number;
};

type TrendRow = {
  mount: string;
  slope: number | null;
  count: number;
  first_at: Date | null;
  size_changed: boolean;
  last_at: Date;
  latest_used: number;
  system: string;
  total: number;
};

const trendOf = (row: TrendRow): FittedDiskTrend => ({
  count: row.count,
  firstAt: row.first_at?.getTime() ?? row.last_at.getTime(),
  growth:
    row.slope === null ||
    row.first_at === null ||
    row.last_at.getTime() - row.first_at.getTime() < 86_400_000
      ? undefined
      : { bytesPerDay: row.slope },
  lastAt: row.last_at.getTime(),
  latestUsedBytes: row.latest_used,
  mount: row.mount,
  sizeChanged: row.size_changed,
  spanMs: row.first_at === null ? 0 : row.last_at.getTime() - row.first_at.getTime(),
  totalBytes: row.total,
});

// One SQL summary per mount of every System in `systems`, each ending at that
// System's newest disk rollup, in one statement however many Systems it names.
// A material size change starts a fit after the mixed change bucket, even
// when a mount returns to an earlier size. The optional mount filter does not
// move the System-wide newest reading that anchors both pages.
export const readDiskTrendsOf = async (
  sql: SQL,
  {
    mount = null,
    now,
    systems,
  }: { mount?: string | null; now: number; systems: readonly string[] },
): Promise<Map<string, FittedDiskTrend[]>> => {
  const rows: TrendRow[] =
    systems.length === 0
      ? []
      : await sql`
    WITH newest AS (
      SELECT n.system, x.bucket
      FROM unnest(${[...systems]}::text[]) AS n (system)
      CROSS JOIN LATERAL (
        SELECT max(bucket) AS bucket FROM disk_rollups
        WHERE system = n.system AND bucket <= ${new Date(now)}
      ) x
      WHERE x.bucket IS NOT NULL
    ), windowed AS (
      SELECT r.*,
        extract(epoch FROM (r.bucket - newest.bucket))::float8 / 86400 AS day,
        lag(total_max) OVER (PARTITION BY r.system, mount ORDER BY r.bucket) AS previous_total
      FROM newest
      -- Probe the seven days after finding the anchor. Flattening this join
      -- can scan a year of readings before applying the bucket bounds.
      CROSS JOIN LATERAL (
        SELECT system, mount, bucket, total_max, used_max FROM disk_rollups
        WHERE system = newest.system
          AND (${mount}::text IS NULL OR mount = ${mount})
          AND bucket <= newest.bucket
          AND bucket >= newest.bucket - make_interval(days => ${GROWTH_DAYS}::int)
        OFFSET 0
      ) r
    ), segmented AS (
      SELECT *, max(bucket) FILTER (
        WHERE previous_total IS NOT NULL AND abs(total_max - previous_total) > abs(previous_total) * ${SIZE_CHANGE_FRACTION}
      ) OVER (PARTITION BY system, mount) AS changed_at
      FROM windowed
    ), eligible AS (
      SELECT *, changed_at IS NULL OR bucket > changed_at AS fits FROM segmented
    )
    SELECT system, mount,
      regr_slope(used_max::float8, day) FILTER (WHERE fits) AS slope,
      (count(*) FILTER (WHERE fits))::int AS count,
      min(bucket) FILTER (WHERE fits) AS first_at, max(bucket) AS last_at,
      bool_or(changed_at IS NOT NULL) AS size_changed,
      (array_agg(used_max::float8 ORDER BY bucket DESC))[1] AS latest_used,
      (array_agg(total_max::float8 ORDER BY bucket DESC))[1] AS total
    FROM eligible
    GROUP BY system, mount ORDER BY system, mount
  `;
  const trends = new Map<string, FittedDiskTrend[]>();
  for (const row of rows) {
    trends.set(row.system, [...(trends.get(row.system) ?? []), trendOf(row)]);
  }
  return trends;
};

// One System's trends, by mount, ending at its newest disk rollup.
export const readDiskTrends = async (
  sql: SQL,
  { now, system, mount = null }: { now: number; system: string; mount?: string | null },
): Promise<FittedDiskTrend[]> =>
  (await readDiskTrendsOf(sql, { mount, now, systems: [system] })).get(system) ?? [];
