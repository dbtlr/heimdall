import type { ConditionLevel, LimitKind } from '@heimdall/schema';

// The six kinds of Condition limit as Hub settings lists them, and how each of
// their fields is named and written. A field is a limit such as `disk.alert`.

export const LIMIT_LEVELS = ['note', 'warning', 'alert'] as const;

type Unit = 'cores' | 'days' | 'minutes' | 'percent' | 'points' | 'seconds';

export type LimitFieldSpec = {
  field: string;
  // The visible label of its text field, and its accessible name.
  label: string;
  level?: ConditionLevel;
  // What a sentence calls it after its kind, as in "the fleet disk alert".
  name: string;
  // What the Hub takes, for a value it refuses.
  range: string;
  unit: Unit;
};

// One value of a line: `name` is what an origin beside the line calls it.
export type LimitPart = {
  fields: readonly string[];
  level?: ConditionLevel;
  name: string;
  text: (valueOf: (field: string) => number) => string;
};

export type LimitLine = { key: string; label?: string; parts: readonly LimitPart[] };

export type LimitKindSpec = {
  fields: readonly LimitFieldSpec[];
  key: LimitKind;
  label: string;
  lines: readonly LimitLine[];
  // What its buttons call it, as in "Change disk limits".
  noun: string;
  // What they call it while the percent is locked and the times are not.
  timesNoun?: string;
  // What a sentence calls it, as in "the fleet disk alert".
  subject: string;
};

const NUMBER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });

const counted = (value: number, one: string) =>
  `${NUMBER.format(value)} ${value === 1 ? one : `${one}s`}`;

const written = (value: number, unit: Unit): string => {
  switch (unit) {
    case 'percent': {
      return `${NUMBER.format(value)}%`;
    }
    case 'seconds': {
      return `${NUMBER.format(value)} s`;
    }
    case 'minutes': {
      return `${NUMBER.format(value)} min`;
    }
    case 'points': {
      return counted(value, 'point');
    }
    case 'days': {
      return counted(value, 'day');
    }
    case 'cores': {
      return counted(value, 'core');
    }
    default: {
      const _exhaustive: never = unit;
      return _exhaustive;
    }
  }
};

export const UNIT_SUFFIX: Record<Unit, string> = {
  cores: 'cores',
  days: 'days',
  minutes: 'min',
  percent: '%',
  points: 'pts',
  seconds: 's',
};

const PERCENT = 'Give a percent from 0 to 100.';
const MINUTES = 'Give 0.25 to 18,720 minutes.';
const SECONDS = 'Give a number of seconds above 0.';
const DAYS = 'Give a number of days above 0, up to 3,650.';

const LEVEL_LABELS = { alert: 'Alert', note: 'Note', warning: 'Warning' } as const;

const bandFields = (kind: 'clock' | 'disk'): LimitFieldSpec[] => {
  const isDisk = kind === 'disk';
  return [
    ...LIMIT_LEVELS.map((level) => ({
      field: `${kind}.${level}`,
      label: LEVEL_LABELS[level],
      level,
      name: level,
      range: isDisk ? PERCENT : SECONDS,
      unit: isDisk ? ('percent' as const) : ('seconds' as const),
    })),
    {
      field: `${kind}.hysteresis`,
      label: 'Recovery',
      name: 'recovery margin',
      range: isDisk ? 'Give a number of points above 0, up to 100.' : SECONDS,
      unit: isDisk ? 'points' : 'seconds',
    },
  ];
};

const timeFields = (kind: string, level: 'note' | 'warning'): LimitFieldSpec[] => [
  {
    field: `${kind}.${level}Minutes`,
    label: `${LEVEL_LABELS[level]}: busy minutes`,
    level,
    name: `${level} time`,
    range: MINUTES,
    unit: 'minutes',
  },
  {
    field: `${kind}.${level}WindowMinutes`,
    label: `${LEVEL_LABELS[level]}: out of how many minutes`,
    level,
    name: `${level} window`,
    range: MINUTES,
    unit: 'minutes',
  },
];

const percentField = (kind: string): LimitFieldSpec => ({
  field: `${kind}.percent`,
  label: 'Percent',
  name: 'percent',
  range: 'Give a percent above 0, up to 100.',
  unit: 'percent',
});

const part = (
  { field, level, unit }: Pick<LimitFieldSpec, 'field' | 'level' | 'unit'>,
  name: string,
  before = '',
): LimitPart => ({
  fields: [field],
  ...(level !== undefined && { level }),
  name,
  text: (valueOf) => `${before}${written(valueOf(field), unit)}`,
});

const bandLines = (fields: readonly LimitFieldSpec[]): LimitLine[] => [
  {
    key: 'levels',
    parts: fields
      .filter(({ level }) => level !== undefined)
      .map((field) => part(field, field.label)),
  },
  {
    key: 'recovery',
    label: 'Recovery margin',
    parts: fields.filter(({ level }) => level === undefined).map((field) => part(field, '')),
  },
];

