import type { SilenceSetter } from '@heimdall/schema';
import type { SQL } from 'bun';

import type { Silence } from './silences-types.ts';

type Row = {
  created_at: Date;
  id: string | null;
  setter_id: string | null;
  setter_kind: Exclude<SilenceSetter['kind'], 'unknown'> | null;
  setter_name: string | null;
  system: string;
  until: Date;
};

// The silence each of `systems` has at `now`, for those silenced then. A
// silence that has ended stays in the table and holds nothing. Mirrors the
// Hub's own `activeSilences`.
export const readSilences = async (
  sql: SQL,
  { now, systems }: { now: number; systems: readonly string[] },
): Promise<Map<string, Silence>> => {
  // An older Hub records no setter, and may have no devices to join.
  const [held]: { present: boolean }[] = await sql`
    SELECT EXISTS (
      SELECT FROM pg_attribute WHERE attrelid = to_regclass('silences') AND attname = 'setter_kind'
    ) AS present`;
  const rows: Row[] =
    held?.present === true
      ? await sql`
          SELECT s.system, s.until, s.created_at, s.id::text, s.setter_kind, s.setter_id::text,
            coalesce(d.name, s.setter_name) AS setter_name
          FROM silences s
          LEFT JOIN approved_devices d ON s.setter_kind = 'device' AND d.id = s.setter_id
          WHERE s.system IN ${sql(systems)} AND s.until > ${new Date(now)}`
      : await sql`
          SELECT system, until, created_at, NULL AS id, NULL AS setter_kind, NULL AS setter_id,
            NULL AS setter_name
          FROM silences WHERE system IN ${sql(systems)} AND until > ${new Date(now)}`;
  return new Map(
    rows.map((row) => [
      row.system,
      {
        id: row.id ?? undefined,
        setAt: row.created_at.getTime(),
        setBy: { id: row.setter_id, kind: row.setter_kind ?? 'unknown', name: row.setter_name },
        until: row.until.getTime(),
      },
    ]),
  );
};
