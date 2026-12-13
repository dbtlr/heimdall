import type {
  StatisticPass,
  StatisticReading,
  StatisticsDailyRead,
  StatisticsPassesRead,
  StatisticsRead,
} from '@heimdall/schema';
import type { SQL } from 'bun';

import { instantOf, plain, UNAVAILABLE } from './read-answer.ts';
import { DAY_MS, STATISTICS } from './scale-types.ts';
import type { ScaleReading, Statistic } from './scale-types.ts';
import {
  dailyReadings,
  dueThrough,
  isoDay,
  latestReadings,
  levelsRecorded,
  yesterdayOf,
} from './scale.ts';
import { readSnapshot } from './snapshot.ts';

// The statistics API (ADR-0026): what Doctor reads, for agents, as
// aggregates only. The spec's Statistics API section is the contract.

export const DAILY_PAGE = 500;
export const PASSES_PAGE = 1000;
const PASS_SPAN_MS = 14 * DAY_MS;
const MAX_BIGINT = 9_223_372_036_854_775_807n;

const NOT_MIGRATED = 'The Hub has not yet migrated to record scale levels; upgrade the Hub.';

type Answer<T> = { body: T } | { status: 503; reason: string };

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
  const at = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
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

// The route's own parameters, each given at most once and never empty.
const singleParams = <K extends string>(
  url: URL,
  names: readonly K[],
): Partial<Record<K, string>> | Response => {
  const params: Partial<Record<K, string>> = {};
  for (const name of names) {
    const values = url.searchParams.getAll(name);
    if (values.length > 1 || values.some((value) => value === '')) {
      return plain(400, `Give ${name} once, with a non-empty value.`);
    }
    if (values[0] !== undefined) {
      params[name] = values[0];
    }
  }
  return params;
};

// Runs a read in one snapshot, answering 503 when the database fails or the
// Hub has not migrated.
const answer = async <T>(
  database: () => Promise<SQL>,
  onError: (error: unknown) => void,
  read: (tx: SQL) => Promise<T>,
): Promise<Response> => {
  let result: Answer<T>;
  try {
    result = await readSnapshot(await database(), async (tx) =>
      (await levelsRecorded(tx))
        ? { body: await read(tx) }
        : { reason: NOT_MIGRATED, status: 503 as const },
    );
  } catch (error) {
    onError(error);
    return plain(503, UNAVAILABLE);
  }
  return 'body' in result ? Response.json(result.body) : plain(result.status, result.reason);
};

type AnswerInput = { database: () => Promise<SQL>; onError: (error: unknown) => void };

// `GET /api/v1/statistics`: each statistic's own newest reading.
export const statisticsAnswer = ({ database, now, onError }: AnswerInput & { now: number }) =>
  answer(database, onError, async (tx): Promise<StatisticsRead> => {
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
  });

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
  const statistic = params.statistic === undefined ? undefined : statisticOf(params.statistic);
  if (params.statistic !== undefined && statistic === undefined) {
    return plain(400, `Give statistic as one of: ${STATISTICS.join(', ')}.`);
  }
  const from = params.from === undefined ? undefined : dayOf(params.from);
  const to = params.to === undefined ? undefined : dayOf(params.to);
  if (
    (params.from !== undefined && from === undefined) ||
    (params.to !== undefined && to === undefined)
  ) {
    return plain(400, 'Give from and to as dates that exist, such as 2026-12-01.');
  }
  if (from !== undefined && to !== undefined && from > to) {
    return plain(400, 'Give a from no later than to.');
  }
  const after = params.after === undefined ? undefined : dailyCursorOf(params.after);
  if (params.after !== undefined && after === undefined) {
    return plain(400, 'Give after as the next value an earlier page gave.');
  }
  return answer(database, onError, async (tx): Promise<StatisticsDailyRead> => {
    const rows = await dailyReadings(tx, { after, from, limit: DAILY_PAGE + 1, statistic, to });
    const page = rows.slice(0, DAILY_PAGE);
    const last = page.at(-1);
    return {
      next:
        rows.length > DAILY_PAGE && last !== undefined
          ? `${isoDay(last.day)}.${last.statistic}`
          : null,
      readings: page.map(readingOf),
    };
  });
};

type PassRow = Omit<StatisticPass, 'finishedAt'> & { finishedAt: Date; id: string };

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
  if (params.from === undefined || params.to === undefined) {
    return plain(
      400,
      'Give both from and to, such as from=2026-12-12T00:00Z&to=2026-12-13T00:00Z.',
    );
  }
  const from = instantOf(params.from);
  const to = instantOf(params.to);
  if (from === undefined || to === undefined) {
    return plain(
      400,
      'Give from and to as ISO 8601 dates and times, such as 2026-12-12T14:00:00Z.',
    );
  }
  if (to <= from || to.getTime() - from.getTime() > PASS_SPAN_MS) {
    return plain(400, 'Give a to later than from and at most 14 days after it.');
  }
  const after = params.after === undefined ? undefined : passCursorOf(params.after);
  if (params.after !== undefined && after === undefined) {
    return plain(400, 'Give after as the next value an earlier page gave.');
  }
  return answer(database, onError, async (tx): Promise<StatisticsPassesRead> => {
    const rows: PassRow[] = await tx`
      SELECT id::text AS id, hub_run::text AS "hubRun", ordinal, finished_at AS "finishedAt",
        elapsed_ms AS "elapsedMs", budget_ms AS "budgetMs", outcome, eligible,
        set_aside AS "setAside", pending_ranges AS "pendingRanges"
      FROM scale_passes
      WHERE finished_at >= ${from} AND finished_at < ${to}
        ${after === undefined ? tx`` : tx`AND scale_passes.id > ${after}::bigint`}
      ORDER BY scale_passes.id
      LIMIT ${PASSES_PAGE + 1}`;
    const page = rows.slice(0, PASSES_PAGE);
    return {
      next: rows.length > PASSES_PAGE ? (page.at(-1)?.id ?? null) : null,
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
  });
};
