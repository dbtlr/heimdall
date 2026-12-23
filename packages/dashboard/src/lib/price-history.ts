import { PRICE_ORIGINS, tiersOf } from '@heimdall/schema';
import type { DatedPrice, PriceOrigin } from '@heimdall/schema';

import type { Tick } from './axis.ts';
import { barLabel, dayStart, shortBarLabel, shortDay } from './price-words.ts';
import { xPercent } from './time.ts';
import type { Window } from './time.ts';

// A model's prices as lanes over UTC days: for each prompt tier, one lane for each
// source. Within a tier the first source that has started wins, so a lane is in use
// until a lane above it starts.

const DAY_MS = 86_400_000;

export type DraftPrice = {
  from: string;
  isRemoval: boolean;
  // Undefined until both prices are typed.
  label: string | undefined;
  promptOver: number | null;
};

export type Segment = {
  from: number;
  // Where its label goes: on a line above a bar too short for it, or in the bar,
  // which shows as much of it as fits, or none.
  place: 'above' | 'inside';
  short: string;
  state: 'draft' | 'inUse' | 'outranked';
  text: string;
  to: number;
};
export type Lane = { key: PriceOrigin | 'draft'; segments: Segment[] };
export type Tier = {
  // The tier whose price a request in this one takes today: this one, or else the
  // highest one under it that has a price. Undefined when none has.
  inForce: number | null | undefined;
  lanes: Lane[];
  promptOver: number | null;
};
export type PriceHistory = {
  // Changes that are older than the first day drawn.
  earlier: number;
  ticks: Tick[];
  tiers: Tier[];
  window: Window;
};

// How much room a bar's label needs, in percent of the days drawn.
const LABEL_PERCENT = 24;
// The same for one above its bar on the narrowest screen.
const ABOVE_PERCENT = 45;
const LEAST_DAYS_BEFORE = 45;

const windowOf = (prices: readonly DatedPrice[], drafts: readonly DraftPrice[], now: number) => {
  const own = [
    ...prices.filter(({ source }) => source === 'override').map(({ from }) => dayStart(from)),
    ...drafts.map(({ from }) => dayStart(from)),
  ];
  const last = Math.max(now, ...own, ...prices.map(({ from }) => dayStart(from)));
  const first = Math.min(now - LEAST_DAYS_BEFORE * DAY_MS, ...own.map((at) => at - 14 * DAY_MS));
  const from = Math.floor(first / DAY_MS) * DAY_MS;
  // Room for a bar that starts on the last day.
  return { from, to: last + Math.max(8 * DAY_MS, (last - from) * 0.16) };
};

// The label places of one lane, from its newest bar back: a bar too short for its
// label has it above, unless a newer one has taken that room.
const placed = (segments: readonly Omit<Segment, 'place'>[], window: Window): Segment[] => {
  const found: Segment[] = [];
  let free = 100 + ABOVE_PERCENT;
  for (const segment of segments.toReversed()) {
    const [left, right] = [xPercent(segment.from, window), xPercent(segment.to, window)];
    const isTaken = right > free - ABOVE_PERCENT && free <= 100;
    const isAbove = right - left < LABEL_PERCENT && !isTaken;
    if (isAbove) {
      free = right;
    }
    found.unshift({ ...segment, place: isAbove ? 'above' : 'inside' });
  }
  return found;
};

const laneOf = (
  prices: readonly DatedPrice[],
  // When a lane above this one starts.
  outrankedFrom: number,
  window: Window,
): Omit<Segment, 'place'>[] =>
  prices.flatMap((price, index) => {
    const next = prices[index + 1];
    const from = Math.max(dayStart(price.from), window.from);
    const to = next === undefined ? window.to : Math.min(dayStart(next.from), window.to);
    const cut = Math.min(Math.max(outrankedFrom, from), to);
    const words = { short: shortBarLabel(price), text: barLabel(price) };
    return [
      { ...words, from, state: 'inUse' as const, to: cut },
      { ...words, from: cut, state: 'outranked' as const, to },
    ].filter((each) => each.to > each.from);
  });

