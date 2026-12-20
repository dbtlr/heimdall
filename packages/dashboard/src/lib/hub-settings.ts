import type {
  ConditionLimitSet,
  HubSettingsPass,
  HubSettingsRead,
  SettingSourceRead,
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

// The word each source label shows.
export const SOURCE_WORDS: Record<SettingSourceRead, string> = {
  builtin: 'Built-in',
  environment: 'Environment',
  file: 'hub.toml',
  flag: 'Flag',
  unknown: 'Unknown',
};

type SectionMark = { mark: StatusMark; word: string };

// The status word a section carries in the navigation: Delivery's failure,
// and Prices or Timer passes when a pass needs a look, as Hub status judges
// them. A section that needs nothing carries none.
export const sectionMarks = ({
  deliveryState,
  passes,
  pricesPass,
}: {
  deliveryState: HubSettingsRead['delivery']['state'];
  passes: readonly Pick<HubSettingsPass, 'state'>[];
  pricesPass: HubSettingsPass['state'];
}): Partial<Record<SettingsSection, SectionMark>> => {
  const look = { mark: 'warning', word: 'Needs a look' } as const;
  return {
    ...(deliveryState === 'failing' ? { delivery: { mark: 'warning', word: 'Failing' } } : {}),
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

export type LimitChain = {
  key: string;
  label: string;
  // The built-in value, struck through when the fleet default replaces it;
  // undefined when the Hub did not record its built-ins.
  builtin: { value: string; struck: boolean; source: SettingSourceRead } | undefined;
  // The fleet default, when it sets this limit or does not say.
  fleet: { value: string; source: SettingSourceRead } | undefined;
  // "5 other Systems inherit", "every System", "server-1 inherits", or
  // nothing when the System shown sets its own.
  clause: string | undefined;
  systems: { system: string; value: string; source: SettingSourceRead }[];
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
          ? { source: limits.fleet.source, value: row.text(limits.fleet.limits) }
          : undefined,
      key: row.key,
      label: row.label,
      systems: own.map((s) => ({ source: s.source, system: s.system, value: row.text(s.limits) })),
    };
  });
