import { SYSTEM_NAME } from '@heimdall/schema';
import type { ConditionLevel, ConditionLimitSet, LimitProblem } from '@heimdall/schema';
import type { SQL } from 'bun';
import { z } from 'zod';

import { describeIssue } from './config-issue.ts';
import { MIGRATION_LOCK } from './migrations.ts';
import { RAW_RETENTION_MS } from './retention.ts';
import { InvalidSettingsError } from './stored-settings.ts';

// Clock skew limits in seconds, either direction.
export const CLOCK_LIMITS = { alert: 300, hysteresis: 5, note: 30, warning: 120 };
export type ClockLimits = typeof CLOCK_LIMITS;

export const DISK_LIMITS = { alert: 90, hysteresis: 5, note: 70, warning: 80 };
export type DiskLimits = typeof DISK_LIMITS;

export const CPU_LIMITS = {
  noteMinutes: 30,
  noteWindowMinutes: 60,
  percent: 90,
  warningMinutes: 120,
  warningWindowMinutes: 240,
};
export const MEMORY_LIMITS = { percent: 90, warningMinutes: 30, warningWindowMinutes: 60 };
export const PROCESS_LIMITS = {
  cores: 0.5,
  noteMinutes: 30,
  noteWindowMinutes: 60,
  warningMinutes: 120,
  warningWindowMinutes: 240,
};
export const UPDATE_LIMITS = { rebootWarningDays: 7, securityWarningDays: 3 };

const percentage = z.number().finite().min(0).max(100);
const seconds = z.number().finite().positive();
const partialClock = z.strictObject({
  alert: seconds.optional(),
  hysteresis: seconds.optional(),
  note: seconds.optional(),
  warning: seconds.optional(),
});
const partialDisk = z.strictObject({
  alert: percentage.optional(),
  hysteresis: percentage.positive().optional(),
  note: percentage.optional(),
  warning: percentage.optional(),
});

// Leave one day of raw retention for the predecessor that bounds an interval.
const minutes = z
  .number()
  .finite()
  .min(0.25)
  .max(RAW_RETENTION_MS / 60_000 - 1440);
const partialMemory = z.strictObject({
  percent: percentage.positive().optional(),
  warningMinutes: minutes.optional(),
  warningWindowMinutes: minutes.optional(),
});
const partialCpu = partialMemory.extend({
  noteMinutes: minutes.optional(),
  noteWindowMinutes: minutes.optional(),
});
const partialProcess = partialCpu.omit({ percent: true }).extend({
  cores: z.number().finite().positive().optional(),
});
const partialUpdates = z.strictObject({
  rebootWarningDays: z.number().finite().positive().max(3650).optional(),
  securityWarningDays: z.number().finite().positive().max(3650).optional(),
});
const systemOverrides = z.strictObject({
  clock: partialClock.optional(),
  cpu: partialCpu.optional(),
  disk: partialDisk.optional(),
  memory: partialMemory.optional(),
  process: partialProcess.optional(),
  updates: partialUpdates.optional(),
});
const section = z.strictObject({
  clock: partialClock.optional(),
  cpu: partialCpu.optional(),
  disk: partialDisk.optional(),
  memory: partialMemory.optional(),
  process: partialProcess.optional(),
  systems: z.record(z.string().regex(SYSTEM_NAME), systemOverrides).optional(),
  updates: partialUpdates.optional(),
});

// The limits of a measurement graded into levels: each level starts at its
// limit, and a lower level recovers a hysteresis below it.
export type Bands = { alert: number; hysteresis: number; note: number; warning: number };

const LEVELS = ['note', 'warning', 'alert'] as const;

// The level `value` falls in, or undefined when it falls in none. Escalation is
// immediate and includes equality. A level at or below the `current` one holds
// until `value` is a hysteresis below its limit, so a drop can skip levels or
// clear outright.
export const gradedLevel = (
  value: number,
  bands: Bands,
  current: ConditionLevel | undefined,
): ConditionLevel | undefined => {
  const currentRank = current === undefined ? -1 : LEVELS.indexOf(current);
  return LEVELS.toReversed().find(
    (level) =>
      value >= bands[level] ||
      (LEVELS.indexOf(level) <= currentRank && value >= bands[level] - bands.hysteresis),
  );
};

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

