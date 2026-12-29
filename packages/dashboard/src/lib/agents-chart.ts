// The Agents cost chart: its bars in the viewer's time zone, the stack of each
// bar, and its value scale.

import type {
  AgentsBreakdown,
  AgentsRange,
  CostBucket,
  CostCell,
  PeriodTotals,
} from '../server/agents-overview-types.ts';
import { LEGEND_SHOWN, NEUTRAL_COLOR } from './agents-breakdown.ts';
import type { BreakdownRow } from './agents-breakdown.ts';
import { niceDomain } from './chart-scale.ts';
import type { Domain } from './chart-scale.ts';
import { addTotals, NO_REQUESTS } from './pricing.ts';
import { formatClock } from './time.ts';

// The bars for a period from `from` to `now` in `timeZone`: the Today range
// has one per local hour since midnight, the current hour included and still
// partial; the others one per local day, the day `from` falls on first and
// today last. Hours count from the day's first instant, so a clock change
// gives the day 23 or 25 of them.
export const chartBuckets = (
  range: AgentsRange,
  from: number,
  now: number,
  timeZone: string,
): { buckets: CostBucket[]; unit: 'day' | 'hour' } => {
  const at = (ms: number) =>
    Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timeZone);
  const buckets: CostBucket[] = [];
  if (range === 'today') {
    for (let start = at(from); start.epochMilliseconds <= now; start = start.add({ hours: 1 })) {
      buckets.push({
        end: start.add({ hours: 1 }).epochMilliseconds,
        start: start.epochMilliseconds,
      });
    }
    return { buckets, unit: 'hour' };
  }
  const startOf = (day: Temporal.PlainDate) =>
    day.toZonedDateTime({ timeZone }).startOfDay().epochMilliseconds;
  const last = at(now).toPlainDate();
  for (
    let day = at(from).toPlainDate();
    Temporal.PlainDate.compare(day, last) <= 0;
    day = day.add({ days: 1 })
  ) {
    buckets.push({ end: startOf(day.add({ days: 1 })), start: startOf(day) });
  }
  return { buckets, unit: 'day' };
};

// Each hourly bar's name: its "HH:MM" clock time, plus the zone's short name
// (such as "CEST") only on a time that a clock change makes appear twice.
export const hourNames = (buckets: readonly CostBucket[], timeZone: string): string[] => {
  const clocks = buckets.map(({ start }) => formatClock(start, timeZone));
  const zoneName = (start: number) =>
    new Intl.DateTimeFormat('en-GB', { timeZone, timeZoneName: 'short' })
      .formatToParts(start)
      .find((part) => part.type === 'timeZoneName')?.value ?? '';
  return clocks.map((clock, index) =>
    clocks.indexOf(clock) === clocks.lastIndexOf(clock)
      ? clock
      : `${clock} ${zoneName(buckets[index]?.start ?? 0)}`,
  );
};

export type StackSegment = { color: string; key: string; totals: PeriodTotals };
// `totals` sums the bar's requests, whichever segment holds them.
export type BarStack = { segments: StackSegment[]; totals: PeriodTotals };

// The key of the segment that holds every key without a color of its own.
export const OTHERS_KEY = '\u0000others';

const keyOf = (by: AgentsBreakdown, cell: CostCell): string =>
  by === 'project' ? cell.project : cell[by];

// Each bar's stack split by `by`, the segments in the legend's order from the
// bottom up, so a key sits at the same height in every bar. Keys with a color
// of their own (the first LEGEND_SHOWN rows) get a segment each; the rest merge
// into one "others" segment on top. A key whose requests cost $0 or had no list
// price keeps a segment with no cost, so the bar's words can say so.
export const barStacks = (
  cells: readonly CostCell[],
  bucketCount: number,
  by: AgentsBreakdown,
  rows: readonly BreakdownRow[],
): BarStack[] => {
  const order = new Map(rows.map((row, index) => [row.key, index]));
  const colors = new Map(rows.map((row) => [row.key, row.color]));
  const rank = (key: string) => order.get(key) ?? Number.MAX_SAFE_INTEGER;
  const isOther = (key: string) => rank(key) >= LEGEND_SHOWN;
  return Array.from({ length: bucketCount }, (_, bucket) => {
    const amounts = new Map<string, PeriodTotals>();
    for (const cell of cells) {
      if (cell.bucket === bucket && cell.requests > 0) {
        const key = keyOf(by, cell);
        const shown = isOther(key) ? OTHERS_KEY : key;
        amounts.set(shown, addTotals(amounts.get(shown) ?? NO_REQUESTS, cell));
      }
    }
    const segments = [...amounts]
      .map(([key, totals]) => ({ color: colors.get(key) ?? NEUTRAL_COLOR, key, totals }))
      .toSorted((a, b) => rank(a.key) - rank(b.key));
    return { segments, totals: [...amounts.values()].reduce(addTotals, NO_REQUESTS) };
  });
};

// What each key's requests in every bar cost, from the same cells as the
// stacks, and the most any key cost in one bar, which Compare models scales
// every row to.
export const keySeries = (
  cells: readonly CostCell[],
  bucketCount: number,
  by: AgentsBreakdown,
): { most: number; totals: Map<string, PeriodTotals[]> } => {
  const totals = new Map<string, PeriodTotals[]>();
  for (const cell of cells) {
    const key = keyOf(by, cell);
    const bars = totals.get(key) ?? Array.from({ length: bucketCount }, () => NO_REQUESTS);
    bars[cell.bucket] = addTotals(bars[cell.bucket] ?? NO_REQUESTS, cell);
    totals.set(key, bars);
  }
  const most = Math.max(0, ...[...totals.values()].flat().map((bar) => bar.pricedCostUsd));
  return { most, totals };
};

// The value scale: from $0 to a whole multiple of two steps at or above
// `most`, the step 1, 2, or 5 times a power of ten, so the top, middle, and
// bottom labels are whole amounts. With no cost it runs to $0.02.
export const costDomain = (most: number): Domain => {
  for (let power = 0.01; ; power *= 10) {
    for (const base of [1, 2, 5]) {
      const step = base * power;
      if (2 * step >= most) {
        return niceDomain([0, Math.max(most, step)], step);
      }
    }
  }
};
