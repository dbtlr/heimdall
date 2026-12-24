import type { LimitKind, LimitProblem, LockedSetting, StoredLimit } from '@heimdall/schema';

import {
  holderOf,
  inheritedValue,
  limitKey,
  limitReach,
  managerOf,
  ownValue,
  systemsSetting,
  valueIn,
  withEdits,
  workingValue,
} from './limit-config.ts';
import type {
  GapProblem,
  LimitChange,
  LimitConfig,
  LimitEdit,
  LimitsView,
  Scope,
} from './limit-config.ts';
import { distanceText, fieldSpec, isKnownField, limitName, limitText } from './limit-kinds.ts';
import type { LimitKindSpec } from './limit-kinds.ts';
import { listNames } from './phrase.ts';

// The sentences Hub settings says about a change to Condition limits.

export const capitalized = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

const systems = (n: number) => `${String(n)} ${n === 1 ? 'System' : 'Systems'}`;

// Who set a value: a device, a client or a manager by name, or the local CLI.
export const setterName = (by: StoredLimit['setBy']): string | undefined =>
  by === null ? undefined : (by.name ?? 'the local CLI');

const levelNames = (names: readonly string[], limit = 3): string =>
  names.length <= limit
    ? listNames(names)
    : `${names.slice(0, limit - 1).join(', ')} and ${String(names.length - limit + 1)} more Systems`;

const FEW = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];

// "Reaches five Systems. server-2 keeps its own warning.": how far a change to the fleet
// default goes, for the limits in `edits`, or for any limit while nothing is drafted.
export const reachText = (
  { fields }: LimitKindSpec,
  {
    config,
    edits,
    paired,
  }: {
    config: LimitConfig;
    edits: readonly LimitEdit[];
    paired: readonly string[];
  },
): string => {
  const changed = fields.filter(({ field }) =>
    edits.some((edit) => edit.system === null && edit.field === field),
  );
  const at = changed.length === 0 ? fields : changed;
  const kept = paired
    .map((system) => ({
      names: at
        .filter(({ field }) => ownValue(config, system, field) !== undefined)
        .map(({ name }) => name),
      system,
    }))
    .filter(({ names }) => names.length > 0);
  const reached = paired.length - kept.filter(({ names }) => names.length === at.length).length;
  const some = `${FEW[reached] ?? String(reached)} ${reached === 1 ? 'System' : 'Systems'}`;
  const [first] = kept;
  let keeps = '';
  if (first !== undefined) {
    keeps =
      kept.length === 1
        ? ` ${first.system} keeps its own ${listNames(first.names)}.`
        : ` ${levelNames(kept.map(({ system }) => system))} keep limits of their own.`;
  }
  return `Reaches ${reached > 0 && reached === paired.length ? 'every System' : some}.${keeps}`;
};

// "own warning", "own note and alert", or nothing for a System that sets none.
export const ownNames = (
  kind: LimitKindSpec,
  config: LimitConfig,
  system: string,
): string | undefined => {
  const names = kind.fields
    .filter(({ field }) => ownValue(config, system, field) !== undefined)
    .map(({ name }) => name);
  return names.length === 0 ? undefined : `own ${listNames(names)}`;
};

const isTiming = (field: string) => fieldSpec(field).spec.unit === 'minutes';

// A distance from `other` to the limit it is written beside.
const besideText = (field: string, gap: number, other: string): string => {
  if (gap === 0) {
    return `The same as ${other}`;
  }
  const [above, below] = isTiming(field) ? ['longer than', 'shorter than'] : ['above', 'below'];
  return `${distanceText(field, Math.abs(gap))} ${gap > 0 ? above : below} ${other}`;
};

// The conflict drawn on the ladder or under the sentences, before it is sent.
export const conflictText = ({ gap, inclusive, lower, upper }: GapProblem): string => {
  const [low, high] = [fieldSpec(lower.field).spec, fieldSpec(upper.field).spec];
  if (isTiming(lower.field)) {
    const [one, two] = [limitText(lower.field, lower.value), limitText(upper.field, upper.value)];
    return inclusive
      ? `The ${low.name}, ${one}, is longer than the ${high.name}, ${two}.`
      : `The ${low.name}, ${one}, must be shorter than the ${high.name}, ${two}.`;
  }
  if (low.level === undefined) {
    return `the ${low.name} must be less than the ${high.name} level`;
  }
  return gap <= 0
    ? `${high.name} must be above ${low.name}`
    : `only ${distanceText(upper.field, gap)} apart`;
};

