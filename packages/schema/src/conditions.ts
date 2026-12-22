import { z } from 'zod';

export const OLD_EVIDENCE_MS = 2 * 60 * 60_000;

// Keeps one wrongly future-dated sample from hiding usable current evidence.
export const FUTURE_SAMPLE_TOLERANCE_MS = 5 * 60_000;

// How long the Hub judges a System's clock offset after it records it; the
// dashboard counts the offset as current for no longer.
export const CLOCK_OFFSET_FRESH_MS = 10 * 60_000;

// What a clock skew Condition is about: '' for the System's own clock
// disagreeing with the Hub's, 'hub' for the Hub's clock being wrong, raised on
// the System that shares it.
export const CLOCK_SKEW_SUBJECTS = { hub: 'hub', own: '' } as const;

export const ConditionLevelSchema = z.enum(['note', 'warning', 'alert']);
export type ConditionLevel = z.infer<typeof ConditionLevelSchema>;

export type ConditionTransition = {
  at: number;
  backfilled: boolean;
  level: ConditionLevel;
  reason: string;
} & ({ kind: 'raised' | 'cleared' } | { kind: 'level_changed'; previousLevel: ConditionLevel });

// The limits the Hub judges a System's Conditions by now: the fleet's limits with
// that System's overrides merged in, as the Hub stores them in
// condition_limits. Percentages are 0 to 100; durations are minutes or days,
// and clock skew limits are seconds.
export type ConditionLimitSet = {
  clock: { alert: number; hysteresis: number; note: number; warning: number };
  cpu: {
    noteMinutes: number;
    noteWindowMinutes: number;
    percent: number;
    warningMinutes: number;
    warningWindowMinutes: number;
  };
  disk: { alert: number; hysteresis: number; note: number; warning: number };
  memory: { percent: number; warningMinutes: number; warningWindowMinutes: number };
  process: {
    cores: number;
    noteMinutes: number;
    noteWindowMinutes: number;
    warningMinutes: number;
    warningWindowMinutes: number;
  };
  updates: { rebootWarningDays: number; securityWarningDays: number };
};

const bands = z.strictObject({
  alert: z.number(),
  hysteresis: z.number(),
  note: z.number(),
  warning: z.number(),
});
export const ConditionLimitSetSchema = z.strictObject({
  clock: bands,
  cpu: z.strictObject({
    noteMinutes: z.number(),
    noteWindowMinutes: z.number(),
    percent: z.number(),
    warningMinutes: z.number(),
    warningWindowMinutes: z.number(),
  }),
  disk: bands,
  memory: z.strictObject({
    percent: z.number(),
    warningMinutes: z.number(),
    warningWindowMinutes: z.number(),
  }),
  process: z.strictObject({
    cores: z.number(),
    noteMinutes: z.number(),
    noteWindowMinutes: z.number(),
    warningMinutes: z.number(),
    warningWindowMinutes: z.number(),
  }),
  updates: z.strictObject({ rebootWarningDays: z.number(), securityWarningDays: z.number() }),
}) satisfies z.ZodType<ConditionLimitSet>;

// Every field of a limit set, such as `disk.alert`.
export const LIMIT_FIELDS: readonly string[] = Object.entries(
  ConditionLimitSetSchema.shape,
).flatMap(([kind, limits]) => Object.keys(limits.shape).map((name) => `${kind}.${name}`));

// One field of a limit set, which a newer Hub can have more of.
export const LimitFieldSchema = z
  .string()
  .regex(/^(?:clock|cpu|disk|memory|process|updates)\.[A-Za-z]+$/u);
