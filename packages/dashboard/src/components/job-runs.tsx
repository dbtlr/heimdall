import { Link } from '@tanstack/react-router';

import { jobRunsLink, selectedJobView } from '../lib/job-runs.ts';
import type { JobOutcome, RunLine } from '../lib/job-runs.ts';
import { whenAt } from '../lib/phrase.ts';
import { cn } from '../lib/utils.ts';
import type { JobSelection, JobsRow } from '../server/jobs-types.ts';
import type { JobRun } from '../server/system-detail-types.ts';
import { PhraseText } from './date-time.tsx';
import { JobSchedule, Legend, Strip } from './jobs-list.tsx';
import { StatusLabel, statusInk } from './patterns/status-label.tsx';
import type { StatusMark } from './patterns/status-label.tsx';

const OUTCOME: Record<JobOutcome, { mark: StatusMark; word: string }> = {
  failed: { mark: 'alert', word: 'Failed' },
  'failed-earlier': { mark: 'unknown', word: 'Failed' },
  'not-run': { mark: 'unknown', word: 'Not run yet' },
  overdue: { mark: 'warning', word: 'Overdue' },
  passed: { mark: 'up', word: 'Passed' },
  recovered: { mark: 'cleared', word: 'Recovered' },
  unavailable: { mark: 'unknown', word: 'Unavailable' },
};

const LINK =
  'inline-flex min-h-11 items-center text-[13px] font-medium text-primary hover:underline';

// A run's outcome: the open failure, the latest run of a failing job, as the
// alert mark; any other failure as a striped mark; and a pass in plain words.
function Outcome({ line, open }: { line: RunLine; open: boolean }) {
  if (!line.failed) {
    return <span>Passed</span>;
  }
  if (open) {
    return <StatusLabel mark="alert">Failed</StatusLabel>;
  }
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className="failed-earlier-mark h-[13px] w-2 rounded-[2px]" />
      <span className={statusInk('alert')}>
        Failed<span className="sr-only">, an earlier failure</span>
      </span>
    </span>
  );
}

const runKind = ({ failed, historical }: RunLine) => {
  if (!failed) {
    return 'passed';
  }
  return historical ? 'historical-failure' : 'open-failure';
};

function RunRow({ line, now }: { line: RunLine; now: number }) {
  const open = line.failed && !line.historical;
  return (
    <li
      className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 border-t py-2 text-sm first:border-t-0"
      data-run={runKind(line)}
    >
      <span className="tabular-nums">
        <PhraseText phrase={[whenAt(line.started, now)]} />
      </span>
      <span className="inline-flex flex-wrap items-center justify-end gap-x-1 text-right tabular-nums">
        <Outcome line={line} open={open} />
        <span className="text-muted-foreground">
          · {line.duration} · Exit {String(line.exitStatus)}
        </span>
      </span>
    </li>
  );
}

// One job on one System, as View runs opens it: where it stands, its strip,
// its runs newest first with the older ones a step away, when it is next due,
// and a way to its System's records.
export function SelectedJob({
  job,
  now,
  runs,
}: {
  job: JobsRow;
  now: number;
  runs: readonly JobRun[] | undefined;
}) {
  const view = selectedJobView(job, runs, now);
  const { mark, word } = OUTCOME[view.outcome];
  return (
    <section
      aria-labelledby="selected-job"
      className="card-surface max-w-3xl rounded-xl border px-4 py-3 sm:px-5"
      data-outcome={view.outcome}
    >
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3">
        <h2
          className="rounded-sm text-base font-semibold wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-4"
          id="selected-job"
          tabIndex={-1}
        >
          {job.name}{' '}
          <span className="text-[13px] font-normal text-muted-foreground">· {job.system}</span>
        </h2>
        <StatusLabel mark={mark}>{word}</StatusLabel>
      </div>
      <JobSchedule job={job} />
      <div className="mt-3">
        {view.stripLabel !== undefined && (
          <p className="mb-1.5 text-xs text-muted-foreground">{view.stripLabel}</p>
        )}
        <Strip job={job} />
      </div>
      <dl className="mt-3 text-sm">
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 border-t">
          <dt className="text-muted-foreground">Latest run</dt>
          <dd className="text-right tabular-nums">
            <PhraseText phrase={view.latest} />
          </dd>
        </div>
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 border-t">
          <dt className="text-muted-foreground">{view.due.label}</dt>
          <dd
            className={cn(
              'text-right tabular-nums',
              view.due.label === 'Deadline' && statusInk('warning'),
            )}
          >
            <PhraseText phrase={view.due.phrase} />
          </dd>
        </div>
      </dl>
      {view.shown.length > 0 && (
        <>
          <h3 className="mt-3 text-[13px] font-normal text-muted-foreground">
            Runs · Newest first
          </h3>
          <ol>
            {view.shown.map((line) => (
              <RunRow key={line.started} line={line} now={now} />
            ))}
          </ol>
        </>
      )}
      {view.earlier.length > 0 && (
        <details className="group border-t">
          <summary
            className={cn(LINK, 'cursor-pointer list-none [&::-webkit-details-marker]:hidden')}
          >
            <span className="group-open:hidden">
              Show {String(view.earlier.length)} earlier{' '}
              {view.earlier.length === 1 ? 'run' : 'runs'}
            </span>
            <span className="hidden group-open:inline">Hide earlier runs</span>
          </summary>
          <ol>
            {view.earlier.map((line) => (
              <RunRow key={line.started} line={line} now={now} />
            ))}
          </ol>
        </details>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4 border-t">
        <Link
          className={LINK}
          params={{ name: job.system }}
          search={{ tab: 'records' }}
          to="/systems/$name"
        >
          System records ›
        </Link>
      </div>
      <Legend />
    </section>
  );
}

// A selection that names no job its System records: the System is no longer
// paired, or its provisioner removed or renamed the job. Offers the same name
// on the Systems that still record it.
export function MissingJob({
  jobs,
  selection,
}: {
  jobs: readonly JobsRow[];
  selection: JobSelection;
}) {
  const elsewhere = jobs.filter(({ name }) => name === selection.job);
  return (
    <section className="card-surface max-w-3xl rounded-xl border px-4 py-3 text-sm sm:px-5">
      <p className="py-2 wrap-anywhere">
        {selection.system} records no job named <b className="font-semibold">{selection.job}</b>.
        The job may have been removed or renamed, or the System may no longer be paired.
      </p>
      {elsewhere.length > 0 && (
        <ul className="border-t">
          {elsewhere.map((job) => (
            <li key={job.system}>
              <Link className={LINK} {...jobRunsLink(job)}>
                View runs of {job.name} on {job.system} ›
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
