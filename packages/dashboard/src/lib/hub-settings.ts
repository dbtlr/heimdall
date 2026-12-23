import type {
  ConditionLevel,
  ConditionLimitSet,
  HubSettingsPass,
  HubSettingsRead,
  SettingOrigin,
  SettingSourceRead,
  StoredLimit,
} from '@heimdall/schema';

import type { StatusMark } from '../components/patterns/status-label.tsx';
import type { LimitKindSpec, LimitLine } from './limit-kinds.ts';
import { setterName } from './limit-words.ts';
import { listNames } from './phrase.ts';

// The Hub settings page's sections, in navigation order. Each has its own
// address, which opens it beside the navigation on desktop and as a page on a phone.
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

type Version = HubSettingsRead['conditionLimits']['version'];

// What to call a stored value under a draft of it: it is not in use until the Hub
// takes it up.
export const standingOf = ({ state }: Version) => (state === 'pending' ? 'stored' : 'active');

// Whether the settings shown are the ones stored, and why not. Nothing to say
// while they are, or for a Hub that stores none.
const settingsNotices = (
  { problem, startupIgnored, state, storedVersion }: Version,
  { called, section }: { called: string; section: string },
): { key: string; text: string }[] => [
  ...(state === 'pending'
    ? [
        {
          key: 'pending',
          text:
            problem?.version === storedVersion && problem !== null
              ? `A stored change is pending. The Hub could not load it and keeps the ${called} below: ${problem.reason}`
              : `A stored change is pending. The Hub has not recorded that it uses it, so the ${called} below can be older.`,
        },
      ]
    : []),
  ...(startupIgnored
    ? [
        {
          key: 'startup',
          text: `The ${section} section of hub.toml changed after the Hub imported it, and the change has no effect. The ${called} below are the ones the Hub stores.`,
        },
      ]
    : []),
];
export const limitsNotices = (version: Version) =>
  settingsNotices(version, { called: 'limits', section: '[conditions]' });
export const pricesNotices = (version: Version) =>
  settingsNotices(version, { called: 'prices', section: '[prices]' }).map(({ key, text }) => ({
    key,
    // Prices also come from flags, variables and a file of their own.
    text:
      key === 'startup'
        ? 'The price source or overrides that the Hub was started with changed after it imported them, and the change has no effect. The prices below are the ones the Hub stores.'
        : text,
  }));
export const retentionNotices = (version: Version) =>
  settingsNotices(version, { called: 'windows', section: '[retention]' });
export const deliveryNotices = (version: Version) =>
  settingsNotices(version, { called: 'settings', section: '[delivery]' });

type SectionMark = { mark: StatusMark; word: string };

// The status word a section carries in the navigation: Delivery's failure,
// settings that need a look, and Prices or Timer passes when a pass needs
// one, as Hub status judges them. A section that needs nothing carries none.
export const sectionMarks = ({
  delivery,
  limits,
  passes,
  prices,
  pricesPass,
  retention,
}: {
  delivery: Pick<HubSettingsRead['delivery'], 'state' | 'version'>;
  limits: HubSettingsRead['conditionLimits']['version'];
  passes: readonly Pick<HubSettingsPass, 'state'>[];
  prices: HubSettingsRead['prices']['version'];
  pricesPass: HubSettingsPass['state'];
  retention: HubSettingsRead['retention']['version'];
}): Partial<Record<SettingsSection, SectionMark>> => {
  const look = { mark: 'warning', word: 'Needs a look' } as const;
  return {
    ...(deliveryNotices(delivery.version).length > 0 ? { delivery: look } : {}),
    ...(delivery.state === 'failing' ? { delivery: { mark: 'warning', word: 'Failing' } } : {}),
    ...(delivery.state === 'cannot_send'
      ? { delivery: { mark: 'warning', word: 'Cannot send' } }
      : {}),
    ...(limitsNotices(limits).length > 0 ? { limits: look } : {}),
    ...(pricesPass === 'warning' || pricesNotices(prices).length > 0 ? { prices: look } : {}),
    ...(retentionNotices(retention).length > 0 ? { retention: look } : {}),
    ...(passes.some((p) => p.state === 'warning') ? { passes: look } : {}),
  };
};

// One value of a line, bold where the level sets it itself.
export type ChainValue = { isOwn: boolean; level?: ConditionLevel; text: string };

// Where values of a line came from: an origin or a lock several of them share.
// `of` names them, where the line has more than one.
export type ChainOrigin = {
  at?: number;
  by?: string;
  manager?: string;
  of?: string;
  source: ValueSource;
};

type ChainLevel = { origins: ChainOrigin[]; values: ChainValue[] };

