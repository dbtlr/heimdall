import { ConditionLimitSetSchema } from '@heimdall/schema';
import type { ConfigurationDocument, LimitProblem } from '@heimdall/schema';

import { conditionOverrides } from './applied-settings.ts';
import {
  BUILTIN_LIMITS,
  parseConditionLimits,
  parseConditionSection,
  storeConditionLimits,
} from './condition-limits.ts';
import type { ConditionLimits, LimitOverrides } from './condition-limits.ts';
import type { DocumentParts } from './document-plan.ts';
import type { SettingEdit, SettingsArea } from './stored-settings.ts';
import { explainWindows } from './window-rule.ts';

// Condition limits as Hub settings. A field is a limit such as `disk.alert`.

type Tables = Record<string, Record<string, unknown>>;

// The tables that set what `settings` do, for the fleet default and by System. A
// cleared value is left out, so its level inherits.
export const tablesOf = (settings: readonly SettingEdit[]) => {
  const fleet: Tables = {};
  // Without a prototype: a System can be named `constructor`.
  const systems: Record<string, Tables> = Object.create(null);
  for (const { field, system, value } of settings) {
    if (value !== null) {
      const level = system === null ? fleet : (systems[system] ??= {});
      const [kind = '', name = ''] = field.split('.');
      (level[kind] ??= {})[name] = value;
    }
  }
  return { fleet, systems };
};

// The same as one `[conditions]` section.
const sectionOf = (settings: readonly SettingEdit[]) => {
  const { fleet, systems } = tablesOf(settings);
  return { ...fleet, systems };
};

const settingsIn = (system: string | null, overrides: LimitOverrides): SettingEdit[] =>
  Object.entries(overrides).flatMap(([kind, fields]) =>
    Object.entries(fields ?? {}).map(([name, value]) => ({
      field: `${kind}.${name}`,
      system,
      value,
    })),
  );

// The first problem of a refused change as one sentence, without the values:
// they are in the problem itself.
const explain = (problems: readonly LimitProblem[]): string => {
  const first = problems.find((each) => each.kind !== 'window');
  if (first === undefined) {
    return explainWindows(problems) ?? 'The Condition limits would not be valid.';
  }
  const whose = first.system === null ? 'the fleet default' : first.system;
  if (first.kind === 'value') {
    return `${first.field} for ${whose} is not a value this limit takes.`;
  }
  const { inclusive, lower, margin, upper } = first;
  if (inclusive) {
    return `${upper.field} for ${whose} would be below ${lower.field}.`;
  }
  return margin === 0
    ? `${upper.field} for ${whose} must be above ${lower.field}.`
    : `${upper.field} for ${whose} must be above ${lower.field} by more than the recovery margin.`;
};

// What one `[conditions]` section sets, for the fleet default and each System.
const settingsOf = ({
  systems,
  ...fleet
}: LimitOverrides & {
  systems?: Record<string, LimitOverrides> | undefined;
}): SettingEdit[] => [
  ...settingsIn(null, fleet),
  ...Object.entries(systems ?? {}).flatMap(([system, own]) => settingsIn(system, own)),
];

// The Condition limits each part of a configuration document names.
export const documentLimits = ({ initial, managed }: ConfigurationDocument): DocumentParts => ({
  initial: settingsOf(initial?.conditions ?? {}),
  managed: settingsOf(managed?.conditions ?? {}),
});

export const LIMITS_AREA: SettingsArea<ConditionLimits> = {
  derive: (tx, limits, settings) =>
    storeConditionLimits(tx, limits, conditionOverrides(sectionOf(settings))),
  explain,
  // The copy the last Hub wrote for the dashboard, and the built-in limits
  // where it holds none this version can read.
  lastUsed: async (sql) => {
    const rows: { limits: unknown; system: string }[] =
      await sql`SELECT system, limits FROM condition_limits`;
    const kept = new Map(
      rows.flatMap(({ limits, system }) => {
        const { data } = ConditionLimitSetSchema.safeParse(limits);
        return data === undefined ? [] : [[system, data] as const];
      }),
    );
    const fleet = kept.get('') ?? BUILTIN_LIMITS;
    kept.delete('');
    return { ...fleet, systems: kept };
  },
  lockName: ({ field, system }) => `${field} for ${system ?? 'the fleet default'}`,
  name: 'conditions',
  read: (settings) => parseConditionLimits(sectionOf(settings)),
  startup: (section) => settingsOf(parseConditionSection(section)),
  title: 'Condition limits',
};
