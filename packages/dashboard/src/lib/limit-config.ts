import { limitGapProblems } from '@heimdall/schema';
import type {
  ConditionLimitSet,
  HubSettingsRead,
  LimitKind,
  LimitProblem,
  StoredLimit,
} from '@heimdall/schema';

import type { ClearedLimit, HubSettingsPage } from '../server/hub-settings-page.ts';
import { fieldSpec, isKnownField } from './limit-kinds.ts';
import type { LimitFieldSpec } from './limit-kinds.ts';

// The Condition limits as the page works with them: what the Hub uses, what it
// stores, and what a draft would make of that.

// A System by name, or null for the fleet default.
export type Scope = string | null;
export type LimitEdit = { field: string; system: Scope; value: number | null };
export type GapProblem = Extract<LimitProblem, { kind: 'gap' }>;

export const limitKey = (system: Scope, field: string) => `${system ?? ''} ${field}`;

export const scopeOfKey = (key: string): { field: string; system: Scope } => {
  const at = key.indexOf(' ');
  return { field: key.slice(at + 1), system: at === 0 ? null : key.slice(0, at) };
};

const placeOf = (field: string) => {
  const { kind, spec } = fieldSpec(field);
  return kind.fields.indexOf(spec);
};

// The fleet default first, then each System, and within one the kind's own order:
// note, warning, alert.
export const inFieldOrder = <T extends { field: string; system: Scope }>(limits: readonly T[]) =>
  limits.toSorted((a, b) => {
    if (a.system === b.system) {
      return placeOf(a.field) - placeOf(b.field);
    }
    return (a.system ?? '') < (b.system ?? '') ? -1 : 1;
  });

// What each level sets itself, over the built-in limits.
export type LimitConfig = {
  builtin: ReadonlyMap<string, number>;
  own: ReadonlyMap<string, number>;
};

export const ownValue = (config: LimitConfig, system: Scope, field: string) =>
  config.own.get(limitKey(system, field));

// The value a level would have if it set none itself.
export const inheritedValue = (config: LimitConfig, system: Scope, field: string): number =>
  (system === null ? undefined : ownValue(config, null, field)) ??
  config.builtin.get(field) ??
  Number.NaN;

export const valueIn = (config: LimitConfig, system: Scope, field: string): number =>
  ownValue(config, system, field) ?? inheritedValue(config, system, field);

const flat = (limits: ConditionLimitSet): [string, number][] =>
  Object.entries(limits).flatMap(([kind, fields]) =>
    Object.entries(fields).map(([name, value]): [string, number] => [`${kind}.${name}`, value]),
  );

export type LimitsView = {
  active: LimitConfig;
  // Whether the Hub stores its limits, so that a change can name their version.
  canChange: boolean;
  cleared: readonly ClearedLimit[];
  // False for a Hub that did not record its built-in limits.
  hasBuiltin: boolean;
  limits: HubSettingsRead['conditionLimits'];
  paired: readonly string[];
  // The newest stored version, which the Hub may not use yet.
  stored: LimitConfig;
  storedOf: ReadonlyMap<string, StoredLimit>;
  // The version every value here was read at.
  version: number;
};

export const limitsView = ({
  cleared,
  paired,
  read: { conditionLimits: limits },
}: Pick<HubSettingsPage, 'cleared' | 'paired' | 'read'>): LimitsView => {
  const levels = [{ ...limits.fleet, system: null }, ...limits.systems];
  const known = limits.builtin ?? limits.fleet.limits;
  const builtin = new Map(known === null ? [] : flat(known));
  const active = {
    builtin,
    own: new Map(
      levels.flatMap((level) =>
        level.limits === null
          ? []
          : flat(level.limits)
              // A Hub that did not say what a level sets leaves every value its own.
              .filter(([field]) => level.set === null || level.set.includes(field))
              .map(([field, value]) => [limitKey(level.system, field), value] as const),
      ),
    ),
  };
  const storedOf = new Map(
    levels.flatMap((level) =>
      level.stored
        .filter(({ field }) => isKnownField(field))
        .map((each) => [limitKey(level.system, each.field), each] as const),
    ),
  );
  const isStored = limits.version.storedVersion !== null;
  return {
    active,
    canChange: isStored && limits.builtin !== null,
    cleared,
    hasBuiltin: limits.builtin !== null,
    limits,
    paired,
    stored: isStored
      ? { builtin, own: new Map([...storedOf].map(([key, { value }]) => [key, value])) }
      : active,
    storedOf,
    version: limits.version.storedVersion ?? 0,
  };
};

export const managerOf = (view: LimitsView, system: Scope, field: string): string | null =>
  view.storedOf.get(limitKey(system, field))?.manager ?? null;

// The Systems that set any limit of `kind` in any of `configs`, by name.
export const systemsSetting = (kind: LimitKind, ...configs: readonly LimitConfig[]): string[] => {
  const found = new Set<string>();
  for (const { own } of configs) {
    for (const key of own.keys()) {
      const { field, system } = scopeOfKey(key);
      if (system !== null && field.startsWith(`${kind}.`)) {
        found.add(system);
      }
    }
  }
  return [...found].toSorted();
};

export type LimitDraft = {
  // The value each stored limit had when the draft began or was last sent, which
  // tells what somebody else changed since.
  base: ReadonlyMap<string, number>;
  // What was typed, by limit. Empty text clears the limit.
  typed: Readonly<Record<string, string>>;
};

const NUMBER = /^(?:\d+\.?\d*|\.\d+)$/u;

// The number a field holds: null for an empty one, undefined for text that is
// not a number yet.
export const typedNumber = (text: string): number | null | undefined => {
  const trimmed = text.trim();
  if (trimmed === '') {
    return null;
  }
  return NUMBER.test(trimmed) ? Number(trimmed) : undefined;
};