type Side = GapProblem['lower'];

const levelKey = ({ field }: Side, { config, system }: { config: LimitConfig; system: Scope }) =>
  limitKey(holderOf(config, system, field), field);

const named = ({ field, value }: Side) =>
  `${fieldSpec(field).spec.name} of ${limitText(field, value)}`;

const conflictSentence = (
  { gap, lower, system, upper }: GapProblem,
  { config, drafted }: { config: LimitConfig; drafted: ReadonlySet<string> },
): string => {
  const isDrafted = (side: Side) => drafted.has(levelKey(side, { config, system }));
  // The one that was drafted first. A time stands before its window.
  const isLowerFirst = isTiming(lower.field) || (isDrafted(lower) && !isDrafted(upper));
  const [first, last] = isLowerFirst ? [lower, upper] : [upper, lower];
  const subject =
    system === null ? `The fleet default ${named(first)}` : `On ${system}, the ${named(first)}`;
  // A System's own limit is its own, and the fleet default has only its own.
  let whose = 'its';
  if (system !== null) {
    whose = holderOf(config, system, last.field) === system ? 'its own' : 'the';
  }
  let is: string;
  if (isTiming(lower.field)) {
    is = gap === 0 ? 'as long as' : 'longer than';
  } else if (gap === 0) {
    is = 'the same as';
  } else {
    const isAbove = gap > 0 !== isLowerFirst;
    is = `${distanceText(upper.field, Math.abs(gap))} ${isAbove ? 'above' : 'below'}`;
  }
  return `${subject} is ${is} ${whose} ${named(last)}.`;
};

const isGap = (problem: LimitProblem): problem is GapProblem =>
  problem.kind === 'gap' && isKnownField(problem.lower.field) && isKnownField(problem.upper.field);

const ruleText = ({ gap, lower, margin, upper }: GapProblem): string => {
  const [low, high] = [fieldSpec(lower.field).spec, fieldSpec(upper.field).spec];
  if (isTiming(lower.field)) {
    return 'A time must fit its window, and a note must come before a warning.';
  }
  if (low.level === undefined) {
    return 'The recovery margin must be less than the note level.';
  }
  const distance = distanceText(lower.field, margin)
    .replace(/ s$/u, '-second')
    .replace(/ points?$/u, '-point');
  return gap > 0
    ? `The gap must be more than the ${distance} recovery margin.`
    : `A ${low.name} must be more than the ${distance} recovery margin below ${high.name === 'alert' ? 'an' : 'a'} ${high.name}.`;
};

type Refused = { config: LimitConfig; drafted: ReadonlySet<string>; view: LimitsView };

// A value for each side of a conflict that would work by itself: what was drafted, or
// both sides where two levels hold them, so the way out can be either one.
const fixText = (
  kind: LimitKind,
  { lower, system, upper }: GapProblem,
  { config, drafted, view }: Refused,
): string => {
  const sides = [
    { bound: 'or less', holder: holderOf(config, system, lower.field), side: lower },
    { bound: 'or more', holder: holderOf(config, system, upper.field), side: upper },
  ];
  const isSplit = sides[0]?.holder !== sides[1]?.holder;
  const fixes = sides.flatMap(({ bound, holder, side: { field } }) => {
    const isOffered = isSplit || drafted.has(limitKey(holder, field));
    const value =
      isOffered && managerOf(view, holder, field) === null
        ? workingValue(kind, config, { field, system: holder })
        : undefined;
    if (value === undefined) {
      return [];
    }
    const { name } = fieldSpec(field).spec;
    const to = `${limitText(field, value)} ${bound}`;
    if (holder !== null) {
      return [`${/^[aeiou]/u.test(name) ? 'an' : 'a'} ${name} of ${to} on ${holder}`];
    }
    return [
      isSplit ? `a fleet ${name} of ${to}` : `a${name === 'alert' ? 'n' : ''} ${name} of ${to}`,
    ];
  });
  return fixes.length === 0 ? '' : ` Try ${fixes.join(', or ')}.`;
};

