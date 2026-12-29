// What View runs says about one selected job: where it stands, its actual
// runs newest first, and when it is next due. Every failure other than the
// open one, the latest run of a failing job, stays among the runs marked as
// historical, so a retry never hides it, and a retry never moves the next
// deadline, which follows the schedule.

import type { JobsRow } from '../server/jobs-types.ts';
import type { JobRun } from '../server/system-detail-types.ts';
import { namedRun } from './job-result.ts';
import { dueWords, stripCounts } from './jobs.ts';
import { whenAt } from './phrase.ts';
import type { Phrase } from './phrase.ts';
import { formatSpan } from './time.ts';

// The props of a router link to View runs: Jobs with one job on one System
// selected, since job names repeat across Systems.
export const jobRunsLink = ({ name, system }: { name: string; system: string }) => ({
  search: { job: name, system },
  to: '/jobs' as const,
});

// How many runs show before "Show N earlier runs".
export const RUNS_SHOWN = 3;

// Where the selected job stands: its latest run failed or Job failing is
// open; Job overdue is open; it passed; it passed right after a failed run;
// or it has never run, so its state is unknown. When no Condition is open and
// the Hub lacks its latest run, only an earlier run that failed is known, or
// the latest run is unavailable.
export type JobOutcome =
  | 'failed'
  | 'failed-earlier'
  | 'not-run'
  | 'overdue'
  | 'passed'
  | 'recovered'
  | 'unavailable';

// One actual run. `historical` marks any failure other than the open one, the
// latest run of a failing job: an earlier run, or any run once the job is no
// longer failing.
export type RunLine = {
  duration: string;
  exitStatus: number;
  failed: boolean;
  historical: boolean;
  started: number;
};

export type SelectedJobView = {
  // The next scheduled time, or while Job overdue is open the deadline it missed.
  due: { label: 'Deadline' | 'Next due'; phrase: Phrase };
  // The runs under the newest RUNS_SHOWN, newest first.
  earlier: RunLine[];
  latest: Phrase;
  outcome: JobOutcome;
  // Every run the Hub holds for the job, newest first; undefined when the
  // System's Collector sends no run history.
  runs: RunLine[] | undefined;
  shown: RunLine[];
  // "Last N runs · N missed · Oldest first", counting only actual runs as
  // runs; undefined when the strip has no cell.
  stripLabel: string | undefined;
};

const outcomeOf = (job: JobsRow, runs: readonly JobRun[] | undefined): JobOutcome => {
  switch (job.state) {
    case 'failing': {
      return 'failed';
    }
    case 'overdue': {
      return 'overdue';
    }
    case 'due': {
      return 'not-run';
    }
    case 'ok': {
      const latest = namedRun(job.latestRun);
      const previous = runs?.find(
        ({ started }) => latest !== undefined && started < latest.started,
      );
      return previous !== undefined && previous.exitStatus !== 0 ? 'recovered' : 'passed';
    }
    case 'unknown': {
      return namedRun(job.latestRun) === undefined ? 'unavailable' : 'failed-earlier';
    }
    default: {
      const _exhaustive: never = job.state;
      return _exhaustive;
    }
  }
};

// "Failed 13:30 · 12 s · Exit 1"; a recovery adds "Previous run failed".
// An overdue job states its deadline elsewhere, so here it names its last
// success, or that no run is recorded, as the design contract asks.
const latestWords = (
  outcome: JobOutcome,
  { lastSuccess, latestRun }: Pick<JobsRow, 'lastSuccess' | 'latestRun'>,
  now: number,
): Phrase => {
  if (outcome === 'overdue') {
    if (lastSuccess === undefined) {
      return ['No run recorded'];
    }
    return lastSuccess === 'unavailable'
      ? ['Last success unavailable']
      : ['Last success ', whenAt(lastSuccess.started, now)];
  }
  const latest = namedRun(latestRun);
  if (latest === undefined) {
    return [latestRun === undefined ? 'No run recorded' : 'Unavailable'];
  }
  return [
    latest.exitStatus === 0 ? 'Passed ' : 'Failed ',
    whenAt(latest.started, now),
    ` · ${formatSpan(latest.finished - latest.started)} · Exit ${String(latest.exitStatus)}`,
    ...(outcome === 'recovered' ? [' · Previous run failed'] : []),
  ];
};

// The selected job at `now`, given its runs newest first as the Jobs read
// returns them: undefined when its System sends no run history.
export const selectedJobView = (
  job: JobsRow,
  runs: readonly JobRun[] | undefined,
  now: number,
): SelectedJobView => {
  const outcome = outcomeOf(job, runs);
  const latest = namedRun(job.latestRun);
  const lines = runs?.map((item): RunLine => ({
    duration: formatSpan(item.finished - item.started),
    exitStatus: item.exitStatus,
    failed: item.exitStatus !== 0,
    historical:
      item.exitStatus !== 0 && !(outcome === 'failed' && item.started === latest?.started),
    started: item.started,
  }));
  const cells = job.strip ?? [];
  return {
    due: {
      label: job.wasDueAt === undefined ? 'Next due' : 'Deadline',
      phrase: dueWords(job, now),
    },
    earlier: lines?.slice(RUNS_SHOWN) ?? [],
    latest: latestWords(outcome, job, now),
    outcome,
    runs: lines,
    shown: lines?.slice(0, RUNS_SHOWN) ?? [],
    stripLabel:
      cells.length === 0 ? undefined : [...stripCounts(cells), 'Oldest first'].join(' · '),
  };
};
