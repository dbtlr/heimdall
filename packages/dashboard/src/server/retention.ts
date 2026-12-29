import {
  BUILTIN_RETENTION,
  RetentionInUseSchema,
  RunningSettingsSchema,
  StoredRetentionSchema,
} from '@heimdall/schema';
import type { RetentionWindows, RunningSettings, StoredRetention } from '@heimdall/schema';
import type { SQL } from 'bun';

import { iso, provenance } from './setting-rows.ts';
import type { StoredRow } from './setting-rows.ts';

// How long the Hub keeps Vitals, for every reader of them, and what it holds within
// that. No reader assumes a length (docs/architecture.md, "Shorten a retention window").

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

export type Retention = {
  // What the running Hub recorded that it uses; undefined when none did.
  active: RetentionWindows | undefined;
  running: RunningSettings | undefined;
  stored: StoredRetention[];
  // The newest stored version, or 0 for a Hub that predates it.
  version: number;
  // What a reader goes by: the active windows, or where no Hub recorded any the
  // stored ones, or the built-in ones.
  windows: RetentionWindows;
};

export const readRetention = async (tx: SQL): Promise<Retention> => {
  const [status]: { retention: unknown; started_at: Date | null }[] = await tx`
    SELECT to_jsonb(h) -> 'settings' -> 'retention' AS retention, h.started_at
    FROM (SELECT 1) one LEFT JOIN hub_status h ON true`;
  const recorded = RunningSettingsSchema.safeParse(status?.retention).data;
  const running =
    recorded !== undefined && recorded.startedAt === status?.started_at?.getTime()
      ? recorded
      : undefined;
  const active = RetentionInUseSchema.safeParse(running?.inUse).data;
  const [held]: { present: boolean }[] =
    await tx`SELECT to_regclass('hub_settings') IS NOT NULL AS present`;
  const [area]: { version: number }[] =
    held?.present === true
      ? await tx`SELECT version FROM hub_settings_areas WHERE area = 'retention'`
      : [];
  const rows: StoredRow[] =
    area === undefined
      ? []
      : await tx`
          SELECT s.system, s.field, s.value, s.origin, s.set_at, s.manager, s.actor_kind,
            s.actor_id, coalesce(d.name, s.actor_name) AS actor_name
          FROM hub_settings s
          LEFT JOIN approved_devices d ON s.actor_kind = 'device' AND d.id::text = s.actor_id
          WHERE s.area = 'retention' ORDER BY s.field`;
  // A newer Hub can store a setting this version does not know.
  const stored = rows.flatMap((row) => {
    const { data } = StoredRetentionSchema.safeParse({
      ...provenance(row),
      field: row.field,
      value: row.value,
    });
    return data === undefined ? [] : [data];
  });
  const fallback = { ...BUILTIN_RETENTION };
  for (const { field, value } of stored) {
    fallback[field] = value ?? BUILTIN_RETENTION[field];
  }
  return {
    active,
    running,
    stored,
    version: area?.version ?? 0,
    windows: active ?? fallback,
  };
};

// Whether to read one System's raw samples from `from` on: within the active window, and
// only where it still has them.
export const hasRawFrom = async (
  sql: SQL,
  { from, now, system }: { from: number; now: number; system: string },
): Promise<boolean> => {
  const { windows } = await readRetention(sql);
  return from >= now - windows.rawVitalsDays * DAY_MS && stillHasRaw(sql, { from, system });
};

// Whether one System still has its raw samples from `from` on. A prune takes the oldest
// first, so the first rollup from there tells: it counts the samples it was made from,
// and more than are left means that they went. That holds after a window grew too, when
// the window alone would promise samples that a shorter one had pruned.
export const stillHasRaw = async (
  sql: SQL,
  { from, system }: { from: number; system: string },
): Promise<boolean> => {
  const [first]: { whole: boolean }[] = await sql`
    SELECT r.samples <= (
      SELECT count(*) FROM vitals_samples v
      WHERE v.system = r.system AND v.t >= r.bucket AND v.t < r.bucket + interval '5 minutes'
    ) AS whole
    FROM vitals_rollups r
    WHERE r.system = ${system} AND r.bucket > ${new Date(from)}::timestamptz - interval '5 minutes'
    ORDER BY r.bucket LIMIT 1`;
  return first?.whole ?? true;
};

