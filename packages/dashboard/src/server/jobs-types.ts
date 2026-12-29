// What the Jobs page reads: every job a paired System's provisioner recorded,
// with its state, its latest run, and its last runs. Times are epoch
// milliseconds.

import { SYSTEM_NAME } from '@heimdall/schema';

import type { LastSuccess, LatestRun } from '../lib/job-result.ts';
import type { StripCell } from '../lib/jobs.ts';
import type { HomeJob, MirroredJobState } from './home-types.ts';
import type { JobRun, ScheduleEntry } from './system-detail-types.ts';

// A job as Home states it (`state`, and `at` when that began), with what the
// page adds.
export type JobsRow = HomeJob & {
  // The awake time the Hub waits after a scheduled time for a run before it
  // raises Job overdue.
  graceMinutes: number;
  lastSuccess: LastSuccess;
  latestRun: LatestRun;
  // The job's next scheduled time, undefined when its System's time zone is
  // unknown or the schedule names no time.
  nextDue: number | undefined;
  schedule: ScheduleEntry[];
  scheduler: string;
  // The last runs with the scheduled times no run answered, oldest first;
  // undefined when the Hub's run history holds no run of the System, of a job
  // it still records or not, as for a Collector that sends no run history, so
  // its runs are unknown rather than missed.
  strip: StripCell[] | undefined;
  // The System's zone, which the schedule's times are in; null when unknown.
  timeZone: string | null;
  // For an overdue job, the latest scheduled time its grace has passed since.
  wasDueAt: number | undefined;
};

// A job by the runs the Hub mirrors and its open Conditions alone, as the MCP
// answers give it, before the run history completes its result.
export type JobEvidence = Omit<JobsRow, 'lastSuccess' | 'latestRun' | 'state'> & {
  latestRun: JobRun | undefined;
  state: MirroredJobState;
};

// One job on one System, which the page selects as `/jobs?system=…&job=…`;
// job names repeat across Systems, so the name alone selects nothing.
export type JobSelection = { job: string; system: string };

// The selected job's actual runs, newest first and at most STRIP_RUNS, each
// with its exit status and finish: never a scheduled time no run answered,
// which only the strip shows. `runs` is undefined when the System sends no run
// history, as for the strip, and empty when it does and the job has not run.
// `found` is false when the selected System is not paired or records no job of
// that name, even when another System records one.
export type JobsSelection = JobSelection &
  ({ found: false } | { found: true; runs: JobRun[] | undefined });

// Every job, and the selected one's runs when the page selects one.
export type Jobs = { jobs: JobsRow[]; now: number; selection?: JobsSelection };

// A value that can name a job: well-formed text of up to 256 characters with
// no control characters, which admits every name a provisioner can record.
const isJobName = (name: unknown): name is string =>
  typeof name === 'string' && name.length <= 256 && /^\P{Cc}+$/u.test(name) && name.isWellFormed();

// The router parses search values as JSON, so a hand-typed `?job=2024` arrives
// as a number. A whole number reads back as the name it was typed as; other
// numbers, such as 1.5 from `1.50`, cannot, and select nothing.
const asName = (value: unknown): unknown =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? String(value) : value;

// The Jobs page's address: a selection when both keys name one, and the whole
// list, with nothing selected, for anything else.
export const jobsSearch = (search: { job?: unknown; system?: unknown }): Partial<JobSelection> => {
  const job = asName(search.job);
  const system = asName(search.system);
  return typeof system === 'string' && SYSTEM_NAME.test(system) && isJobName(job)
    ? { job, system }
    : {};
};
