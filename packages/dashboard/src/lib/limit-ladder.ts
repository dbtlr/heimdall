import type { ConditionLevel, LimitKind } from '@heimdall/schema';

import type { Tick } from './axis.ts';
import { valueIn } from './limit-config.ts';
import type { GapProblem, LimitConfig, Scope } from './limit-config.ts';
import { LIMIT_LEVELS, limitText } from './limit-kinds.ts';
import { conflictText } from './limit-words.ts';

// Where the ladder draws each limit of one level: the fleet default's or one
// System's.

export type LadderMark = {
  // Where the Hub judges now, when that is another value than this one.
  active: number | undefined;
  isConflicting: boolean;
  isDraft: boolean;
  level: ConditionLevel;
  // Where recovery from this level begins.
  recovery: number;
  value: number;
};

export type LadderLane = {
  conflict: { from: number; text: string; to: number } | undefined;
  // A recovery margin that leaves the note no room to clear, which has no place on
  // the scale.
  marginConflict: string | undefined;
  marks: LadderMark[];
  system: Scope;
};

// One lane as `next` would leave it, against the limits in force.
export const ladderLane = (
  kind: LimitKind,
  system: Scope,
  {
    active,
    conflicts,
    next,
  }: { active: LimitConfig; conflicts: readonly GapProblem[]; next: LimitConfig },
): LadderLane => {
  const isMargin = ({ lower }: GapProblem) => lower.field === `${kind}.hysteresis`;
  const here = conflicts.filter((each) => each.system === system);
  const conflict = here.find((each) => !isMargin(each));
  const ofMargin = here.find((each) => isMargin(each));
  const margin = valueIn(next, system, `${kind}.hysteresis`);
  return {
    conflict: conflict && {
      from: Math.min(conflict.lower.value, conflict.upper.value),
      text: conflictText(conflict),
      to: Math.max(conflict.lower.value, conflict.upper.value),
    },
    marginConflict: ofMargin && conflictText(ofMargin),
    marks: LIMIT_LEVELS.map((level) => {
      const field = `${kind}.${level}`;
      const value = valueIn(next, system, field);
      const now = valueIn(active, system, field);
      return {
        active: now === value ? undefined : now,
        isConflicting: [conflict, ofMargin].some(
          (each) => each?.lower.field === field || each?.upper.field === field,
        ),
        isDraft: now !== value,
        level,
        recovery: Math.max(0, value - margin),
        value,
      };
    }),
    system,
  };
};

// The scale: percent runs from 0 to 100, and seconds to the first round tick past
// every value drawn.
export const ladderScale = (
  kind: LimitKind,
  values: readonly number[],
): { ticks: Tick[]; to: number } => {
  const isDisk = kind === 'disk';
  const top = Math.max(0, ...values.filter((value) => Number.isFinite(value))) || 1;
  const magnitude = 10 ** Math.floor(Math.log10(top));
  const step = isDisk
    ? 20
    : ([0.2, 0.5, 1, 2, 5, 10].map((n) => n * magnitude).find((n) => top / n <= 4) ?? top);
  const count = isDisk ? 5 : Math.ceil((top * 1.05) / step);
  const to = count * step;
  return {
    ticks: Array.from({ length: count + 1 }, (_, i) => {
      const at = Number((i * step).toFixed(6));
      const isEnd = i === 0 || i === count;
      let edge: Tick['edge'] = 'middle';
      if (isEnd) {
        edge = i === 0 ? 'start' : 'end';
      }
      return {
        at,
        edge,
        label: isEnd ? limitText(`${kind}.alert`, at) : String(at),
        minor: false,
      };
    }),
    to: Number(to.toFixed(6)),
  };
};

// The room a label over the ladder takes, in pixels: its mark and its figures.
const labelWidth = (text: string) => 27 + text.length * 7.5;

// Where the label of each mark sits, in percent of a track `width` pixels wide, so
// that none covers the next. A label stays over its mark while there is room.
export const labelPlaces = (
  marks: readonly { at: number; text: string }[],
  width: number,
): number[] => {
  const half = marks.map(({ text }) => (labelWidth(text) / 2 / width) * 100);
  const order = marks.map((_, i) => i).toSorted((a, b) => marks[a]!.at - marks[b]!.at || a - b);
  const places = marks.map(({ at }) => at);
  const spread = () => {
    let end = Number.NEGATIVE_INFINITY;
    for (const i of order) {
      places[i] = Math.max(places[i]!, end + half[i]!);
      end = places[i] + half[i]!;
    }
  };
  // Half of what the labels need lies left of where they would start.
  spread();
  const shift = Math.max(0, ...order.map((i) => (places[i]! - marks[i]!.at) / 2));
  for (const i of order) {
    places[i] = Math.max(half[i]! - 2, marks[i]!.at - shift);
  }
  spread();
  // The track's end holds the last one.
  let limit = 102;
  for (const i of order.toReversed()) {
    places[i] = Math.min(places[i]!, limit - half[i]!);
    limit = places[i] - half[i]!;
  }
  return places;
};