const bandsRule = (top: string) =>
  `require 0 < hysteresis < note < warning < ${top}, with each level gap greater than hysteresis.`;
const DURATIONS_RULE = 'durations must fit their windows and note must precede warning.';

// What the limits of each kind must hold together, and the sentence that says it.
const KIND_RULES: Record<keyof ConditionLimitSet, { gaps: readonly Gap[]; rule: string }> = {
  clock: { gaps: BAND_GAPS, rule: bandsRule('alert') },
  cpu: { gaps: DURATION_GAPS, rule: DURATIONS_RULE },
  disk: { gaps: BAND_GAPS, rule: bandsRule('alert <= 100') },
  memory: { gaps: [WARNING_FITS], rule: 'warningMinutes must fit warningWindowMinutes.' },
  process: { gaps: DURATION_GAPS, rule: DURATIONS_RULE },
  updates: { gaps: [], rule: '' },
};

type Invalid = { message: string; problems: LimitProblem[] };

// Every pair of `limits` that breaks its kind's rule, with a sentence for each
// kind that has one. `name` is the table the limits came from.
const problemsIn = (limits: ConditionLimitSet, system: string | null, name: string): Invalid[] =>
  Object.entries(KIND_RULES).flatMap(([kind, { gaps, rule }]) => {
    const values = new Map(
      Object.entries(limits).flatMap(([each, fields]) =>
        each === kind ? Object.entries(fields) : [],
      ),
    );
    const valueOf = (field: string) => values.get(field) ?? Number.NaN;
    const problems = gaps.flatMap(({ lower, more, upper }): LimitProblem[] => {
      const gap = valueOf(upper) - valueOf(lower);
      const margin = more === 'hysteresis' ? valueOf('hysteresis') : 0;
      const inclusive = more === 'equal';
      return gap > margin || (inclusive && gap === margin)
        ? []
        : [
            {
              gap,
              inclusive,
              kind: 'gap',
              lower: { field: `${kind}.${lower}`, value: valueOf(lower) },
              margin,
              system,
              upper: { field: `${kind}.${upper}`, value: valueOf(upper) },
            },
          ];
    });
    return problems.length === 0 ? [] : [{ message: `${name}.${kind}: ${rule}`, problems }];
  });

const refuseInvalid = (invalid: readonly Invalid[]) => {
  if (invalid.length > 0) {
    throw new InvalidSettingsError(
      invalid.map(({ message }) => message).join(' '),
      invalid.flatMap(({ problems }) => problems),
    );
  }
};

type PartialBands = { [K in keyof Bands]?: Bands[K] | undefined };

const mergeBands = <T extends Bands>(defaults: T, override: PartialBands | undefined): T => ({
  ...defaults,
  alert: override?.alert ?? defaults.alert,
  hysteresis: override?.hysteresis ?? defaults.hysteresis,
  note: override?.note ?? defaults.note,
  warning: override?.warning ?? defaults.warning,
});

// The `[conditions]` section as written, each limit only where it is set. A
// section that does not parse throws an error naming each bad key.
export const parseConditionSection = (value: unknown) => {
  const result = section.safeParse(value === undefined ? {} : value);
  if (!result.success) {
    const { issues } = result.error;
    throw new InvalidSettingsError(
      issues
        .map((issue) => describeIssue('conditions', issue, ({ message }) => message))
        .join('; '),
      issues.flatMap((issue) => {
        const { message, path } = issue;
        const [system, field] =
          path[0] === 'systems' ? [String(path[1] ?? ''), path.slice(2)] : [null, path];
        const fields =
          issue.code === 'unrecognized_keys' ? issue.keys.map((key) => [...field, key]) : [field];
        return fields.map((keys): LimitProblem => ({
          field: keys.map(String).join('.'),
          kind: 'value',
          message,
          system,
        }));
      }),
    );
  }
  return result.data;
};

// The limits a `[conditions]` table sets, for the fleet default or one System.
export type LimitOverrides = z.infer<typeof systemOverrides>;

// The built-in limits, before any `[conditions]` table.
export const BUILTIN_LIMITS = {
  clock: CLOCK_LIMITS,
  cpu: CPU_LIMITS,
  disk: DISK_LIMITS,
  memory: MEMORY_LIMITS,
  process: PROCESS_LIMITS,
  updates: UPDATE_LIMITS,
} as const satisfies ConditionLimitSet;

