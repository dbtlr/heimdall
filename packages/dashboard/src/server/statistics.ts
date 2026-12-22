import {
  HUB_REFRESH_MAX_PASSES,
  HUB_STATISTICS_MAX_GAPS,
  HUB_STATISTICS_MAX_READINGS,
} from '@heimdall/schema';
import type {
  HubRefreshPassesQuery,
  HubRefreshPassesRead,
  HubStatisticsDailyQuery,
  HubStatisticsDailyRead,
  HubStatisticsRead,
  StatisticPass,
  StatisticReading,
  StatisticsDailyRead,
  StatisticsPassesRead,
  StatisticsRead,
} from '@heimdall/schema';
import type { SQL } from 'bun';

import {
  boundOf,
  boundText,
  compareSpan,
  microsecondsUp,
  plain,
  singleParamError,
  singleParams,
  UNAVAILABLE,
} from './read-answer.ts';
import type { Bound } from './read-answer.ts';
import { DAY_MS, STATISTICS } from './scale-types.ts';
import type { ScaleReading, Statistic } from './scale-types.ts';
import {
  dailyReadings,
  dueThrough,
  firstReadingDay,
  isoDay,
  latestReadings,
  levelsRecorded,
  yesterdayOf,
} from './scale.ts';
import { readSnapshot, settleAll } from './snapshot.ts';

// The statistics API: what Doctor reads, for agents, as
// aggregates only.

export const DAILY_PAGE = 500;
export const PASSES_PAGE = 1000;
const PASS_SPAN_MS = 14 * DAY_MS;
const MAX_BIGINT = 9_223_372_036_854_775_807n;

const NOT_MIGRATED = 'The Hub has not yet migrated to record scale levels; upgrade the Hub.';

const statisticsSnapshot = <T>(sql: SQL, read: (tx: SQL) => Promise<T>) =>
  readSnapshot(sql, async (tx) => ((await levelsRecorded(tx)) ? read(tx) : NOT_MIGRATED));

const isoTime = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

const readingOf = (row: ScaleReading): StatisticReading => ({
  alertLimit: row.alertLimit,
  changedFrom: row.changedFrom,
  day: isoDay(row.day),
  level: row.level,
  levelObservedAt: isoTime(row.levelObservedAt),
  levelSince: isoTime(row.levelSince),
  observedAt: new Date(row.observedAt).toISOString(),
  quality: row.quality,
  statistic: row.statistic,
  unit: row.unit,
  value: row.value,
  warningLimit: row.warningLimit,
});

// A `YYYY-MM-DD` day that exists, as epoch milliseconds.
const dayOf = (value: string): number | undefined => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) {
    return undefined;
  }
  // setUTCFullYear, unlike Date.UTC, keeps the years 0 to 99 as written.
  const at = new Date(0).setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return isoDay(at) === value ? at : undefined;
};

const statisticOf = (value: string): Statistic | undefined =>
  STATISTICS.find((name) => name === value);

// A daily cursor, `<day>.<statistic>`, as `next` gives it.
const dailyCursorOf = (value: string) => {
  const dot = value.indexOf('.');
  const day = dayOf(value.slice(0, dot));
  const statistic = statisticOf(value.slice(dot + 1));
  return dot === -1 || day === undefined || statistic === undefined
    ? undefined
    : { day, statistic };
};

// A passes cursor: a pass id, a positive bigint without leading zeros.
const passCursorOf = (value: string): string | undefined =>
  /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= MAX_BIGINT ? value : undefined;

// Runs a read in one snapshot, answering 503 when the database fails or the
// Hub has not migrated.
const answer = async <T>(
  database: () => Promise<SQL>,
  onError: (error: unknown) => void,
  read: (tx: SQL) => Promise<T>,
): Promise<Response> => {
  try {
    const result = await statisticsSnapshot(await database(), read);
    return typeof result === 'string' ? plain(503, result) : Response.json(result);
  } catch (error) {
    onError(error);
    return plain(503, UNAVAILABLE);
  }
};