// What the Hub holds of one kind of history: how many rows each day or week back from
// now has, the oldest first, and since when.
export type Reach = {
  // The rows of each `widthMs` before now, from the one that holds the oldest row. Each
  // is made of whole hours of raw samples, or whole UTC days of rollups.
  bars: number[];
  // The room it takes in the database.
  bytes: number;
  oldestAt: string | null;
  widthMs: number;
};
export type RetentionReach = { raw: Reach; rollups: Reach };

const KINDS = {
  raw: ['vitals_samples', 'harness_process_samples'],
  rollups: ['vitals_rollups', 'disk_rollups', 'harness_process_rollups'],
};

// The rows that the Hub counted of `kinds`, by how many `widthMs` before `now` their
// hour or day ended.
const readBars = async (
  tx: SQL,
  {
    kinds,
    now,
    unitMs,
    widthMs,
  }: { kinds: string[]; now: number; unitMs: number; widthMs: number },
): Promise<number[]> => {
  const counted: { age: number; rows: string }[] = await tx`
    SELECT greatest(0, floor(extract(epoch FROM ${new Date(now - unitMs)}::timestamptz - since)
             / ${widthMs / 1000}))::int AS age,
           sum(rows)::text AS rows
    FROM kept_vitals WHERE kind IN ${tx(kinds)} GROUP BY 1 HAVING sum(rows) > 0`;
  const bars = Array.from({ length: Math.max(0, ...counted.map(({ age }) => age + 1)) }, () => 0);
  for (const { age, rows } of counted) {
    bars[bars.length - 1 - age] = Number(rows);
  }
  return bars;
};

const readBytes = async (tx: SQL, kinds: readonly string[]): Promise<number> => {
  const sizes: { bytes: string }[] = await tx`
    SELECT pg_total_relation_size(to_regclass(kind))::text AS bytes
    FROM jsonb_array_elements_text(${JSON.stringify(kinds)}::text::jsonb) AS k (kind)`;
  return sizes.reduce((sum, { bytes }) => sum + Number(bytes), 0);
};

// The bars of the Retention section, from the counts the Hub keeps of its rows, or
// undefined for a Hub too old to keep any.
export const readRetentionReach = async (
  tx: SQL,
  { now }: { now: number },
): Promise<RetentionReach | undefined> => {
  // to_regclass alone finds a table that arrived after this snapshot, which sees no rows
  // in it. A read of the catalog goes by the snapshot.
  const [counts]: { present: boolean }[] = await tx`
    SELECT EXISTS (SELECT 1 FROM pg_class WHERE oid = to_regclass('kept_vitals')) AS present`;
  if (counts?.present !== true) {
    return undefined;
  }
  const [oldest]: { raw: Date | null; rollup: Date | null }[] = await tx`
    SELECT min(v.t) AS raw, min(r.bucket) AS rollup FROM systems s
    LEFT JOIN LATERAL (SELECT min(t) AS t FROM vitals_samples WHERE system = s.name) v ON true
    LEFT JOIN LATERAL (SELECT min(bucket) AS bucket FROM vitals_rollups WHERE system = s.name) r ON true`;
  return {
    raw: {
      bars: await readBars(tx, { kinds: KINDS.raw, now, unitMs: DAY_MS / 24, widthMs: DAY_MS }),
      bytes: await readBytes(tx, KINDS.raw),
      oldestAt: iso(oldest?.raw),
      widthMs: DAY_MS,
    },
    rollups: {
      bars: await readBars(tx, { kinds: KINDS.rollups, now, unitMs: DAY_MS, widthMs: WEEK_MS }),
      bytes: await readBytes(tx, KINDS.rollups),
      oldestAt: iso(oldest?.rollup),
      widthMs: WEEK_MS,
    },
  };
};