// "85% for 30 of 60 min", whose percent every level of the kind shares.
const timedLine = (
  kind: string,
  level: 'note' | 'warning',
  [shared, name]: readonly [LimitFieldSpec, string],
): LimitLine => {
  const minutes = `${kind}.${level}Minutes`;
  const window = `${kind}.${level}WindowMinutes`;
  return {
    key: level,
    label: LEVEL_LABELS[level],
    parts: [
      part(shared, name),
      {
        fields: [minutes, window],
        name: 'Times',
        text: (valueOf) =>
          `for ${NUMBER.format(valueOf(minutes))} of ${NUMBER.format(valueOf(window))} min`,
      },
    ],
  };
};

const DISK = bandFields('disk');
const CLOCK = bandFields('clock');
const CPU = percentField('cpu');
const MEMORY = percentField('memory');
const CORES: LimitFieldSpec = {
  field: 'process.cores',
  label: 'Cores',
  name: 'cores',
  range: 'Give a number of cores above 0.',
  unit: 'cores',
};
const REBOOT: LimitFieldSpec = {
  field: 'updates.rebootWarningDays',
  label: 'Reboot pending',
  name: 'reboot age',
  range: DAYS,
  unit: 'days',
};
const SECURITY: LimitFieldSpec = {
  field: 'updates.securityWarningDays',
  label: 'Security updates',
  name: 'security update age',
  range: DAYS,
  unit: 'days',
};

export const LIMIT_KINDS: readonly LimitKindSpec[] = [
  {
    fields: DISK,
    key: 'disk',
    label: 'Disk',
    lines: bandLines(DISK),
    noun: 'disk limits',
    subject: 'disk',
  },
  {
    fields: [CPU, ...timeFields('cpu', 'note'), ...timeFields('cpu', 'warning')],
    key: 'cpu',
    label: 'CPU',
    lines: [
      timedLine('cpu', 'note', [CPU, 'Percent']),
      timedLine('cpu', 'warning', [CPU, 'Percent']),
    ],
    noun: 'CPU limits',
    subject: 'CPU',
    timesNoun: 'CPU times',
  },
  {
    fields: [MEMORY, ...timeFields('memory', 'warning')],
    key: 'memory',
    label: 'Memory',
    lines: [timedLine('memory', 'warning', [MEMORY, 'Percent'])],
    noun: 'memory limit',
    subject: 'memory',
    timesNoun: 'memory times',
  },
  {
    fields: CLOCK,
    key: 'clock',
    label: 'Clock offset',
    lines: bandLines(CLOCK),
    noun: 'clock limits',
    subject: 'clock',
  },
  {
    fields: [CORES, ...timeFields('process', 'note'), ...timeFields('process', 'warning')],
    key: 'process',
    label: 'Hot process',
    lines: [
      timedLine('process', 'note', [CORES, 'Cores']),
      timedLine('process', 'warning', [CORES, 'Cores']),
    ],
    noun: 'hot process limits',
    subject: 'hot process',
    timesNoun: 'hot process times',
  },
  {
    fields: [REBOOT, SECURITY],
    key: 'updates',
    label: 'Updates',
    lines: [
      { key: 'reboot', label: 'Reboot pending', parts: [part(REBOOT, '', 'after ')] },
      { key: 'security', label: 'Security updates', parts: [part(SECURITY, '', 'after ')] },
    ],
    noun: 'update ages',
    subject: '',
  },
];

export const limitKindOf = (value: string | undefined): LimitKindSpec | undefined =>
  LIMIT_KINDS.find(({ key }) => key === value);

const FIELDS = new Map(
  LIMIT_KINDS.flatMap((kind) => kind.fields.map((spec) => [spec.field, { kind, spec }] as const)),
);

// A field this version knows, as every one it draws is.
export const fieldSpec = (field: string): { kind: LimitKindSpec; spec: LimitFieldSpec } => {
  const found = FIELDS.get(field);
  if (found === undefined) {
    throw new Error(`No Condition limit is named ${field}.`);
  }
  return found;
};

export const isKnownField = (field: string): boolean => FIELDS.has(field);

// A value of `field` with its unit, as "88%" or "5 points".
export const limitText = (field: string, value: number): string =>
  written(value, fieldSpec(field).spec.unit);

// A distance between two values of `field`'s kind: "4 points", "10 s".
export const distanceText = (field: string, value: number): string => {
  const { unit } = fieldSpec(field).spec;
  return written(value, unit === 'percent' ? 'points' : unit);
};

// "the fleet disk alert", or "server-2’s disk warning".
export const limitName = (system: string | null, field: string): string => {
  const { kind, spec } = fieldSpec(field);
  const name = [kind.subject, spec.name].filter((word) => word !== '').join(' ');
  return system === null ? `the fleet ${name}` : `${system}’s ${name}`;
};