// The days on the axis: its ends, and each day a price starts, where there is room.
const ticksOf = (starts: readonly number[], window: Window): Tick[] => {
  const ticks: Tick[] = [
    { at: window.from, edge: 'start', label: shortDay(dayOf(window.from)), minor: false },
  ];
  const isClear = (at: number, percent: number, among: readonly Tick[]) =>
    among.every((tick) => Math.abs(xPercent(tick.at, window) - xPercent(at, window)) >= percent);
  for (const at of starts) {
    if (at > window.from && at < window.to && isClear(at, 9, ticks)) {
      ticks.push({
        at,
        edge: 'middle',
        label: shortDay(dayOf(at)),
        minor: !isClear(
          at,
          17,
          ticks.filter(({ minor }) => !minor),
        ),
      });
    }
  }
  return ticks.toSorted((a, b) => a.at - b.at);
};
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

export const priceHistory = (
  prices: readonly DatedPrice[],
  { draft, now }: { draft?: DraftPrice | undefined; now: number },
): PriceHistory => {
  const window = windowOf(prices, draft === undefined ? [] : [draft], now);
  const drafted = draft === undefined ? [] : [{ promptOver: draft.promptOver }];
  const tiers = tiersOf([...prices, ...drafted]);
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const inUse = tiersOf(prices.filter(({ from }) => dayStart(from) <= today));
  return {
    earlier: prices.filter(
      ({ from, promptOver, source }) =>
        dayStart(from) < window.from &&
        // One that a later one replaced before the first day drawn.
        prices.some(
          (each) =>
            each.source === source &&
            each.promptOver === promptOver &&
            each.from > from &&
            dayStart(each.from) <= window.from,
        ),
    ).length,
    ticks: ticksOf(
      [
        ...(draft === undefined ? [] : [dayStart(draft.from)]),
        ...prices
          .filter(({ source }) => source === 'override')
          .map(({ from }) => dayStart(from))
          .toSorted((a, b) => b - a),
        ...prices.map(({ from }) => dayStart(from)).toSorted((a, b) => b - a),
        today,
      ],
      window,
    ),
    tiers: tiers.map((promptOver): Tier => {
      const here = prices.filter((each) => each.promptOver === promptOver);
      let outrankedFrom = Number.POSITIVE_INFINITY;
      const lanes = PRICE_ORIGINS.flatMap((source): Lane[] => {
        const own = here
          .filter((each) => each.source === source)
          .toSorted((a, b) => (a.from < b.from ? -1 : 1));
        const drawn = own.filter((each, index) => {
          const next = own[index + 1];
          return next === undefined || dayStart(next.from) > window.from;
        });
        const segments = placed(laneOf(drawn, outrankedFrom, window), window);
        const [first] = own;
        if (first !== undefined) {
          outrankedFrom = Math.min(outrankedFrom, dayStart(first.from));
        }
        // Every tier says whether a list prices it.
        return segments.length > 0 || source === 'fetched' ? [{ key: source, segments }] : [];
      });
      if (draft !== undefined && draft.promptOver === promptOver) {
        withDraft(lanes, draft, { here, window });
      }
      return {
        inForce: inUse.findLast(
          (each) => each === null || (promptOver !== null && each <= promptOver),
        ),
        lanes,
        promptOver,
      };
    }),
    window,
  };
};

// Puts a draft on the override lane, or on a lane of its own under it where an
// override is already drawn on those days.
const withDraft = (
  lanes: Lane[],
  draft: DraftPrice,
  { here, window }: { here: readonly DatedPrice[]; window: Window },
) => {
  const from = Math.max(dayStart(draft.from), window.from);
  const next = here
    .filter((each) => each.source === 'override' && dayStart(each.from) > from)
    .map((each) => dayStart(each.from));
  const text = draft.isRemoval ? 'Removed' : (draft.label ?? 'New price');
  const [segment] = placed(
    [{ from, short: text, state: 'draft', text, to: Math.min(window.to, ...next) }],
    window,
  );
  const own = lanes.find(({ key }) => key === 'override');
  if (segment === undefined) {
    return;
  }
  if (own === undefined) {
    lanes.unshift({ key: 'override', segments: [segment] });
  } else if (own.segments.some((each) => each.from < segment.to && each.to > segment.from)) {
    lanes.splice(1, 0, { key: 'draft', segments: [segment] });
  } else {
    own.segments.push(segment);
  }
};
