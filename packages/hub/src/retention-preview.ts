import type { RetentionPreview, RetentionPreviewQuery, RetentionWindows } from '@heimdall/schema';
import { BUILTIN_RETENTION, RETENTION_FIELDS } from '@heimdall/schema';
import type { SQL } from 'bun';

import { problemsTogether } from './areas-together.ts';
import { LISTENING_GAP_MS } from './listening.ts';
import { RETENTION_AREA, shortenedWindows } from './retention-settings.ts';
import { cutoffAt, isPruned, VITALS_TABLES } from './retention.ts';
import type { Pruned } from './retention.ts';
import { readStored, readSettingsVersion } from './stored-settings.ts';
import type { AreaName, SettingEdit } from './stored-settings.ts';

// What two retention windows would delete at the next prune
// (docs/reference/http.md#retention-endpoints).

// How many rows of each table the prune would delete, and from which Systems: the kept
// counts of every whole hour or day before the cutoff, and the rows themselves in the
// one that it falls in.
const countPruned = async (
  tx: SQL,
  cutoffs: Record<keyof RetentionWindows, Date>,
): Promise<{ rows: Pruned; systemsOf: (window: keyof RetentionWindows) => number }> => {
  const rows: Pruned = {
    diskRollups: 0,
    processRollups: 0,
    processSamples: 0,
    samples: 0,
    vitalsRollups: 0,
  };
  const systems = { rawVitalsDays: new Set<string>(), rollupDays: new Set<string>() };
  for (const { isBySystem, name, table, time, unit, window } of VITALS_TABLES) {
    const start = `date_bin('${unit}', $1::timestamptz, timestamptz '2000-01-01 00:00:00+00')`;
    const within = `${time} >= ${start} AND ${isPruned({ time }, '$1')}`;
    // oxlint-disable-next-line no-await-in-loop -- one connection reads one at a time.
    const counted: { count: string; system: string }[] = await tx.unsafe(
      `SELECT system, sum(rows)::text AS count FROM (
         SELECT system, rows FROM kept_vitals WHERE kind = $2 AND since < ${start}
         UNION ALL
         ${
           isBySystem
             ? `SELECT s.name, c.count FROM systems s CROSS JOIN LATERAL (
                  SELECT count(*) FROM ${table} WHERE system = s.name AND ${within}
                ) c`
             : `SELECT p.system, count(*) FROM ${table} r JOIN harness_processes p ON p.id = r.process
                WHERE ${within} GROUP BY p.system`
         }
       ) pruned GROUP BY system HAVING sum(rows) > 0`,
      [cutoffs[window], table],
    );
    for (const { count, system } of counted) {
      rows[name] += Number(count);
      systems[window].add(system);
    }
  }
  return { rows, systemsOf: (window) => systems[window].size };
};

// How many Sessions have a stretch that would lose its link to the process that ran it.
// insight.request_links has the rule. Either nothing kept shows the process running
// during the stretch any more, or a missed end that pruned Vitals averages bounded now
// reaches to the first average kept (`bounds.until`). Another process could then have
// run the stretch as well, or its own process the requests after it, which nothing shows.
const countUnlinked = async (
  tx: SQL,
  { rawVitalsDays: raw, rollupDays: rollup }: Record<keyof RetentionWindows, Date>,
): Promise<number> => {
  const [row]: { count: number }[] = await tx.unsafe(
    `WITH bounds AS MATERIALIZED (
       SELECT y.name AS system, coalesce((
         SELECT min(v.bucket) + interval '5 minutes' FROM vitals_rollups v
         WHERE v.system = y.name AND NOT (${isPruned({ time: 'bucket' }, '$2')})
       ), 'infinity') AS until
       FROM systems y
     )
     SELECT count(DISTINCT s.session_key)::int AS count
     FROM bounds b JOIN stored_session_stretches s ON s.system = b.system
     JOIN harness_processes p ON p.id = s.process_id
     WHERE s.link = 'linked' AND s.started_at <= greatest($1::timestamptz, b.until)
       AND (
         NOT (
           p.last_seen_at BETWEEN s.started_at AND s.ended_at
           OR EXISTS (
             SELECT 1 FROM harness_process_samples x
             WHERE x.process = p.id AND x.t BETWEEN s.started_at AND s.ended_at
               AND NOT (${isPruned({ time: 't' }, '$1')})
           )
           OR EXISTS (
             SELECT 1 FROM harness_process_rollups x
             WHERE x.process = p.id AND x.bucket >= s.started_at
               AND x.bucket <= s.ended_at - interval '5 minutes'
               AND NOT (${isPruned({ time: 'bucket' }, '$2')})
           )
         )
         OR s.started_at <= b.until AND EXISTS (
           SELECT 1 FROM harness_processes w
           JOIN projected_sessions o ON (o.harness, o.system, o.source, o.session_id)
             = (s.harness, s.system, s.source, s.session_id)
           WHERE w.end_missed AND w.system = s.system AND w.harness = s.harness AND w.id <> p.id
             AND w.ended_at < least(s.started_at, $2::timestamptz)
             AND (w.cwd IS NULL OR w.cwd IN (o.first_cwd, o.last_cwd))
         )
         OR p.end_missed AND p.ended_at < $2::timestamptz AND EXISTS (
           SELECT 1 FROM (
             SELECT min(x.started_at) AS at FROM stored_session_stretches x
             WHERE x.session_key = s.session_key AND x.started_at > s.ended_at
           ) later
           WHERE later.at <= b.until AND NOT EXISTS (
             SELECT 1 FROM harness_processes w
             JOIN projected_sessions o ON (o.harness, o.system, o.source, o.session_id)
               = (s.harness, s.system, s.source, s.session_id)
             WHERE w.system = s.system AND w.harness = s.harness
               AND w.started_at > s.ended_at + interval '2 seconds'
               AND w.started_at <= later.at + interval '2 seconds'
               AND (w.cwd IS NULL OR w.cwd IN (o.first_cwd, o.last_cwd))
           )
         )
       )`,
    [raw, rollup],
  );
  return row?.count ?? 0;
};