// What was refused, in words that follow "Not applied.": the fleet default or the
// System, both values, the rule they break, and values that would work.
export const refusalText = (
  kind: LimitKind,
  problems: readonly LimitProblem[],
  refused: Refused,
): string => {
  const [first] = problems;
  if (first?.kind === 'window' && isKnownField(first.limit)) {
    const { leastDays, limit, minutes, system } = first;
    return `${capitalized(limitName(system, limit))} of ${limitText(limit, minutes)} needs raw Vitals kept for ${String(leastDays)} days or more. The Hub judges a window from raw Vitals, which must stay a day longer. Shorten the window, or first keep raw Vitals for longer under Retention and storage.`;
  }
  if (first?.kind === 'value' && isKnownField(first.field)) {
    return `${capitalized(limitName(first.system, first.field))} is not a value the Hub takes.`;
  }
  if (first === undefined || !isGap(first)) {
    return 'The limits would not hold together.';
  }
  const alike = problems.filter(
    (each): each is GapProblem =>
      isGap(each) &&
      each.upper.field === first.upper.field &&
      each.lower.field === first.lower.field,
  );
  let said = conflictSentence(first, refused);
  if (alike.length > 1) {
    const [low, high] = [fieldSpec(first.lower.field).spec, fieldSpec(first.upper.field).spec];
    const names = levelNames(alike.map(({ system }) => system ?? 'the fleet default'));
    said = `On ${names}, ${high.name} is too close to ${low.name}.`;
  }
  const more = problems.length - alike.length;
  const others = more === 0 ? '' : ` ${String(more)} more ${more === 1 ? 'is' : 'are'} marked.`;
  return `${said} ${ruleText(first)}${fixText(kind, first, refused)}${others}`;
};

// "the alert", or whose it is where another level holds it.
const otherLimit = (from: Scope, to: Scope, field: string): string => {
  const { name } = fieldSpec(field).spec;
  if (to === from) {
    return `the ${name}`;
  }
  return to === null ? `the fleet ${name}` : `${to}’s ${name}`;
};

// The words under each text field a refusal concerns, by limit. Both sides of a
// conflict have some. `isShown` is whether a level has fields on the page: a
// limit held by one that has none is marked where the System inherits it.
export const refusalMarks = (
  problems: readonly LimitProblem[],
  config: LimitConfig,
  isShown: (system: Scope) => boolean,
): ReadonlyMap<string, string> => {
  const marks = new Map<string, Set<string>>();
  const mark = (system: Scope, field: string, words: string) => {
    const key = limitKey(system, field);
    marks.set(key, (marks.get(key) ?? new Set()).add(words));
  };
  for (const problem of problems) {
    if (problem.kind === 'value') {
      if (isKnownField(problem.field)) {
        mark(problem.system, problem.field, fieldSpec(problem.field).spec.range);
      }
    } else if (problem.kind === 'window') {
      if (isKnownField(problem.limit)) {
        const holder = holderOf(config, problem.system, problem.limit);
        mark(
          isShown(holder) ? holder : problem.system,
          problem.limit,
          `Needs raw Vitals kept for ${String(problem.leastDays)} days`,
        );
      }
    } else if (isGap(problem)) {
      const { gap, lower, system, upper } = problem;
      const holds = ({ field }: { field: string }) => {
        const holder = holderOf(config, system, field);
        return isShown(holder) ? holder : system;
      };
      const [low, high] = [holds(lower), holds(upper)];
      // Two levels in order stand too close. Anything else is the wrong way round.
      const isClose = gap > 0 && !isTiming(lower.field);
      const words = (side: Side, by: number, other: string) =>
        isClose
          ? `Too close to ${other.replace(/^the (?!fleet)/u, '')}`
          : besideText(side.field, by, other);
      mark(high, upper.field, words(upper, gap, otherLimit(high, low, lower.field)));
      mark(low, lower.field, words(lower, -gap, otherLimit(low, high, upper.field)));
    }
  }
  return new Map(
    [...marks].map(([key, words]) => {
      const [first = ''] = words;
      return [key, words.size === 1 ? first : `${first}, and ${String(words.size - 1)} more`];
    }),
  );
};

const WAY_OUT =
  'Take the managed limit out of your draft, or close this and release it under Managed settings.';
