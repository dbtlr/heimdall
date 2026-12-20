import { SYSTEM_NAME } from '@heimdall/schema';
import type { ConditionLevel, ConditionLimitSet } from '@heimdall/schema';
import type { SQL } from 'bun';
import { z } from 'zod';

import { describeIssue } from './config-issue.ts';
import { MIGRATION_LOCK } from './migrations.ts';
import { RAW_RETENTION_MS } from './retention.ts';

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

// Non-overlapping recovery bands make a lower level's meaning independent
// of which higher level preceded it. A note must always be able to clear.
// `top` ends the message's ordering, such as `alert <= 100`.
const validateBands = <T extends Bands>(limits: T, name: string, top: string): T => {
  const { note, warning, alert, hysteresis } = limits;
  if (note <= hysteresis || warning - note <= hysteresis || alert - warning <= hysteresis) {
    throw new Error(
      `${name}: require 0 < hysteresis < note < warning < ${top}, with each level gap greater than hysteresis.`,
    );
  }
  return limits;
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
    throw new Error(
      result.error.issues
        .map((issue) => describeIssue('conditions', issue, ({ message }) => message))
        .join('; '),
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

// One level's limits: `override` merged over `defaults`, each checked, with
// errors naming `name`.
const resolveLimits = (
  defaults: {
    clock: ClockLimits;
    cpu: typeof CPU_LIMITS;
    disk: DiskLimits;
    memory: typeof MEMORY_LIMITS;
    process: typeof PROCESS_LIMITS;
    updates: typeof UPDATE_LIMITS;
  },
  override: z.infer<typeof systemOverrides>,
  name: string,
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
  if (
    cpu.noteMinutes > cpu.noteWindowMinutes ||
    cpu.warningMinutes > cpu.warningWindowMinutes ||
    cpu.noteMinutes >= cpu.warningMinutes ||
    cpu.noteWindowMinutes > cpu.warningWindowMinutes
  ) {
    throw new Error(`${name}.cpu: durations must fit their windows and note must precede warning.`);
  }
  if (memory.warningMinutes > memory.warningWindowMinutes) {
    throw new Error(`${name}.memory: warningMinutes must fit warningWindowMinutes.`);
  }
  if (
    process.noteMinutes > process.noteWindowMinutes ||
    process.warningMinutes > process.warningWindowMinutes ||
    process.noteMinutes >= process.warningMinutes ||
    process.noteWindowMinutes > process.warningWindowMinutes
  ) {
    throw new Error(
      `${name}.process: durations must fit their windows and note must precede warning.`,
    );
  }
  return {
    clock: validateBands(mergeBands(defaults.clock, override.clock), `${name}.clock`, 'alert'),
    cpu,
    disk: validateBands(mergeBands(defaults.disk, override.disk), `${name}.disk`, 'alert <= 100'),
    memory,
    process,
    updates: {
      rebootWarningDays: override.updates?.rebootWarningDays ?? defaults.updates.rebootWarningDays,
      securityWarningDays:
        override.updates?.securityWarningDays ?? defaults.updates.securityWarningDays,
    },
  };
};

export const parseConditionLimits = (value: unknown) => {
  const parsed = parseConditionSection(value);
  const defaults = resolveLimits(BUILTIN_LIMITS, parsed, 'conditions');
  const systems = new Map(
    Object.entries(parsed.systems ?? {}).map(([system, override]) => [
      system,
      resolveLimits(defaults, override, `conditions.systems.${system}`),
    ]),
  );
  return { ...defaults, systems };
};

export type ConditionLimits = ReturnType<typeof parseConditionLimits>;

// What the fleet default and each System's table set, as written.
export type ConditionOverrides = {
  fleet: LimitOverrides;
  systems: ReadonlyMap<string, LimitOverrides>;
};

// Replaces the stored limits with these, so the dashboard draws the limits
// the Hub judges by. Beside each row go the fields its own table set, so a
// reader can tell a value a System inherits from one it sets. Takes the
// migration lock, as loading prices does.
export const storeConditionLimits = async (
  sql: SQL,
  limits: ConditionLimits,
  overrides: ConditionOverrides = { fleet: {}, systems: new Map() },
): Promise<void> => {
  const { systems, ...defaults } = limits;
  const rows = [['', defaults] as const, ...systems].map(([system, effective]) => ({
    limits: effective,
    overrides: (system === '' ? overrides.fleet : overrides.systems.get(system)) ?? {},
    system,
  }));
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${MIGRATION_LOCK}))`;
    await tx`DELETE FROM condition_limits`;
    await tx`
      INSERT INTO condition_limits (system, limits, overrides)
      SELECT system, limits, overrides FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb)
        AS loaded (system text, limits jsonb, overrides jsonb)
    `;
  });
};
