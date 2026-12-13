import type { SQL } from 'bun';

import { DAY_MS, SCALE_DAYS, STATISTICS } from './scale-types.ts';
import type { ScaleRange, ScaleRead, ScaleReading, Statistic } from './scale-types.ts';
import { readSnapshot } from './snapshot.ts';

// The Hub waits for 70 seconds of pass coverage, then collects on the
// next hourly tick. Count a missing night only after that opportunity.
const FIRST_CHECK_MS = 70_000 + 3_600_000;

// UTC days are the days summarized, not the times the Hub evaluated them.
// Read the latest of each statistic independently: a missed point sample has no row.
export const readScale = (
  sql: SQL,
  {
    now,
    range,
    statistic,
  }: {
    now: number;
    range: ScaleRange;
    statistic: Statistic;
  },
): Promise<ScaleRead | null> =>
  readSnapshot(sql, async (tx) => {
    const [schema]: { ready: boolean }[] = await tx`
    SELECT EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('scale_daily')
      AND attname='level' AND NOT attisdropped) AS ready`;
    if (!schema?.ready) {
      return null;
    }

    const today = Math.floor(now / DAY_MS) * DAY_MS;
    const yesterday = today - DAY_MS;
    // Keep the selected statistic's retained evidence, even when a held level
    // was last confirmed before the visible range. Never rescan the archive.
    const rows: ScaleReading[] = await tx`
    SELECT statistic, (day - DATE '1970-01-01')::float8 * 86400000 AS day,
      (extract(epoch from observed_at)*1000)::float8 AS "observedAt",
      quality, value, unit, warning_limit AS "warningLimit", alert_limit AS "alertLimit",
      level, changed_from AS "changedFrom",
      (extract(epoch from level_since)*1000)::float8 AS "levelSince",
      (extract(epoch from level_observed_at)*1000)::float8 AS "levelObservedAt"
    FROM (
      SELECT *, min(day) OVER () AS first_day, max(day) OVER (PARTITION BY statistic) AS last_day
      FROM scale_daily WHERE statistic IN ${tx([...STATISTICS])}
        AND day <= ${new Date(yesterday).toISOString().slice(0, 10)}::date
    ) daily
    WHERE day=first_day OR day=last_day OR statistic=${statistic}
    ORDER BY day, statistic`;
    const pending = rows.at(-1)?.day !== yesterday && now - today < FIRST_CHECK_MS;
    const to = pending ? yesterday - DAY_MS : yesterday;
    // The time before the first collection is not missing evidence.
    const from = Math.max(rows[0]?.day ?? to, to - (SCALE_DAYS[range] - 1) * DAY_MS);
    const latest = new Map<Statistic, ScaleReading>();
    for (const row of rows) {
      latest.set(row.statistic, row);
    }
    const selected = rows.filter((row) => row.statistic === statistic);
    const confirmedAt = latest.get(statistic)?.levelObservedAt;
    return {
      confirmed: selected.findLast((row) => row.observedAt === confirmedAt && row.value !== null),
      from,
      history: selected.filter((row) => row.day >= from),
      latest: [...latest.values()].toSorted((a, b) => a.day - b.day),
      to,
    };
  });