// What a field shows before anything is typed: a System's own value or nothing,
// and for the fleet default the value in force.
export const restingText = (
  view: Pick<LimitsView, 'stored'>,
  system: Scope,
  field: string,
): string => {
  const value =
    system === null ? valueIn(view.stored, null, field) : ownValue(view.stored, system, field);
  return value === undefined ? '' : String(value);
};

// The edits a draft comes to, and the limits whose text is not a number. Text
// that says what is stored already is no edit.
export const draftEdits = (
  view: Pick<LimitsView, 'stored'>,
  typed: LimitDraft['typed'],
): { edits: LimitEdit[]; unreadable: string[] } => {
  const edits: LimitEdit[] = [];
  const unreadable: string[] = [];
  for (const [key, text] of Object.entries(typed)) {
    const { field, system } = scopeOfKey(key);
    const value = typedNumber(text);
    const held = ownValue(view.stored, system, field) ?? null;
    if (value === undefined) {
      unreadable.push(key);
    } else if (
      value !== held &&
      !(system === null && held === null && value === view.stored.builtin.get(field))
    ) {
      edits.push({ field, system, value });
    }
  }
  return { edits: inFieldOrder(edits), unreadable };
};

export const withEdits = (config: LimitConfig, edits: readonly LimitEdit[]): LimitConfig => {
  const own = new Map(config.own);
  for (const { field, system, value } of edits) {
    if (value === null) {
      own.delete(limitKey(system, field));
    } else {
      own.set(limitKey(system, field), value);
    }
  }
  return { builtin: config.builtin, own };
};

// The limits of `kind` that would not hold together, judged as the Hub judges
// them: a fleet default that conflicts with itself stands alone, since every
// System inherits it.
export const limitConflicts = (kind: LimitKind, config: LimitConfig): GapProblem[] => {
  const of = (system: Scope) =>
    limitGapProblems(kind, (field) => valueIn(config, system, field), system);
  const fleet = of(null);
  return fleet.length > 0 ? fleet : systemsSetting(kind, config).flatMap((system) => of(system));
};

// Which level sets the value of `field` that `system` is judged by.
export const holderOf = (config: LimitConfig, system: Scope, field: string): Scope =>
  ownValue(config, system, field) === undefined ? null : system;

// How many paired Systems take every limit of `kind` from the fleet default, and
// how many more take at least one of `fields`.
export const limitReach = (
  kind: LimitKind,
  config: LimitConfig,
  { fields, paired }: { fields: readonly string[]; paired: readonly string[] },
): { all: number; more: number } => {
  const setting = new Set(systemsSetting(kind, config));
  const some = paired.filter(
    (system) =>
      setting.has(system) && fields.some((field) => ownValue(config, system, field) === undefined),
  );
  return { all: paired.filter((system) => !setting.has(system)).length, more: some.length };
};

// The most each unit takes, where a gap could suggest more.
const MOST: Partial<Record<LimitFieldSpec['unit'], number>> = { minutes: 18_720, percent: 100 };

// The nearest whole value that ends `problem` if `field` took it, or undefined
// where another limit has to move.
const pastGap = (
  { gap, inclusive, lower, margin, upper }: GapProblem,
  field: string,
): number | undefined => {
  if (field === upper.field) {
    const least = lower.value + margin;
    return inclusive ? Math.ceil(least) : Math.floor(least) + 1;
  }
  if (field === lower.field) {
    const most = upper.value - margin;
    return inclusive ? Math.floor(most) : Math.ceil(most) - 1;
  }
  // The recovery margin itself, which two levels stand too close for.
  return field.endsWith('.hysteresis') ? Math.ceil(gap) - 1 : undefined;
};

// The nearest whole value that would leave every limit of `kind` in order if one
// limit took it, or undefined when none would. It goes from one gap's boundary to
// the next, always the same way: a value that has to go both ways does not exist.
export const workingValue = (
  kind: LimitKind,
  config: LimitConfig,
  { field, system }: { field: string; system: Scope },
): number | undefined => {
  const from = valueIn(config, system, field);
  const most = MOST[fieldSpec(field).spec.unit] ?? Number.POSITIVE_INFINITY;
  let value = from;
  let way = 0;
  for (;;) {
    const at = value;
    const nexts = limitConflicts(kind, withEdits(config, [{ field, system, value }])).map(
      (problem) => pastGap(problem, field) ?? at,
    );
    if (nexts.length === 0) {
      return value === from ? undefined : value;
    }
    way ||= Math.sign(nexts[0]! - from);
    const next = way > 0 ? Math.max(...nexts) : Math.min(...nexts);
    // Nowhere further to go, or out of the field's range.
    if ((next - value) * way <= 0 || next <= 0 || next > most) {
      return undefined;
    }
    value = next;
  }
};

export type LimitChange = {
  at: string | undefined;
  by: StoredLimit['setBy'];
  field: string;
  system: Scope;
  was: number | undefined;
};

// What somebody else set or cleared among the limits of `kind` since a draft
// began, newest first.
export const changesSince = (
  kind: LimitKind,
  view: LimitsView,
  base: LimitDraft['base'],
): LimitChange[] =>
  [...new Set([...base.keys(), ...view.stored.own.keys()])]
    .filter((key) => base.get(key) !== view.stored.own.get(key))
    .map((key) => {
      const { field, system } = scopeOfKey(key);
      const now =
        view.storedOf.get(key) ??
        view.cleared.find((each) => each.field === field && each.system === system);
      return { at: now?.setAt, by: now?.setBy ?? null, field, system, was: base.get(key) };
    })
    .filter(({ field }) => field.startsWith(`${kind}.`))
    .toSorted((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
