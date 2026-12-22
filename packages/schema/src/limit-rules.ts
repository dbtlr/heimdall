import type { ConditionLimitSet } from './conditions.ts';
import type { LimitProblem } from './operator.ts';

// How the limits of one kind must stand to each other. The Hub refuses a change
// by these, and the dashboard shows a draft's conflict by the same ones before
// it is sent.

// Two limits of one kind whose order matters: `upper` exceeds `lower` by more
// than the kind's recovery margin or by more than nothing, or may equal it.
type Gap = { lower: string; more: 'equal' | 'hysteresis' | 'nothing'; upper: string };

// Non-overlapping recovery bands make a lower level's meaning independent
// of which higher level preceded it. A note must always be able to clear.
const BAND_GAPS: readonly Gap[] = [
  { lower: 'hysteresis', more: 'nothing', upper: 'note' },
  { lower: 'note', more: 'hysteresis', upper: 'warning' },
  { lower: 'warning', more: 'hysteresis', upper: 'alert' },
];
const WARNING_FITS: Gap = {
  lower: 'warningMinutes',
  more: 'equal',
  upper: 'warningWindowMinutes',
};
const DURATION_GAPS: readonly Gap[] = [
  { lower: 'noteMinutes', more: 'equal', upper: 'noteWindowMinutes' },
  WARNING_FITS,
  { lower: 'noteMinutes', more: 'nothing', upper: 'warningMinutes' },
  { lower: 'noteWindowMinutes', more: 'equal', upper: 'warningWindowMinutes' },
];

export type LimitKind = keyof ConditionLimitSet;

const KIND_GAPS: Record<LimitKind, readonly Gap[]> = {
  clock: BAND_GAPS,
  cpu: DURATION_GAPS,
  disk: BAND_GAPS,
  memory: [WARNING_FITS],
  process: DURATION_GAPS,
  updates: [],
};

// Every pair of one kind's limits that stands too close or in the wrong order,
// for the fleet default (a null `system`) or one System. `valueOf` reads a limit
// by its whole name, such as `disk.alert`.
export const limitGapProblems = (
  kind: LimitKind,
  valueOf: (field: string) => number,
  system: string | null,
): Extract<LimitProblem, { kind: 'gap' }>[] =>
  KIND_GAPS[kind].flatMap(({ lower, more, upper }) => {
    const [low, high] = [`${kind}.${lower}`, `${kind}.${upper}`];
    const gap = valueOf(high) - valueOf(low);
    const margin = more === 'hysteresis' ? valueOf(`${kind}.hysteresis`) : 0;
    const inclusive = more === 'equal';
    return gap > margin || (inclusive && gap === margin)
      ? []
      : [
          {
            gap,
            inclusive,
            kind: 'gap' as const,
            lower: { field: low, value: valueOf(low) },
            margin,
            system,
            upper: { field: high, value: valueOf(high) },
          },
        ];
  });
