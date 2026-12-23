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

// "3 Systems inherit every limit, 1 more would inherit alert 88%": how far a
// draft of the fleet default reaches.
export const reachText = (
  kind: LimitKind,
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
  const fleet = edits.filter(({ system }) => system === null);
  const { all } = limitReach(kind, config, { fields: [], paired });
  const every = `${systems(all)} ${all === 1 ? 'inherits' : 'inherit'} every limit`;
  const byCount = new Map<number, string[]>();
  for (const { field } of fleet) {
    const { more } = limitReach(kind, config, { fields: [field], paired });
    if (more > 0) {
      const value = `${fieldSpec(field).spec.name} ${limitText(field, valueIn(config, null, field))}`;
      byCount.set(more, [...(byCount.get(more) ?? []), value]);
    }
  }
  const more = [...byCount].map(
    ([count, values]) => `${String(count)} more would inherit ${listNames(values)}`,
  );
  return [every, ...more].join(', ');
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
  const timed = isTiming(field);
  const [above, below] = timed ? ['longer than', 'shorter than'] : ['above', 'below'];
  return `${distanceText(field, Math.abs(gap))} ${gap > 0 ? above : below} ${other}`;
};

// The conflict drawn on the ladder or under the sentences, before it is sent.
export const conflictText = ({ gap, inclusive, lower, margin, upper }: GapProblem): string => {
  const [low, high] = [fieldSpec(lower.field).spec, fieldSpec(upper.field).spec];
  if (isTiming(lower.field)) {
    const [one, two] = [limitText(lower.field, lower.value), limitText(upper.field, upper.value)];
    return inclusive
      ? `The ${low.name}, ${one}, is longer than the ${high.name}, ${two}.`
      : `The ${low.name}, ${one}, must be shorter than the ${high.name}, ${two}.`;
  }
  if (low.level === undefined) {
    return `The ${low.name} must be less than the ${high.name} level`;
  }
  return gap <= 0
    ? `${capitalized(high.name)} must be above ${low.name}`
    : `${distanceText(upper.field, gap)} apart, needs more than ${String(margin)}`;
};

const conflictHeadline = (problem: GapProblem, config: LimitConfig): string => {
  const { gap, inclusive, lower, system, upper } = problem;
  const [low, high] = [fieldSpec(lower.field).spec, fieldSpec(upper.field).spec];
  const [one, two] = [limitText(lower.field, lower.value), limitText(upper.field, upper.value)];
  // "its own" stands before the limit named last: the window of a time, or the lower
  // of two levels.
  const last = isTiming(lower.field) ? upper : lower;
  const isOwn = system !== null && holderOf(config, system, last.field) === system;
  const own = isOwn ? 'own ' : '';
  // A System's own limit is its own, and the fleet default has only its own.
  const its = isOwn || system === null ? 'its' : 'the';
  const on = system === null ? 'The fleet' : `On ${system},`;
  if (isTiming(lower.field)) {
    return `${on} ${low.name} ${one} is ${inclusive || gap < 0 ? 'longer than' : 'as long as'} ${its} ${own}${high.name} of ${two}.`;
  }
  if (gap === 0) {
    return `${on} ${high.name} ${two} is the same as ${its} ${own}${low.name}.`;
  }
  return `${on} ${high.name} ${two} is ${gap < 0 ? '' : 'only '}${distanceText(upper.field, Math.abs(gap))} ${gap < 0 ? 'below' : 'above'} ${its} ${own}${low.name} of ${one}.`;
};

const isGap = (problem: LimitProblem): problem is GapProblem =>
  problem.kind === 'gap' && isKnownField(problem.lower.field) && isKnownField(problem.upper.field);

