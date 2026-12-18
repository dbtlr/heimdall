// What View runs says about one selected job: where it stands, its actual
// runs newest first, and when it is next due. A failure that a later run
// answered stays among the runs, marked as historical, so a retry never hides
// it, and a retry never moves the next deadline, which follows the schedule.

import type { JobsRow } from '../server/jobs-types.ts';
import type { JobRun } from '../server/system-detail-types.ts';
import { dueWords } from './jobs.ts';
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
// or it has never run, so its state is unknown.
export type JobOutcome = 'failed' | 'not-run' | 'overdue' | 'passed' | 'recovered';

// One actual run. `historical` marks a failure that is not the open one: a
// later run came after it, or the job is no longer failing.
export type RunLine = {
  duration: string;
  exitStatus: number;
  failed: boolean;
  historical: boolean;
  started: number;
};

export type SelectedJobView = {
  // The next scheduled time, or for an overdue job the deadline it missed.
  due: { label: 'Deadline' | 'Next due'; phrase: Phrase };
  // The runs under the newest RUNS_SHOWN, newest first.
  earlier: RunLine[];
  latest: Phrase;
  outcome: JobOutcome;
  // Every run the Hub holds for the job, newest first; undefined when the
  // System's Collector sends no run history.
  runs: RunLine[] | undefined;
  shown: RunLine[];
  // "Last N runs · Oldest first" with the strip's actual cell count;
  // undefined when the strip has no cell.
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
      const [latest, previous] = runs ?? [];
      return latest?.exitStatus === 0 && previous !== undefined && previous.exitStatus !== 0
        ? 'recovered'
        : 'passed';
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
  latest: JobRun | undefined,
  runs: readonly JobRun[] | undefined,
  now: number,
): Phrase => {
  if (outcome === 'overdue') {
    const success = (runs ?? (latest === undefined ? [] : [latest])).find(
      ({ exitStatus }) => exitStatus === 0,
    );
    return success === undefined
      ? ['No run recorded']
      : ['Last success ', whenAt(success.started, now)];
  }
  if (latest === undefined) {
    return ['No run recorded'];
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
  const lines = runs?.map((item, index): RunLine => ({
    duration: formatSpan(item.finished - item.started),
    exitStatus: item.exitStatus,
    failed: item.exitStatus !== 0,
    historical: item.exitStatus !== 0 && !(index === 0 && outcome === 'failed'),
    started: item.started,
  }));
  const cells = job.strip?.length ?? 0;
  return {
    due: {
      label: job.state === 'overdue' && job.wasDueAt !== undefined ? 'Deadline' : 'Next due',
      phrase: dueWords(job, now),
    },
    earlier: lines?.slice(RUNS_SHOWN) ?? [],
    latest: latestWords(outcome, runs?.[0] ?? job.latestRun, runs, now),
    outcome,
    runs: lines,
    shown: lines?.slice(0, RUNS_SHOWN) ?? [],
    stripLabel:
      cells === 0
        ? undefined
        : `Last ${String(cells)} ${cells === 1 ? 'run' : 'runs'} · Oldest first`,
  };
};