export const lockedText = (locked: readonly LockedSetting[]): string => {
  const [first] = locked;
  if (first === undefined || !isKnownField(first.field)) {
    return `A manager holds one of these limits. ${WAY_OUT}`;
  }
  const more = locked.length === 1 ? '' : ` It names ${String(locked.length)} locked limits.`;
  return `${first.manager} manages ${limitName(first.system, first.field)}.${more} ${WAY_OUT}`;
};

// "The fleet disk warning is now 82%, shown here."
export const movedText = (
  { noun }: LimitKindSpec,
  changes: readonly LimitChange[],
  stored: LimitConfig,
): string => {
  const [first] = changes;
  if (first === undefined) {
    return '';
  }
  if (changes.length > 1) {
    return `${String(changes.length)} of the ${noun} are different now. Each says what it was.`;
  }
  const now = ownValue(stored, first.system, first.field);
  const value = limitText(first.field, valueIn(stored, first.system, first.field));
  const inherits = first.system === null ? `the built-in ${value}` : `inherited, ${value}`;
  return `${capitalized(limitName(first.system, first.field))} is now ${now === undefined ? inherits : value}, shown here.`;
};

const resetOf = (kind: LimitKind, view: LimitsView, edits: readonly LimitEdit[]) => {
  const [first] = edits;
  const system = first?.system ?? null;
  return system !== null &&
    edits.every((edit) => edit.system === system && edit.value === null) &&
    !systemsSetting(kind, withEdits(view.stored, edits)).includes(system)
    ? system
    : undefined;
};

// What the button that sends a draft says it does.
export const applyLabel = (
  kind: LimitKindSpec,
  {
    edits,
    noun,
    shown,
    view,
  }: {
    edits: readonly LimitEdit[];
    noun: string;
    shown: Scope;
    view: LimitsView;
  },
): string => {
  const reset = resetOf(kind.key, view, edits);
  if (reset !== undefined) {
    return `Reset ${reset} to inherit`;
  }
  return shown !== null && edits.every(({ system }) => system === shown)
    ? `Apply ${shown}’s ${noun}`
    : `Apply ${noun}`;
};

// "server-2’s warning goes from 82% to the inherited 80%."
export const resetText = (
  kind: LimitKindSpec,
  system: string,
  { config, stored }: { config: LimitConfig; stored: LimitConfig },
): string | undefined => {
  const cleared = kind.fields.filter(
    ({ field }) =>
      ownValue(stored, system, field) !== undefined &&
      ownValue(config, system, field) === undefined,
  );
  if (cleared.length === 0) {
    return undefined;
  }
  const goes = cleared.map(
    ({ field, name }) =>
      `${name} goes from ${limitText(field, valueIn(stored, system, field))} to the inherited ${limitText(field, inheritedValue(config, system, field))}`,
  );
  const rest = systemsSetting(kind.key, config).includes(system)
    ? ''
    : ` It then has no ${kind.noun} of its own.`;
  return `${system}’s ${listNames(goes)}.${rest}`;
};

// What an applied change made: "Disk alert is now 88%.", or beside a System's own
// "Fleet disk alert is now 88% and server-2’s disk warning is now 82%."
export const appliedText = (
  kind: LimitKindSpec,
  view: LimitsView,
  edits: readonly LimitEdit[],
): string => {
  const reset = resetOf(kind.key, view, edits);
  if (reset !== undefined) {
    return `${reset} inherits every ${kind.noun.replace(/s$/u, '')}.`;
  }
  if (edits.length > 3) {
    return `${String(edits.length)} ${kind.noun} changed.`;
  }
  const config = withEdits(view.stored, edits);
  const isFleetOnly = edits.every(({ system }) => system === null);
  const said = edits.map(({ field, system, value }) => {
    const now = limitText(field, valueIn(config, system, field));
    const name = limitName(system, field).replace(/^the fleet /u, isFleetOnly ? '' : 'fleet ');
    if (value !== null) {
      return `${name} is now ${now}`;
    }
    return system === null ? `${name} is now the built-in ${now}` : `${name} now inherits ${now}`;
  });
  return `${capitalized(listNames(said))}.`;
};

// Beside the fleet default: how many Systems take every limit of a kind from it.
export const inheritorsText = (
  kind: LimitKind,
  config: LimitConfig,
  paired: readonly string[],
): string =>
  systemsSetting(kind, config).length === 0
    ? 'every System'
    : systems(limitReach(kind, config, { fields: [], paired }).all);