type AnswerInput = { database: () => Promise<SQL>; onError: (error: unknown) => void };

// `GET /api/v1/statistics`: each statistic's own newest reading.
export const statisticsAnswer = ({ database, now, onError }: AnswerInput & { now: number }) =>
  answer(database, onError, (tx) => latestStatistics(tx, now));

const latestStatistics = async (tx: SQL, now: number): Promise<StatisticsRead> => {
  const rows = await latestReadings(tx, yesterdayOf(now));
  const newest = rows.length === 0 ? undefined : Math.max(...rows.map((row) => row.day));
  const { pending, to } = dueThrough(now, newest);
  return {
    expectedThrough: isoDay(to),
    pending,
    statistics: STATISTICS.map((statistic) => {
      const row = rows.find((reading) => reading.statistic === statistic);
      return { latest: row === undefined ? null : readingOf(row), statistic };
    }),
    summarizedThrough: newest === undefined ? null : isoDay(newest),
  };
};

export const readHubStatistics = (sql: SQL, { now }: { now: number }) =>
  statisticsSnapshot(sql, async (tx): Promise<HubStatisticsRead> => ({
    now: new Date(now).toISOString(),
    ...(await latestStatistics(tx, now)),
  }));

const dailyFilter = (
  params: Partial<Record<keyof HubStatisticsDailyQuery, string | undefined>>,
) => {
  if (params.after === '') {
    return singleParamError('after');
  }
  const statistic = params.statistic === undefined ? undefined : statisticOf(params.statistic);
  if (params.statistic !== undefined && statistic === undefined) {
    return `Give statistic as one of: ${STATISTICS.join(', ')}.`;
  }
  const from = params.from === undefined ? undefined : dayOf(params.from);
  const to = params.to === undefined ? undefined : dayOf(params.to);
  if (
    (params.from !== undefined && from === undefined) ||
    (params.to !== undefined && to === undefined)
  ) {
    return 'Give from and to as dates that exist, such as 2026-12-01.';
  }
  if (from !== undefined && to !== undefined && from > to) {
    return 'Give a from no later than to.';
  }
  const after = params.after === undefined ? undefined : dailyCursorOf(params.after);
  if (params.after !== undefined && after === undefined) {
    return 'Give after as the next value an earlier page gave.';
  }
  return { after, from, statistic, to };
};

type DailyFilter = Exclude<ReturnType<typeof dailyFilter>, string>;

const dailyPage = (rows: ScaleReading[], limit: number): StatisticsDailyRead => {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    next:
      rows.length > limit && last !== undefined ? `${isoDay(last.day)}.${last.statistic}` : null,
    readings: page.map(readingOf),
  };
};

// `GET /api/v1/statistics/daily`: stored readings, a page at a time.
export const statisticsDailyAnswer = async ({
  database,
  onError,
  url,
}: AnswerInput & { url: URL }) => {
  const params = singleParams(url, ['statistic', 'from', 'to', 'after'] as const);
  if (params instanceof Response) {
    return params;
  }
  const filter = dailyFilter(params);
  if (typeof filter === 'string') {
    return plain(400, filter);
  }
  return answer(database, onError, async (tx) =>
    dailyPage(await dailyReadings(tx, { ...filter, limit: DAILY_PAGE + 1 }), DAILY_PAGE),
  );
};

// Walk stored days in order. A long outage adds one gap, regardless of its length.
const gapsBetween = (
  rows: ScaleReading[],
  selected: Statistic | undefined,
  from: number,
  to: number,
) => {
  const gaps: HubStatisticsDailyRead['gaps'] = [];
  for (const statistic of selected === undefined ? STATISTICS : [selected]) {
    let start = from;
    const addGap = (end: number) => {
      if (start <= end) {
        gaps.push({ from: isoDay(start), statistic, to: isoDay(end) });
      }
    };
    for (const row of rows) {
      if (row.statistic === statistic && row.day <= to) {
        addGap(row.day - DAY_MS);
        start = row.day + DAY_MS;
      }
    }
    addGap(to);
  }
  return gaps;
};