// The latest that a run counts as due and not as one that a stopped Hub never makes.
const LATE_MS = 60_000;

// When the next prune is due: an interval after the last one finished, or after the one
// in progress would. Null when no running Hub says.
const nextPruneAt = async (tx: SQL, now: number): Promise<Date | null> => {
  const [row]: { due: number | null; heard_at: Date | null }[] = await tx`
    SELECT heard_at, (
      SELECT (r ->> 'interval_ms')::float8 + CASE
          WHEN (r ->> 'finished_at')::float8 >= (r ->> 'started_at')::float8
            THEN (r ->> 'finished_at')::float8
          ELSE (r ->> 'started_at')::float8 + (r ->> 'budget_ms')::float8
        END
      FROM (SELECT last_runs -> 'prune' AS r FROM hub_status) runs
    ) AS due
    FROM hub_listening
  `;
  if (row?.due == null || row.heard_at === null) {
    return null;
  }
  const isRunning = now - row.heard_at.getTime() <= LISTENING_GAP_MS;
  return isRunning && row.due >= now - LATE_MS ? new Date(row.due) : null;
};

// What the prune would delete if these windows were in force at `now` (epoch
// milliseconds), counted by the prune's own rule. A window that is left out keeps its
// stored value. It changes nothing.
export const previewRetention = (
  sql: SQL,
  { now, windows }: { now: number; windows: RetentionPreviewQuery },
): Promise<RetentionPreview> =>
  sql.begin('ISOLATION LEVEL REPEATABLE READ READ ONLY', async (tx) => {
    const { name } = RETENTION_AREA;
    const { version } = await readSettingsVersion(tx, name);
    const stored = await readStored(tx, name);
    const limits = await readStored(tx, 'conditions');
    const edits = RETENTION_FIELDS.flatMap((field): SettingEdit[] => {
      const value = windows[field];
      return value === undefined ? [] : [{ field, system: null, value }];
    });
    const kept = new Map(stored.map(({ field, value }) => [field, value]));
    const daysOf = (field: (typeof RETENTION_FIELDS)[number]) => {
      const value = windows[field] ?? kept.get(field);
      return typeof value === 'number' ? value : BUILTIN_RETENTION[field];
    };
    const days = { rawVitalsDays: daysOf('rawVitalsDays'), rollupDays: daysOf('rollupDays') };
    const cutoffs = {
      rawVitalsDays: cutoffAt(now, days.rawVitalsDays),
      rollupDays: cutoffAt(now, days.rollupDays),
    };
    const settings: Partial<Record<AreaName, readonly SettingEdit[]>> = {
      conditions: limits,
      retention: RETENTION_FIELDS.map((field) => ({ field, system: null, value: days[field] })),
    };
    const { rows, systemsOf } = await countPruned(tx, cutoffs);
    const windowOf = (field: (typeof RETENTION_FIELDS)[number]) => ({
      cutoff: cutoffs[field].toISOString(),
      days: days[field],
      systems: systemsOf(field),
    });
    return {
      nextPruneBy: (await nextPruneAt(tx, now))?.toISOString() ?? null,
      problems: [...problemsTogether((area) => settings[area] ?? [])],
      rawVitals: {
        ...windowOf('rawVitalsDays'),
        processReadings: rows.processSamples,
        samples: rows.samples,
      },
      reviewedAt: new Date(now).toISOString(),
      rollups: {
        ...windowOf('rollupDays'),
        disk: rows.diskRollups,
        processes: rows.processRollups,
        vitals: rows.vitalsRollups,
      },
      sessions: await countUnlinked(tx, cutoffs),
      shortens: shortenedWindows(edits, stored).length > 0,
      version,
    };
  });
