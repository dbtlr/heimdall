import type {
  ConditionLimitSet,
  HubSettingsPass,
  HubSettingsRead,
  SettingOrigin,
  SettingSourceRead,
  StoredLimit,
} from '@heimdall/schema';

import type { StatusMark } from '../components/patterns/status-label.tsx';

// The Hub settings page's sections, in navigation order. Each has its own
// address, which opens it on a phone and scrolls to it on desktop.
export const SETTINGS_SECTIONS = [
  { key: 'delivery', label: 'Delivery' },
  { key: 'limits', label: 'Condition limits' },
  { key: 'prices', label: 'Prices' },
  { key: 'retention', label: 'Retention and storage' },
  { key: 'passes', label: 'Timer passes' },
  { key: 'startup', label: 'Startup' },
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]['key'];

// A section's name, as the navigation and its links read it.
export const settingsSectionLabel = (section: SettingsSection) =>
  SETTINGS_SECTIONS.find(({ key }) => key === section)?.label ?? section;

export const settingsSectionOf = (value: unknown): SettingsSection | undefined =>
  SETTINGS_SECTIONS.find(({ key }) => key === value)?.key;

// Where a value came from: its source, or for a stored one its origin.
export type ValueSource = SettingOrigin | SettingSourceRead;

// The word each source label shows.
export const SOURCE_WORDS: Record<ValueSource, string> = {
  builtin: 'Built-in',
  environment: 'Environment',
  file: 'hub.toml',
  flag: 'Flag',
  imported: 'Imported',
  initial: 'Initial value',
  set: 'Set',
  stored: 'Stored',
  unknown: 'Unknown',
};

// Whether the limits shown are the ones stored, and why not. Nothing to say
// while they are, or for a Hub that stores none.
export const limitsNotices = ({
  startupIgnored,
  state,
  storedVersion,
  problem,
}: HubSettingsRead['conditionLimits']['version']): { key: string; text: string }[] => [
  ...(state === 'pending'
    ? [
        {
          key: 'pending',
          text:
            problem?.version === storedVersion && problem !== null
              ? `A stored change is pending. The Hub could not load it and keeps the limits below: ${problem.reason}`
              : 'A stored change is pending. The Hub has not recorded that it uses it, so the limits below can be older.',
        },
      ]
    : []),
  ...(startupIgnored
    ? [
        {
          key: 'startup',
          text: 'The [conditions] section of hub.toml changed after the Hub imported it, and the change has no effect. The limits below are the ones the Hub stores.',
        },
      ]
    : []),
];

type SectionMark = { mark: StatusMark; word: string };

// The status word a section carries in the navigation: Delivery's failure,
// Condition limits that need a look, and Prices or Timer passes when a pass needs
// one, as Hub status judges them. A section that needs nothing carries none.
export const sectionMarks = ({
  deliveryState,
  limits,
  passes,
  pricesPass,
}: {
  deliveryState: HubSettingsRead['delivery']['state'];
  limits: HubSettingsRead['conditionLimits']['version'];
  passes: readonly Pick<HubSettingsPass, 'state'>[];
  pricesPass: HubSettingsPass['state'];
}): Partial<Record<SettingsSection, SectionMark>> => {
  const look = { mark: 'warning', word: 'Needs a look' } as const;
  return {
    ...(deliveryState === 'failing' ? { delivery: { mark: 'warning', word: 'Failing' } } : {}),
    ...(limitsNotices(limits).length > 0 ? { limits: look } : {}),
    ...(pricesPass === 'warning' ? { prices: look } : {}),
    ...(passes.some((p) => p.state === 'warning') ? { passes: look } : {}),
  };
};

const plural = (n: number, one: string, many = `${one}s`) => `${String(n)} ${n === 1 ? one : many}`;

const duration = (minutes: number, window: number) =>
  `for ${String(minutes)} of ${String(window)} min`;

// One line of the Condition limits table: its name, the fields of a limit set
// it reads, and how they are written.
type LimitRow = {
  key: string;
  label: string;
  fields: readonly string[];
  text: (limits: ConditionLimitSet) => string;
};