// One level's limits: `override` merged over `defaults`.
const mergeLimits = (
  defaults: {
    clock: ClockLimits;
    cpu: typeof CPU_LIMITS;
    disk: DiskLimits;
    memory: typeof MEMORY_LIMITS;
    process: typeof PROCESS_LIMITS;
    updates: typeof UPDATE_LIMITS;
  },
  override: LimitOverrides,
): ConditionLimitSet => {
  const cpu = {
    noteMinutes: override.cpu?.noteMinutes ?? defaults.cpu.noteMinutes,
    noteWindowMinutes: override.cpu?.noteWindowMinutes ?? defaults.cpu.noteWindowMinutes,
    percent: override.cpu?.percent ?? defaults.cpu.percent,
    warningMinutes: override.cpu?.warningMinutes ?? defaults.cpu.warningMinutes,
    warningWindowMinutes: override.cpu?.warningWindowMinutes ?? defaults.cpu.warningWindowMinutes,
  };
  const memory = {
    percent: override.memory?.percent ?? defaults.memory.percent,
    warningMinutes: override.memory?.warningMinutes ?? defaults.memory.warningMinutes,
    warningWindowMinutes:
      override.memory?.warningWindowMinutes ?? defaults.memory.warningWindowMinutes,
  };
  const process = {
    cores: override.process?.cores ?? defaults.process.cores,
    noteMinutes: override.process?.noteMinutes ?? defaults.process.noteMinutes,
    noteWindowMinutes: override.process?.noteWindowMinutes ?? defaults.process.noteWindowMinutes,
    warningMinutes: override.process?.warningMinutes ?? defaults.process.warningMinutes,
    warningWindowMinutes:
      override.process?.warningWindowMinutes ?? defaults.process.warningWindowMinutes,
  };
  return {
    clock: mergeBands(defaults.clock, override.clock),
    cpu,
    disk: mergeBands(defaults.disk, override.disk),
    memory,
    process,
    updates: {
      rebootWarningDays: override.updates?.rebootWarningDays ?? defaults.updates.rebootWarningDays,
      securityWarningDays:
        override.updates?.securityWarningDays ?? defaults.updates.securityWarningDays,
    },
  };
};

// The limits a `[conditions]` section gives the fleet and each System with a
// table of its own. One that does not hold together throws an error with every
// problem. A fleet default that conflicts with itself stands alone, since each
// System inherits the conflict.
export const parseConditionLimits = (value: unknown) => {
  const parsed = parseConditionSection(value);
  const defaults = mergeLimits(BUILTIN_LIMITS, parsed);
  refuseInvalid(problemsIn(defaults, null, 'conditions'));
  const systems = new Map(
    Object.entries(parsed.systems ?? {}).map(([system, override]) => [
      system,
      mergeLimits(defaults, override),
    ]),
  );
  refuseInvalid(
    [...systems].flatMap(([system, limits]) =>
      problemsIn(limits, system, `conditions.systems.${system}`),
    ),
  );
  return { ...defaults, systems };
};

export type ConditionLimits = ReturnType<typeof parseConditionLimits>;

// What the fleet default and each System's table set, as written.
export type ConditionOverrides = {
  fleet: LimitOverrides;
  systems: ReadonlyMap<string, LimitOverrides>;
};

// Replaces the limits other readers draw from with these, which the Hub judges
// by. Beside each row go the fields set for that level itself, so a reader can
// tell a value a System inherits from one it sets. Takes the migration lock in
// `tx`, as loading prices does.
export const storeConditionLimits = async (
  tx: SQL,
  limits: ConditionLimits,
  overrides: ConditionOverrides = { fleet: {}, systems: new Map() },
): Promise<void> => {
  const { systems, ...defaults } = limits;
  const rows = [['', defaults] as const, ...systems].map(([system, effective]) => ({
    limits: effective,
    overrides: (system === '' ? overrides.fleet : overrides.systems.get(system)) ?? {},
    system,
  }));
  await tx`SELECT pg_advisory_xact_lock(hashtext(${MIGRATION_LOCK}))`;
  await tx`DELETE FROM condition_limits`;
  await tx`
    INSERT INTO condition_limits (system, limits, overrides)
    SELECT system, limits, overrides FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb)
      AS loaded (system text, limits jsonb, overrides jsonb)
  `;
};