const dailyHistory = async (
  tx: SQL,
  now: number,
  { after, from, statistic, to }: DailyFilter,
): Promise<HubStatisticsDailyRead> => {
  const [latest, [first], rows] = await settleAll([
    latestStatistics(tx, now),
    firstReadingDay(tx, yesterdayOf(now)),
    dailyReadings(tx, { from, statistic, to }),
  ]);
  const { expectedThrough, pending, summarizedThrough } = latest;
  const end = Date.parse(expectedThrough);
  const gaps =
    first?.day == null
      ? []
      : gapsBetween(
          rows,
          statistic,
          Math.max(first.day, from ?? first.day),
          Math.min(end, to ?? end),
        );
  const remaining =
    after === undefined
      ? rows
      : rows.filter(
          (row) =>
            row.day > after.day || (row.day === after.day && row.statistic > after.statistic),
        );
  const page = dailyPage(remaining, HUB_STATISTICS_MAX_READINGS);
  return {
    ...page,
    expectedThrough,
    gaps: gaps.slice(0, HUB_STATISTICS_MAX_GAPS),
    now: new Date(now).toISOString(),
    omitted: {
      gaps: Math.max(0, gaps.length - HUB_STATISTICS_MAX_GAPS),
      readings: remaining.length - page.readings.length,
    },
    pending,
    summarizedThrough,
  };
};

export const readHubStatisticsDaily = async (
  sql: SQL,
  { now, query }: { now: number; query: HubStatisticsDailyQuery },
) => {
  const filter = dailyFilter(query);
  return typeof filter === 'string'
    ? filter
    : statisticsSnapshot(sql, (tx) => dailyHistory(tx, now, filter));
};

type PassRow = Omit<StatisticPass, 'finishedAt'> & { finishedAt: Date; id: string };

const passFilter = (params: Partial<HubRefreshPassesQuery>) => {
  for (const key of ['from', 'to', 'after'] as const) {
    if (params[key] === '') {
      return singleParamError(key);
    }
  }
  if (params.from === undefined || params.to === undefined) {
    return 'Give both from and to, such as from=2026-12-12T00:00Z&to=2026-12-13T00:00Z.';
  }
  const from = boundOf(params.from);
  const to = boundOf(params.to);
  if (from === undefined || to === undefined) {
    return 'Give from and to as ISO 8601 dates and times, such as 2026-12-12T14:00:00Z.';
  }
  if (compareSpan(from, to, 0) <= 0 || compareSpan(from, to, PASS_SPAN_MS) > 0) {
    return 'Give a to later than from and at most 14 days after it.';
  }
  const after = params.after === undefined ? undefined : passCursorOf(params.after);
  if (params.after !== undefined && after === undefined) {
    return 'Give after as the next value an earlier page gave.';
  }
  return { after, from, to };
};

type PassFilter = Exclude<ReturnType<typeof passFilter>, string>;

const boundSql = (tx: SQL, bound: Bound) =>
  tx`(${bound.at}::timestamptz + ${microsecondsUp(bound)}::int * interval '1 microsecond')`;

// The passes a window holds: `from` inclusive, `to` exclusive.
const inWindow = (tx: SQL, { from, to }: PassFilter) =>
  tx`finished_at >= ${boundSql(tx, from)} AND finished_at < ${boundSql(tx, to)}`;

