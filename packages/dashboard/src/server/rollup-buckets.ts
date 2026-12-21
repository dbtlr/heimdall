import type { SQL } from 'bun';

import { edgeArray } from './edge-array.ts';

// How a chart groups a System's 5-minute Vitals rollups: in buckets `widthMs`
// wide from the epoch, from the one holding `from`, or over a long range
// between consecutive `edges` (see LongEdges). Every bucket holds whole
// rollups, so a bucket's figures are its rollups' combined.
export type RollupGrouping = { edges: readonly number[] } | { from: number; widthMs: number };

// System `name`'s 5-minute rollups `v` up to `to`, grouped as `grouping` says.
// Each group's row holds `system` and the bucket's start as `bucket`, followed
// by the caller's `columns`, which aggregate over `v`. The System page reads its Vitals and the Collectors page the
// Collector's own use through this one reader, so a bucket means the same on
// both. Read-only.
export const readRollupBuckets = <Row>(
  sql: SQL,
  columns: string,
  { name, to, ...grouping }: RollupGrouping & { name: string; to: number },
): Promise<Row[]> => {
  if ('edges' in grouping) {
    const { edges } = grouping;
    return sql`
      WITH e AS (SELECT ${edgeArray(edges)}::timestamptz[] AS edges)
      SELECT v.system, e.edges[width_bucket(v.bucket, e.edges)] AS bucket, ${sql.unsafe(columns)}
      FROM vitals_rollups v, e
      WHERE v.system = ${name} AND v.bucket >= ${new Date(edges[0] ?? to)}
        AND v.bucket < ${new Date(Math.min(to, edges.at(-1) ?? to))}
      GROUP BY 1, 2
      ORDER BY 2
    `;
  }
  const { from, widthMs } = grouping;
  return sql`
    SELECT v.system,
           date_bin(make_interval(secs => ${widthMs / 1000}), v.bucket,
                    timestamptz '1970-01-01 00:00:00+00') AS bucket,
           ${sql.unsafe(columns)}
    FROM vitals_rollups v
    WHERE v.system = ${name} AND v.bucket >= ${new Date(Math.floor(from / widthMs) * widthMs)}
      AND v.bucket < ${new Date(to)}
    GROUP BY 1, 2
    ORDER BY 2
  `;
};
