import {
  REPORTED_RECORD_SCHEMAS,
  REPORTED_RUN_SCHEMA,
  latestScheduledTime,
} from '@heimdall/schema';
import type { JobRecord, RunRecord, ConditionKind } from '@heimdall/schema';
import type { SQL } from 'bun';
import { z } from 'zod';

import { awakeCutoffOf } from './awake-time.ts';
import type { AwakeCutoff } from './awake-time.ts';
import { clear, evaluateEach, raise } from './conditions.ts';
import { unlessPurging } from './uploads.ts';

// How long the Hub waits after a scheduled time, in its System's awake time,
// for a successful run before it raises job overdue, unless the job's record
// sets its own grace period.
export const DEFAULT_GRACE_MINUTES = 60;

const JOB_KINDS = ['job_failing', 'job_overdue'] as const satisfies readonly ConditionKind[];

// What the Hub should do with one job Condition: raise it with a reason (or
// update the reason of the open one), clear it, or leave it as it is because
// what decides it is unknown.
type Verdict = { raise: string } | 'clear' | 'unknown';

// A job's latest run and latest success, null when it has not reported a run,
// or 'unknown' when the Hub cannot tell.
type LatestRuns = { latestRun: RunRecord; latestSuccess: RunRecord | null } | null | 'unknown';

// How long, in awake time, the Hub waits for a successful run of `record`.
const graceMsOf = (record: JobRecord) => (record.graceMinutes ?? DEFAULT_GRACE_MINUTES) * 60_000;

const failingVerdict = (runs: LatestRuns): Verdict => {
  if (runs === 'unknown') {
    return 'unknown';
  }
  if (runs === null || runs.latestRun.exitStatus === 0) {
    return 'clear';
  }
  const { exitStatus, started } = runs.latestRun;
  return { raise: `The run started ${started} exited with status ${String(exitStatus)}.` };
};

// The wall-clock minute `ms` names in `timeZone`, such as `2026-10-06 03:30`.
const wallClock = (ms: number, timeZone: string) =>
  Temporal.Instant.fromEpochMilliseconds(ms)
    .toZonedDateTimeISO(timeZone)
    .toPlainDateTime()
    .toString({ smallestUnit: 'minute' })
    .replace('T', ' ');

// Job overdue: one of the job's scheduled times, no earlier than
// when the Hub first mirrored it, passed and was followed by its grace period
// of awake time with no successful run started since.
const overdueVerdict = ({
  awakeCutoff,
  mirroredSince,
  record,
  runs,
  timeZone,
}: {
  awakeCutoff: AwakeCutoff;
  mirroredSince: number;
  record: JobRecord;
  runs: LatestRuns;
  timeZone: string | null;
}): Verdict => {
  if (runs === 'unknown' || timeZone === null) {
    return 'unknown';
  }
  const cutoff = awakeCutoff(graceMsOf(record));
  if (cutoff === undefined) {
    return 'unknown';
  }
  let scheduled: number | undefined;
  try {
    scheduled = latestScheduledTime({
      atOrBefore: cutoff,
      notBefore: mirroredSince,
      schedule: record.schedule,
      timeZone,
    });
  } catch (error) {
    // A zone this Hub's time zone database does not know.
    if (error instanceof RangeError) {
      return 'unknown';
    }
    throw error;
  }
  const success = runs?.latestSuccess;
  if (scheduled === undefined || (success && Date.parse(success.started) >= scheduled)) {
    return 'clear';
  }
  return {
    raise: `Scheduled for ${wallClock(scheduled, timeZone)} ${timeZone}; no successful run since.`,
  };
};

// A mirrored job, with when the Hub first mirrored it.
type JobRow = { first_mirrored_at: Date | null; name: string; record: unknown };
type RunRow = { job: string; latest_run: unknown; latest_success: unknown };
type SetRow = { over_budget_bytes: string | null; unreadable: unknown };

// The unreadable rows a record set or a runs section lists, as the Hub stored
// them: record references, and job names.
const UnreadableRecordsSchema = z.array(z.object({ kind: z.string(), name: z.string() }));
const UnreadableJobsSchema = z.array(z.string());

// The names of the jobs whose records a record set lists as unreadable.
const unreadableJobRecords = (unreadable: unknown) =>
  new Set(
    (UnreadableRecordsSchema.safeParse(unreadable).data ?? [])
      .filter((ref) => ref.kind === 'job')
      .map((ref) => ref.name),
  );

// Each job's latest runs as the Hub holds them for one System.
const latestRunsOf = async (tx: SQL, system: string): Promise<(job: string) => LatestRuns> => {
  const [runSet]: SetRow[] = await tx`
    SELECT over_budget_bytes, unreadable FROM run_sets WHERE system = ${system}
  `;
  // A Collector older than runs, and runs over budget, leave every job unknown.
  if (runSet === undefined || runSet.over_budget_bytes !== null) {
    return () => 'unknown';
  }
  const unreadable = new Set(UnreadableJobsSchema.safeParse(runSet.unreadable).data);
  const rows: RunRow[] = await tx`
    SELECT job, latest_run, latest_success FROM mirrored_runs WHERE system = ${system}
  `;
  const runs = new Map<string, LatestRuns>();
  for (const row of rows) {
    const latestRun = REPORTED_RUN_SCHEMA.safeParse(row.latest_run);
    const latestSuccess =
      row.latest_success === null ? null : REPORTED_RUN_SCHEMA.safeParse(row.latest_success);
    runs.set(
      row.job,
      latestRun.success && latestSuccess?.success !== false
        ? { latestRun: latestRun.data, latestSuccess: latestSuccess?.data ?? null }
        : 'unknown',
    );
  }
  return (job) => (unreadable.has(job) ? 'unknown' : (runs.get(job) ?? null));
};