export type LimitChain = {
  // The built-in values, struck through when the fleet default replaces one;
  // undefined when the Hub did not record its built-ins.
  builtin: { isReplaced: boolean; values: ChainValue[] } | undefined;
  // The fleet default, when it sets one of these or does not say.
  fleet: ChainLevel | undefined;
  // How many paired Systems set none of these themselves.
  inheriting: number;
  key: string;
  label: string | undefined;
  systems: (ChainLevel & { paired: boolean; system: string })[];
};

type Level = {
  limits: ConditionLimitSet;
  set: readonly string[] | null;
  source: SettingSourceRead;
  stored: readonly StoredLimit[];
};

const reader = (limits: ConditionLimitSet) => {
  const values = new Map(
    Object.entries(limits).flatMap(([kind, fields]) =>
      Object.entries(fields).map(([name, value]): [string, number] => [`${kind}.${name}`, value]),
    ),
  );
  return (field: string) => values.get(field) ?? Number.NaN;
};

// A level that does not say what it sets (null) counts as setting it: its value is
// shown, labelled Unknown, rather than guessed from whether it differs.
const sets = ({ set }: Pick<Level, 'set'>, fields: readonly string[]) =>
  set === null || fields.some((field) => set.includes(field));

const valuesOf = (line: LimitLine, limits: ConditionLimitSet, level?: Level): ChainValue[] =>
  line.parts.map(({ fields, level: mark, text }) => ({
    isOwn: level !== undefined && sets(level, fields),
    ...(mark !== undefined && { level: mark }),
    text: text(reader(limits)),
  }));

// Where one value a level sets came from. A stored value has its own origin and
// lock, unless a newer one the Hub does not use yet has replaced it.
const originOf = ({ limits, source, stored }: Level, field: string): Omit<ChainOrigin, 'of'> => {
  const newest = stored.find((each) => each.field === field);
  if (source !== 'stored' || newest === undefined || newest.value !== reader(limits)(field)) {
    return { source };
  }
  const by = setterName(newest.setBy);
  return {
    at: Date.parse(newest.setAt),
    ...(by !== undefined && { by }),
    ...(newest.manager !== null && { manager: newest.manager }),
    source: newest.origin,
  };
};

// Each origin of the values a level sets on `line`, once, with the values it holds
// for.
const originsOf = (line: LimitLine, level: Level): ChainOrigin[] => {
  if (level.source !== 'stored' || level.set === null) {
    return [{ source: level.source }];
  }
  const found = new Map<string, { names: Set<string>; origin: Omit<ChainOrigin, 'of'> }>();
  for (const { fields, name } of line.parts) {
    for (const field of fields.filter((each) => sets(level, [each]))) {
      const origin = originOf(level, field);
      // One day and one name are one label, whatever the second.
      const day = origin.at === undefined ? '' : new Date(origin.at).toDateString();
      const key = JSON.stringify([
        origin.source,
        origin.by,
        origin.manager,
        origin.manager === undefined ? day : '',
      ]);
      const group = found.get(key) ?? { names: new Set(), origin };
      group.names.add(name);
      found.set(key, group);
    }
  }
  const isOne = line.parts.length === 1;
  return [...found.values()].map(({ names, origin }) => {
    const [first = '', ...rest] = names;
    const of = listNames([first, ...rest.map((name) => name.toLowerCase())]);
    return Object.assign(origin, isOne ? {} : { of });
  });
};

// Each line of a kind of limit, from built-in to each System that sets its own.
export const limitChains = (
  limits: HubSettingsRead['conditionLimits'],
  { lines }: LimitKindSpec,
): LimitChain[] =>
  lines.map((line) => {
    const fields = line.parts.flatMap((part) => part.fields);
    const { builtin, fleet } = limits;
    const fleetLevel =
      fleet.limits !== null && sets(fleet, fields) ? { ...fleet, limits: fleet.limits } : undefined;
    const own = limits.systems.filter((level) => sets(level, fields));
    return {
      builtin:
        builtin === null
          ? undefined
          : {
              isReplaced: fleetLevel !== undefined && fleetLevel.set !== null,
              values: valuesOf(line, builtin),
            },
      fleet: fleetLevel && {
        origins: originsOf(line, fleetLevel),
        values: valuesOf(line, fleetLevel.limits, fleetLevel),
      },
      inheriting: limits.pairedSystems - own.filter(({ paired }) => paired).length,
      key: line.key,
      label: line.label,
      systems: own.map((level) => ({
        origins: originsOf(line, level),
        paired: level.paired,
        system: level.system,
        values: valuesOf(line, level.limits, level),
      })),
    };
  });
