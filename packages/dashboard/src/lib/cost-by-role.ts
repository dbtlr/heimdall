import type { PeriodTotals } from '../server/agents-overview-types.ts';
import type { MissedTags, RoleSplit } from '../server/role-split-types.ts';
import { costClassColor, costClassLabel, listSeats, roleText } from './cost-roles.ts';
import type { CostClass } from './cost-roles.ts';
import { costWords } from './fleet-board.ts';
import { addTotals, NO_REQUESTS, pricingOf } from './pricing.ts';

/** One review seat's row in the Review column, in the strip's order. */
export type SeatRow = {
  // The cost in words, as other pages state a list-price amount.
  amount: string;
  costUsd: number;
  key: string;
  name: string;
  // A CSS background: a color, or for an unknown seat the hatch.
  shade: string;
};

/** One of the three columns under the strip. */
export type ClassColumn = {
  // As a seat's amount.
  amount: string;
  class: CostClass;
  color: string;
  label: string;
  // The class's share of the priced cost, rounded; undefined when nothing was
  // priced, in the class or at all.
  percent: number | undefined;
};

/** One segment of the 100% strip, as a share of the priced cost. */
export type StripSegment = { color: string; key: string; label: string; widthPercent: number };

export type CostByRoleView = {
  columns: ClassColumn[];
  // Empty when the period has no review cost.
  seats: SeatRow[];
  // Empty when nothing in the period was priced.
  strip: StripSegment[];
  totals: PeriodTotals;
};

const CLASSES: CostClass[] = ['main', 'review', 'delegated'];

const plural = (count: number, one: string, many: string) =>
  `${String(count)} ${count === 1 ? one : many}`;

const sum = (all: readonly PeriodTotals[]) => all.reduce(addTotals, NO_REQUESTS);

// The seats as the strip and its list draw them.
const seatRows = (seats: RoleSplit['seats']): SeatRow[] =>
  listSeats(seats.map((seat) => ({ cost: seat.pricedCostUsd, seat: seat.seat }))).map(
    ({ cost, key, name, seats: listed, shade }) => ({
      amount: costWords(sum(seats.filter(({ seat }) => listed.includes(seat)))),
      costUsd: cost,
      key,
      name,
      shade,
    }),
  );

/**
 * What the Cost by role card draws for a split: a strip of main, each review
 * seat, then delegated, as shares of the priced cost; the three columns; and
 * the seats in the strip's order. A class or seat with no priced cost has no
 * segment, and a split with nothing priced has no strip.
 */
export function costByRole(split: RoleSplit): CostByRoleView {
  const { classes } = split;
  const totals = sum(Object.values(classes));
  const totalUsd = totals.pricedCostUsd;
  const share = (costUsd: number) => (totalUsd > 0 ? (costUsd / totalUsd) * 100 : 0);
  const seats = seatRows(split.seats);
  const columns = CLASSES.map((costClass) => ({
    amount: costWords(classes[costClass]),
    class: costClass,
    color: costClassColor(costClass),
    label: costClassLabel(costClass),
    percent:
      totalUsd > 0 && pricingOf(classes[costClass]) !== 'none'
        ? Math.round(share(classes[costClass].pricedCostUsd))
        : undefined,
  }));
  const segments: StripSegment[] = [
    {
      color: costClassColor('main'),
      key: 'main',
      label: 'Main',
      widthPercent: share(classes.main.pricedCostUsd),
    },
    ...seats.map((seat) => ({
      color: seat.shade,
      key: seat.key,
      label: roleText('review', seat.name),
      widthPercent: share(seat.costUsd),
    })),
    {
      color: costClassColor('delegated'),
      key: 'delegated',
      label: 'Delegated',
      widthPercent: share(classes.delegated.pricedCostUsd),
    },
  ];
  return {
    columns,
    seats,
    strip: totalUsd > 0 ? segments.filter(({ widthPercent }) => widthPercent > 0) : [],
    totals,
  };
}

/** The note beside the card's title: the period, and any requests left unpriced. */
export function costByRoleNote(periodName: string, totals: PeriodTotals): string {
  const note = `${periodName}, at list price`;
  const pricing = pricingOf(totals);
  if (pricing === 'exact') {
    return note;
  }
  const unpriced = `${plural(totals.unpricedRequests, 'request', 'requests')} unpriced`;
  return `${note} · ${pricing === 'at-least' ? 'at least, ' : ''}${unpriced}`;
}

/**
 * The card's closing sentence about Sessions with a role that missed their
 * session tag: `lead` is set apart in bold, and `warn` marks a miss.
 */
export function missedTagsSentence(
  { missed, withRole }: MissedTags,
  rangeText: string,
): { lead: string; rest: string; warn: boolean } {
  if (withRole === 0) {
    return { lead: '', rest: `No Session with a role had a request ${rangeText}.`, warn: false };
  }
  const sessions = withRole === 1 ? 'Session' : 'Sessions';
  if (missed === 0) {
    return {
      lead: '',
      rest:
        withRole === 1
          ? 'The one Session with a role had a session tag.'
          : `All ${String(withRole)} ${sessions} with a role had a session tag.`,
      warn: false,
    };
  }
  const its = missed === 1 ? 'its' : 'their';
  return {
    lead: `${String(missed)} of ${String(withRole)}`,
    rest: ` ${sessions} with a role had no session tag and took it from T3's preamble, so ${its} launcher and any review seat are unknown.`,
    warn: true,
  };
}