// What one System's job Conditions are judged on, as read under its row lock.
export type JobConditionFacts = {
  records: readonly { name: string; record: JobRecord | undefined; mirroredSince: number | null }[];
  runs: ReadonlyMap<string, LatestRuns>;
  open: readonly string[];
  unreadable: ReadonlySet<string>;
  recordsOverBudget: boolean;
  awakeCutoff: AwakeCutoff;
  timeZone: string | null;
};

// Judges one System's job failing and job overdue. The latest run decides
// failing; a scheduled time since the job was first mirrored followed by its
// grace period of awake time without a successful run decides overdue. Unknown
// records or runs leave their Conditions as they are. Records over budget
// judge nothing. A forgotten job clears both Conditions unless its record is
// unreadable. A missing or unknown time zone leaves only overdue unknown.
export const judgeJobConditions = (facts: JobConditionFacts, now: number) => {
  if (facts.recordsOverBudget) {
    return new Map<string, Record<'job_failing' | 'job_overdue', Verdict>>();
  }
  const verdicts = new Map<string, Record<'job_failing' | 'job_overdue', Verdict>>();
  for (const { record, name, mirroredSince } of facts.records) {
    const runs = facts.runs.get(name) ?? null;
    verdicts.set(
      name,
      record !== undefined
        ? {
            job_failing: failingVerdict(runs),
            job_overdue: overdueVerdict({
              awakeCutoff: facts.awakeCutoff,
              // A record with no first time, which only a damaged table
              // holds, counts from now.
              mirroredSince: mirroredSince ?? now,
              record,
              runs,
              timeZone: facts.timeZone,
            }),
          }
        : { job_failing: 'unknown', job_overdue: 'unknown' },
    );
  }
  // A job no longer recorded clears its Conditions; one whose record the
  // Collector or the Hub cannot read is unknown.
  for (const subject of facts.open) {
    if (!verdicts.has(subject)) {
      const verdict = facts.unreadable.has(subject) ? 'unknown' : 'clear';
      verdicts.set(subject, { job_failing: verdict, job_overdue: verdict });
    }
  }

  return verdicts;
};

// Raises and clears one System's job Conditions under the System's row lock,
// so they order with its Reports, at the time `clock` reads once
// the lock is held. Nothing is judged while the System or its record set is
// missing.
const evaluateSystem = (sql: SQL, system: string, clock: () => number) =>
  unlessPurging(sql, system, async (tx) => {
    const [held]: { time_zone: string | null }[] = await tx`
      SELECT time_zone FROM systems WHERE name = ${system} FOR UPDATE
    `;
    const now = clock();
    const [recordSet]: SetRow[] = await tx`
      SELECT over_budget_bytes, unreadable FROM record_sets WHERE system = ${system}
    `;
    if (held === undefined || recordSet === undefined) {
      return;
    }
    const jobs: JobRow[] = await tx`
      SELECT m.name, m.record, f.first_mirrored_at
      FROM mirrored_records m
      LEFT JOIN records_first_mirrored f USING (system, kind, name)
      WHERE m.system = ${system} AND m.kind = 'job'
    `;
    const open: { kind: ConditionKind; subject: string }[] = await tx`
      SELECT kind, subject FROM conditions
      WHERE system = ${system} AND kind IN ${tx([...JOB_KINDS])} AND cleared_at IS NULL
    `;
    if (jobs.length === 0 && open.length === 0) {
      return;
    }
    const records = jobs.map((row) => ({
      parsed: REPORTED_RECORD_SCHEMAS.job.safeParse(row.record),
      row,
    }));
    const unreadable = unreadableJobRecords(recordSet.unreadable);
    const runsOf = await latestRunsOf(tx, system);
    const awakeCutoff = await awakeCutoffOf(tx, {
      maxGraceMs: Math.max(
        0,
        ...records.map(({ parsed }) => (parsed.success ? graceMsOf(parsed.data) : 0)),
      ),
      system,
      through: now,
    });

    const verdicts = judgeJobConditions(
      {
        awakeCutoff,
        open: open.map((row) => row.subject),
        records: records.map(({ parsed, row }) => ({
          mirroredSince: row.first_mirrored_at?.getTime() ?? null,
          name: row.name,
          record: parsed.success ? parsed.data : undefined,
        })),
        recordsOverBudget: recordSet.over_budget_bytes !== null,
        runs: new Map(jobs.map((row) => [row.name, runsOf(row.name)])),
        timeZone: held.time_zone,
        unreadable,
      },
      now,
    );

    const at = new Date(now);
    for (const [subject, byKind] of verdicts) {
      for (const kind of JOB_KINDS) {
        const verdict = byKind[kind];
        if (verdict === 'clear') {
          // oxlint-disable-next-line no-await-in-loop -- one transaction runs one statement at a time.
          await clear(tx, { kind, now: at, subject, system });
        } else if (verdict !== 'unknown') {
          // oxlint-disable-next-line no-await-in-loop -- one transaction runs one statement at a time.
          await raise(tx, { kind, now: at, reason: verdict.raise, subject, system });
        }
      }
    }
  });

// Raises and clears every System's job failing and job overdue Conditions,
// judging each at the time `clock` (epoch milliseconds) reads once it holds
// that System's lock. `serve` runs it every minute. A System that cannot be
// judged does not stop the rest; one error then names each such System and why.
export const evaluateJobConditions = async (sql: SQL, clock: () => number): Promise<void> => {
  const systems: { system: string }[] = await sql`SELECT system FROM record_sets ORDER BY system`;
  await evaluateEach(
    systems.map((row) => row.system),
    (system) => evaluateSystem(sql, system, clock),
  );
};
