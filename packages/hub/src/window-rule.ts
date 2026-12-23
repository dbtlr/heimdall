import { leastRawDays } from '@heimdall/schema';
import type { ConditionLimitSet, LimitProblem } from '@heimdall/schema';

import type { ConditionLimits } from './condition-limits.ts';

// The rule that ties Condition limits to retention: the Hub judges a window from raw
// Vitals, so they stay a day longer than the longest one (docs/architecture.md, "What
// makes a change valid").

export type WindowProblem = Extract<LimitProblem, { kind: 'window' }>;

// The limits that are judged over a window, by their whole names.
const windowsOf = ({ cpu, memory, process }: ConditionLimitSet) =>
  ({
    'cpu.noteWindowMinutes': cpu.noteWindowMinutes,
    'cpu.warningWindowMinutes': cpu.warningWindowMinutes,
    'memory.warningWindowMinutes': memory.warningWindowMinutes,
    'process.noteWindowMinutes': process.noteWindowMinutes,
    'process.warningWindowMinutes': process.warningWindowMinutes,
  }) as const;

// Every window that raw Vitals kept for `rawVitalsDays` are too short for. A System
// that inherits one is not named beside the fleet default.
export const windowProblems = (
  { systems, ...fleet }: ConditionLimits,
  rawVitalsDays: number,
): WindowProblem[] => {
  const inherited = new Map<string, number>(Object.entries(windowsOf(fleet)));
  const tooLong = (limits: ConditionLimitSet, system: string | null) =>
    Object.entries(windowsOf(limits)).flatMap(([limit, minutes]): WindowProblem[] => {
      const leastDays = leastRawDays(minutes);
      return leastDays <= rawVitalsDays || (system !== null && inherited.get(limit) === minutes)
        ? []
        : [{ kind: 'window', leastDays, limit, minutes, system }];
    });
  return [
    ...tooLong(fleet, null),
    ...[...systems].flatMap(([system, limits]) => tooLong(limits, system)),
  ];
};

// The one that needs raw Vitals for longest, as a sentence that reads for a change to
// either side.
export const explainWindows = (problems: readonly LimitProblem[]): string | undefined => {
  const [longest] = problems
    .flatMap((problem) => (problem.kind === 'window' ? [problem] : []))
    .toSorted((a, b) => b.leastDays - a.leastDays);
  if (longest === undefined) {
    return undefined;
  }
  const { leastDays, limit, system } = longest;
  return `${limit} for ${system ?? 'the fleet default'} needs raw Vitals kept for ${String(leastDays)} days or more.`;
};