export const LIMIT_ROWS: readonly LimitRow[] = [
  {
    fields: ['disk.alert', 'disk.warning', 'disk.note'],
    key: 'disk',
    label: 'Disk alert / warning / note',
    text: ({ disk }) => `${String(disk.alert)}% / ${String(disk.warning)}% / ${String(disk.note)}%`,
  },
  {
    fields: ['disk.hysteresis'],
    key: 'disk-recovery',
    label: 'Disk recovery margin',
    text: ({ disk }) => plural(disk.hysteresis, 'point'),
  },
  {
    fields: ['cpu.percent', 'cpu.warningMinutes', 'cpu.warningWindowMinutes'],
    key: 'cpu-warning',
    label: 'CPU warning',
    text: ({ cpu }) =>
      `${String(cpu.percent)}% ${duration(cpu.warningMinutes, cpu.warningWindowMinutes)}`,
  },
  {
    fields: ['cpu.percent', 'cpu.noteMinutes', 'cpu.noteWindowMinutes'],
    key: 'cpu-note',
    label: 'CPU note',
    text: ({ cpu }) =>
      `${String(cpu.percent)}% ${duration(cpu.noteMinutes, cpu.noteWindowMinutes)}`,
  },
  {
    fields: ['memory.percent', 'memory.warningMinutes', 'memory.warningWindowMinutes'],
    key: 'memory',
    label: 'Memory warning',
    text: ({ memory }) =>
      `${String(memory.percent)}% ${duration(memory.warningMinutes, memory.warningWindowMinutes)}`,
  },
  {
    fields: ['clock.alert', 'clock.warning', 'clock.note'],
    key: 'clock',
    label: 'Clock offset alert / warning / note',
    text: ({ clock }) =>
      `${String(clock.alert)} s / ${String(clock.warning)} s / ${String(clock.note)} s`,
  },
  {
    fields: ['clock.hysteresis'],
    key: 'clock-recovery',
    label: 'Clock offset recovery margin',
    text: ({ clock }) => `${String(clock.hysteresis)} s`,
  },
  {
    fields: ['process.cores', 'process.warningMinutes', 'process.warningWindowMinutes'],
    key: 'process-warning',
    label: 'Hot process warning',
    text: ({ process }) =>
      `${plural(process.cores, 'core')} ${duration(process.warningMinutes, process.warningWindowMinutes)}`,
  },
  {
    fields: ['process.cores', 'process.noteMinutes', 'process.noteWindowMinutes'],
    key: 'process-note',
    label: 'Hot process note',
    text: ({ process }) =>
      `${plural(process.cores, 'core')} ${duration(process.noteMinutes, process.noteWindowMinutes)}`,
  },
  {
    fields: ['updates.rebootWarningDays'],
    key: 'reboot',
    label: 'Reboot pending warning',
    text: ({ updates }) => `after ${plural(updates.rebootWarningDays, 'day')}`,
  },
  {
    fields: ['updates.securityWarningDays'],
    key: 'security',
    label: 'Security updates warning',
    text: ({ updates }) => `after ${plural(updates.securityWarningDays, 'day')}`,
  },
];

// Whether a level's own table sets any field `row` reads. A level that does
// not say (null) counts as setting it: its value is shown, labelled Unknown,
// rather than guessed from whether it differs.
const sets = (set: readonly string[] | null, row: LimitRow) =>
  set === null || row.fields.some((field) => set.includes(field));

const valueOf = (limits: ConditionLimitSet, field: string): unknown => {
  const [kind, name] = field.split('.');
  const fields = Object.entries(limits).find(([key]) => key === kind)?.[1] ?? {};
  return Object.entries(fields).find(([key]) => key === name)?.[1];
};

// Where the values of `row` that a level sets came from, each source once. A
// stored value has its own origin, unless a newer one the Hub does not use yet has
// replaced it.
const sourcesOf = (
  { limits, set, source, stored }: Level & { limits: ConditionLimitSet },
  row: LimitRow,
): ValueSource[] => {
  if (source !== 'stored' || set === null) {
    return [source];
  }
  const origins = row.fields
    .filter((field) => set.includes(field))
    .map((field) => {
      const newest = stored.find((each) => each.field === field);
      return newest !== undefined && newest.value === valueOf(limits, field)
        ? newest.origin
        : 'stored';
    });
  return [...new Set(origins)];
};

type Level = {
  set: readonly string[] | null;
  source: SettingSourceRead;
  stored: readonly StoredLimit[];
};

export type LimitChain = {
  key: string;
  label: string;
  // The built-in value, struck through when the fleet default replaces it;
  // undefined when the Hub did not record its built-ins.
  builtin: { value: string; struck: boolean; source: SettingSourceRead } | undefined;
  // The fleet default, when it sets this limit or does not say.
  fleet: { value: string; sources: ValueSource[] } | undefined;
  // "5 other Systems inherit", "every System", "server-1 inherits", or
  // nothing when the System shown sets its own.
  clause: string | undefined;
  systems: { system: string; value: string; sources: ValueSource[] }[];
};

// Each limit from built-in to each System: the built-in, the fleet default
// when one is set, then each System that sets its own. With `system`, the
// answer was narrowed to that System and the clause speaks of it alone.
// Counts of other Systems are over paired Systems.
export const limitChains = (
  limits: HubSettingsRead['conditionLimits'],
  system: string | undefined,
): LimitChain[] =>
  LIMIT_ROWS.map((row) => {
    const fleetSets = limits.fleet.limits !== null && sets(limits.fleet.set, row);
    const own = limits.systems.filter((s) => sets(s.set, row));
    let clause: string | undefined;
    if (system !== undefined) {
      clause = own.some((s) => s.system === system) ? undefined : `${system} inherits`;
    } else {
      const others = limits.pairedSystems - own.filter((s) => s.paired).length;
      if (own.length === 0) {
        clause = 'every System';
      } else {
        clause = `${plural(others, 'other System')} ${others === 1 ? 'inherits' : 'inherit'}`;
      }
    }
    return {
      builtin:
        limits.builtin === null
          ? undefined
          : {
              source: 'builtin',
              struck: fleetSets && limits.fleet.set !== null,
              value: row.text(limits.builtin),
            },
      clause,
      fleet:
        fleetSets && limits.fleet.limits !== null
          ? {
              sources: sourcesOf({ ...limits.fleet, limits: limits.fleet.limits }, row),
              value: row.text(limits.fleet.limits),
            }
          : undefined,
      key: row.key,
      label: row.label,
      systems: own.map((s) => ({
        sources: sourcesOf(s, row),
        system: s.system,
        value: row.text(s.limits),
      })),
    };
  });
