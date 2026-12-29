// What every page says of a job's latest run and last success. The Hub mirrors
// a job's latest run and success from the newest Report, and keeps a history of
// runs beside them. The history can hold a newer run than the mirror: a Report
// whose runs are too large to send leaves the mirror without them, one whose
// runs cannot be read leaves it with older ones, one sent before the held one by
// its System's clock has its latest runs refused, and a job forgotten and
// recorded again has none in it until it next runs.

import type { HomeJob, JobState } from '../server/home-types.ts';
import type { JobRun } from '../server/system-detail-types.ts';
import { homeJob } from './home-jobs.ts';

// The runs one side holds for a job.
export type HeldRuns = { latestRun: JobRun | undefined; latestSuccess: JobRun | undefined };

// The history's side. `successFailed` is whether it holds the mirrored success
// as a failure, recorded again since under the same start.
export type StoredRuns = HeldRuns & { successFailed?: boolean };

// A job's latest run as a page names it. `fromHistory` marks the newest run in
// the history, newer than any the mirror holds: it can be older than the job's
// real latest run. Undefined means that the job has not run, and
// `unavailable` that the Hub cannot say which run was its latest.
export type LatestRun = (JobRun & { fromHistory?: true }) | 'unavailable' | undefined;

// A job's latest success: undefined when it never succeeded, `unavailable` when
// the Hub cannot say.
export type LastSuccess = JobRun | 'unavailable' | undefined;

export type JobResult = { lastSuccess: LastSuccess; latestRun: LatestRun };

// The stored run when it started after the mirrored one, or is the same run
// recorded again with another exit status: a mirror that the history stands in
// for is the older evidence.
const newerStored = (mirrored: JobRun | undefined, stored: JobRun | undefined) =>
  stored !== undefined &&
  (mirrored === undefined ||
    stored.started > mirrored.started ||
    (stored.started === mirrored.started && stored.exitStatus !== mirrored.exitStatus))
    ? stored
    : undefined;

const latestRunOf = (
  failing: boolean,
  mirrored: HeldRuns,
  stored: HeldRuns | undefined,
): LatestRun => {
  const run = newerStored(mirrored.latestRun, stored?.latestRun);
  if (run !== undefined) {
    // A stored run that passed is not the one that failed.
    return failing && run.exitStatus === 0 ? 'unavailable' : { ...run, fromHistory: true };
  }
  // A failing job did run.
  return mirrored.latestRun ?? (failing || stored !== undefined ? 'unavailable' : undefined);
};

// The one rule for a job's result. `failing` is whether Job failing is open.
// `stored` holds the job's newest runs in the history, less one that the mirror
// outdates, and is given only when the mirror cannot speak for the job (see
// readStoredResults); without it, a run the mirror lacks is a run the Hub never
// had. `runsSent` is whether the System has ever sent its latest runs.
export const jobResult = ({
  failing,
  mirrored,
  runsSent,
  stored,
}: {
  failing: boolean;
  mirrored: HeldRuns;
  runsSent: boolean;
  stored: StoredRuns | undefined;
}): JobResult => {
  const kept =
    mirrored.latestSuccess ??
    (mirrored.latestRun?.exitStatus === 0 ? mirrored.latestRun : undefined);
  const passed = stored?.successFailed === true ? undefined : kept;
  return {
    lastSuccess:
      newerStored(passed, stored?.latestSuccess) ??
      passed ??
      (runsSent && stored === undefined ? undefined : 'unavailable'),
    latestRun: latestRunOf(failing, mirrored, stored),
  };
};

// The run a page can name, if any.
export const namedRun = (latestRun: LatestRun) =>
  latestRun === 'unavailable' ? undefined : latestRun;

// How a job stands by its result and its open Conditions. A run from the history
// dates the job and can show that it passed, but only a Condition or a mirrored
// run makes a job failing. So the state starts from the Conditions alone when
// the mirror's run is not the one named, and a job whose newest stored run
// failed with no Condition open, or whose latest run is unavailable, is
// `unknown`.
export const jobWithResult = (
  facts: Omit<Parameters<typeof homeJob>[0], 'latestRun'>,
  { latestRun }: Pick<JobResult, 'latestRun'>,
): HomeJob => {
  if (latestRun === undefined || (latestRun !== 'unavailable' && latestRun.fromHistory !== true)) {
    return homeJob({ ...facts, latestRun });
  }
  const job = homeJob({ ...facts, latestRun: undefined });
  const run = namedRun(latestRun);
  const lastRunAt = run?.finished;
  if (job.state === 'overdue') {
    return { ...job, lastRunAt };
  }
  const state: JobState = run?.exitStatus === 0 ? 'ok' : 'unknown';
  return {
    ...job,
    at: lastRunAt,
    lastRunAt,
    state: job.state === 'failing' ? 'failing' : state,
  };
};