// What was refused, in one sentence that names the System and both limits.
export const refusalHeadline = (problems: readonly LimitProblem[], config: LimitConfig): string => {
  const [first, ...rest] = problems;
  if (first === undefined) {
    return 'The limits would not hold together.';
  }
  if (first.kind === 'window' && isKnownField(first.limit)) {
    const { leastDays, limit, minutes, system } = first;
    return `${capitalized(limitName(system, limit))} of ${limitText(limit, minutes)} needs raw Vitals kept for ${String(leastDays)} days or more.`;
  }
  if (!isGap(first)) {
    return first.kind === 'value' && isKnownField(first.field)
      ? `${capitalized(limitName(first.system, first.field))} is not a value the Hub takes.`
      : 'The limits would not hold together.';
  }
  const alike = problems.filter(
    (each): each is GapProblem =>
      isGap(each) &&
      each.upper.field === first.upper.field &&
      each.lower.field === first.lower.field,
  );
  if (alike.length > 1) {
    const [low, high] = [fieldSpec(first.lower.field).spec, fieldSpec(first.upper.field).spec];
    const names = levelNames(alike.map(({ system }) => system ?? 'the fleet default'));
    return `On ${names}, ${high.name} is too close to ${low.name}.`;
  }
  const more = rest.length === 0 ? '' : ` ${String(rest.length)} more below.`;
  return `${conflictHeadline(first, config)}${more}`;
};

const ruleText = ({ lower, margin }: GapProblem): string => {
  if (isTiming(lower.field)) {
    return 'A time must fit its window, and a note must come before a warning.';
  }
  return fieldSpec(lower.field).spec.level === undefined
    ? 'The recovery margin must be less than the note level.'
    : `Levels must be more than the ${distanceText(lower.field, margin)
        .replace(/ s$/u, '-second')
        .replace(/ points?$/u, '-point')} recovery margin apart.`;
};

// Why it was refused, what became of the draft, and one value for each side of
// the first conflict that would work by itself.
export const refusalExplanation = (
  kind: LimitKind,
  problems: readonly LimitProblem[],
  { config, view }: { config: LimitConfig; view: LimitsView },
): string => {
  const kept = 'Nothing in this change took effect, and your draft is kept.';
  const first = problems.find((each) => isGap(each));
  if (first === undefined) {
    return problems.some((each) => each.kind === 'window')
      ? `The Hub judges a window from raw Vitals, which must stay a day longer. ${kept} Shorten the window, or first keep raw Vitals for longer under Retention and storage.`
      : kept;
  }
  const fixes = [first.lower, first.upper].flatMap(({ field }) => {
    const system = holderOf(config, first.system, field);
    if (managerOf(view, system, field) !== null) {
      return [];
    }
    const value = workingValue(kind, config, { field, system });
    if (value === undefined) {
      return [];
    }
    const name =
      system === null
        ? `the fleet ${fieldSpec(field).spec.name}`
        : `${system}’s ${fieldSpec(field).spec.name}`;
    return [`set ${name} to ${limitText(field, value)}`];
  });
  const fix = fixes.length === 0 ? '' : ` ${capitalized(fixes.join(', or '))}.`;
  return `${ruleText(first)} ${kept}${fix}`;
};

// "the alert", or whose it is where another level holds it.
const otherLimit = (from: Scope, to: Scope, field: string): string => {
  const { name } = fieldSpec(field).spec;
  return to !== from && to !== null ? `${to}’s ${name}` : `the ${name}`;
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
      mark(high, upper.field, besideText(upper.field, gap, otherLimit(high, low, lower.field)));
      mark(low, lower.field, besideText(lower.field, -gap, otherLimit(low, high, upper.field)));
    }
  }
  return new Map(
    [...marks].map(([key, words]) => {
      const [first = ''] = words;
      return [key, words.size === 1 ? first : `${first}, and ${String(words.size - 1)} more`];
    }),
  );
};

export const lockedHeadline = (locked: readonly LockedSetting[]): string => {
  const [first] = locked;
  if (first === undefined || !isKnownField(first.field)) {
    return 'A manager holds one of these limits.';
  }
  const more = locked.length === 1 ? '' : ` It names ${String(locked.length)} locked limits.`;
  return `${first.manager} manages ${limitName(first.system, first.field)}.${more}`;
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

// What an applied change made: "Fleet disk alert is 88% and server-2’s disk
// warning is 82%."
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
  const said = edits.map(({ field, system, value }) => {
    const now = limitText(field, valueIn(config, system, field));
    const name = limitName(system, field).replace(/^the fleet/u, 'fleet');
    if (value !== null) {
      return `${name} is ${now}`;
    }
    return system === null ? `${name} is the built-in ${now}` : `${name} inherits ${now}`;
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
