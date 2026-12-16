import type { SQL } from 'bun';

import { DAY_MS, SCALE_DAYS, STATISTICS } from './scale-types.ts';
import type { ScaleRange, ScaleRead, ScaleReading, Statistic } from './scale-types.ts';
import { readSnapshot, settleAll } from './snapshot.ts';

// The Hub waits for 70 seconds of pass coverage, then collects on the
// next hourly tick. Count a missing night only after that opportunity.
const FIRST_CHECK_MS = 70_000 + 3_600_000;

export const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// The UTC day before `now`'s, the newest a nightly pass can have summarized.
export const yesterdayOf = (now: number) => Math.floor(now / DAY_MS) * DAY_MS - DAY_MS;

// Whether the Hub has migrated to record levels; an older Hub cannot be read.
export const levelsRecorded = async (tx: SQL): Promise<boolean> => {
  const [schema]: { ready: boolean }[] = await tx`
    SELECT EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('scale_daily')
      AND attname='level' AND NOT attisdropped) AS ready`;
  return schema?.ready === true;
};

// The newest day the Hub should have summarized by `now`, given the newest
// day it has: yesterday, or the day before until tonight's first chance.
export const dueThrough = (
  now: number,
  newestDay: number | undefined,
): { pending: boolean; to: number } => {
  const yesterday = yesterdayOf(now);
  const pending = newestDay !== yesterday && now - (yesterday + DAY_MS) < FIRST_CHECK_MS;
  return { pending, to: pending ? yesterday - DAY_MS : yesterday };
};

const readingColumns = (tx: SQL) => tx`
  statistic, (day - DATE '1970-01-01')::float8 * 86400000 AS day,
  (extract(epoch from observed_at)*1000)::float8 AS "observedAt",
  quality, value, unit, warning_limit AS "warningLimit", alert_limit AS "alertLimit",
  level, changed_from AS "changedFrom",
  (extract(epoch from level_since)*1000)::float8 AS "levelSince",
  (extract(epoch from level_observed_at)*1000)::float8 AS "levelObservedAt"`;

// Each statistic's own newest reading on or before `to`, one index probe per
// statistic: a missed point sample has no row, so one statistic's latest day
// says nothing of another's.
export const latestReadings = (tx: SQL, to: number): Promise<ScaleReading[]> => tx`
  SELECT r.* FROM unnest(${[...STATISTICS]}::text[]) AS s (statistic)
  CROSS JOIN LATERAL (
    SELECT ${readingColumns(tx)} FROM scale_daily
    WHERE scale_daily.statistic = s.statistic AND scale_daily.day <= ${isoDay(to)}::date
    ORDER BY scale_daily.day DESC LIMIT 1
  ) r
  ORDER BY r.statistic`;

// Stored readings as Doctor and the statistics API share them, oldest day
// first and by statistic name in code-unit order within a day, so `after`
// continues where an earlier page stopped. Gaps stay gaps.
export const dailyReadings = (
  tx: SQL,
  {
    after,
    from,
    limit,
    statistic,
    to,
  }: {
    after?: { day: number; statistic: Statistic } | undefined;
    from?: number | undefined;
    limit?: number | undefined;
    statistic?: Statistic | undefined;
    to?: number | undefined;
  },
): Promise<ScaleReading[]> => tx`
  SELECT ${readingColumns(tx)}
  FROM scale_daily
  WHERE statistic IN ${tx([...STATISTICS])}
    ${statistic === undefined ? tx`` : tx`AND statistic = ${statistic}`}
    ${from === undefined ? tx`` : tx`AND scale_daily.day >= ${isoDay(from)}::date`}
    ${to === undefined ? tx`` : tx`AND scale_daily.day <= ${isoDay(to)}::date`}
    ${
      after === undefined
        ? tx``
        : tx`AND (scale_daily.day, statistic COLLATE "C")
            > (${isoDay(after.day)}::date, ${after.statistic} COLLATE "C")`
    }
  ORDER BY scale_daily.day, statistic COLLATE "C"
  ${limit === undefined ? tx`` : tx`LIMIT ${limit}`}`;

// Doctor and daily gaps start at the first collection of any statistic.
export const firstReadingDay = (tx: SQL, yesterday: number): Promise<{ day: number | null }[]> =>
  tx`SELECT (min(day) - DATE '1970-01-01')::float8 * 86400000 AS day FROM scale_daily
        WHERE statistic IN ${tx([...STATISTICS])} AND day <= ${isoDay(yesterday)}::date`;

// UTC days are the days summarized, not the times the Hub evaluated them.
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
    if (!(await levelsRecorded(tx))) {
      return null;
    }
    const yesterday = yesterdayOf(now);
    // Keep the selected statistic's retained evidence, even when a held level
    // was last confirmed before the visible range. Never rescan the archive.
    const [newest, selected, [first]] = await settleAll([
      latestReadings(tx, yesterday),
      dailyReadings(tx, { statistic, to: yesterday }),
      firstReadingDay(tx, yesterday),
    ]);
    const latest = newest.toSorted((a, b) => a.day - b.day);
    const { to } = dueThrough(now, latest.at(-1)?.day);
    // The time before the first collection is not missing evidence.
    const from = Math.max(first?.day ?? to, to - (SCALE_DAYS[range] - 1) * DAY_MS);
    const confirmedAt = latest.find((row) => row.statistic === statistic)?.levelObservedAt;
    return {
      confirmed: selected.findLast((row) => row.observedAt === confirmedAt && row.value !== null),
      from,
      history: selected.filter((row) => row.day >= from),
      latest,
      to,
    };
  });