const passPage = async (
  tx: SQL,
  filter: PassFilter,
  limit: number,
): Promise<StatisticsPassesRead> => {
  const { after } = filter;
  const rows: PassRow[] = await tx`
      SELECT id::text AS id, hub_run::text AS "hubRun", ordinal, finished_at AS "finishedAt",
        elapsed_ms AS "elapsedMs", budget_ms AS "budgetMs", outcome, eligible,
        set_aside AS "setAside", pending_ranges AS "pendingRanges"
      FROM scale_passes
      WHERE ${inWindow(tx, filter)}
        ${after === undefined ? tx`` : tx`AND scale_passes.id > ${after}::bigint`}
      ORDER BY scale_passes.id
      LIMIT ${limit + 1}`;
  const page = rows.slice(0, limit);
  return {
    next: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    passes: page.map((row) => ({
      budgetMs: row.budgetMs,
      elapsedMs: row.elapsedMs,
      eligible: row.eligible,
      finishedAt: row.finishedAt.toISOString(),
      hubRun: row.hubRun,
      ordinal: row.ordinal,
      outcome: row.outcome,
      pendingRanges: row.pendingRanges,
      setAside: row.setAside,
    })),
  };
};

// `GET /api/v1/statistics/passes`: refresh passes in a bounded range.
export const statisticsPassesAnswer = async ({
  database,
  onError,
  url,
}: AnswerInput & { url: URL }) => {
  const params = singleParams(url, ['from', 'to', 'after'] as const);
  if (params instanceof Response) {
    return params;
  }
  const filter = passFilter(params);
  return typeof filter === 'string'
    ? plain(400, filter)
    : answer(database, onError, (tx) => passPage(tx, filter, PASSES_PAGE));
};

// Summarize the whole window; only the remaining count depends on the cursor.
// An ordinal is skipped when it lies between a Hub run's lowest and highest in
// the window and no stored pass of that run has it, whenever it finished.
const passSummary = async (tx: SQL, filter: PassFilter) => {
  type Counts = HubRefreshPassesRead['summary']['outcomes'] & {
    hubRuns: number;
    passes: number;
    remaining: number;
    skippedOrdinals: number;
  };
  const [counts]: Counts[] = await tx`
    WITH window_passes AS (
      SELECT id, hub_run, outcome, ordinal FROM scale_passes WHERE ${inWindow(tx, filter)}
    ), runs AS (
      SELECT hub_run, min(ordinal) AS lowest, max(ordinal) AS highest
      FROM window_passes GROUP BY hub_run
    ), skipped AS (
      SELECT runs.highest::bigint - runs.lowest + 1 - count(DISTINCT stored.ordinal) AS ordinals
      FROM runs JOIN scale_passes stored
        ON stored.hub_run = runs.hub_run
        AND stored.ordinal BETWEEN runs.lowest AND runs.highest
      GROUP BY runs.hub_run, runs.lowest, runs.highest
    )
    SELECT count(*)::int AS passes, count(DISTINCT hub_run)::int AS "hubRuns",
      count(*) FILTER (WHERE id > ${filter.after ?? '0'}::bigint)::int AS remaining,
      count(*) FILTER (WHERE outcome = 'success')::int AS success,
      count(*) FILTER (WHERE outcome = 'session_failure')::int AS session_failure,
      count(*) FILTER (WHERE outcome = 'abort')::int AS abort,
      (SELECT coalesce(sum(ordinals), 0)::float8 FROM skipped) AS "skippedOrdinals"
    FROM window_passes`;
  if (counts === undefined) {
    throw new Error('Missing refresh pass summary');
  }
  const { hubRuns, passes, remaining, skippedOrdinals, ...outcomes } = counts;
  return { remaining, summary: { hubRuns, outcomes, passes, skippedOrdinals } };
};

export const readHubRefreshPasses = async (
  sql: SQL,
  { now, query }: { now: number; query: HubRefreshPassesQuery },
) => {
  const filter = passFilter(query);
  if (typeof filter === 'string') {
    return filter;
  }
  return statisticsSnapshot(sql, async (tx): Promise<HubRefreshPassesRead> => {
    const [page, { remaining, summary }] = await settleAll([
      passPage(tx, filter, HUB_REFRESH_MAX_PASSES),
      passSummary(tx, filter),
    ]);
    return {
      ...page,
      from: boundText(filter.from),
      now: new Date(now).toISOString(),
      omitted: { passes: remaining - page.passes.length },
      summary,
      to: boundText(filter.to),
    };
  });
};
