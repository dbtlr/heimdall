// The history's part in a job's result (lib/job-result.ts), for the jobs whose
// latest runs the Hub's mirror cannot give.

import type { SQL } from 'bun';

import type { StoredRuns } from '../lib/job-result.ts';

type StoredResultRow = {
  job: string;
  run_exit_status: number | null;
  run_finished_at: Date | null;
  run_started_at: Date | null;
  success_failed: boolean;
  success_finished_at: Date | null;
  success_started_at: Date | null;
  system: string;
};

const runOf = (started: Date | null, finished: Date | null, exitStatus: number | null) =>
  started === null || finished === null || exitStatus === null
    ? undefined
    : { exitStatus, finished: finished.getTime(), started: started.getTime() };

// Every job a paired System's provisioner recorded, wanting its success when
// `wantsSuccess` holds of its record `r`.
export const pairedJobs = (sql: SQL, wantsSuccess: SQL.Query<unknown> = sql`true`) => sql`
  SELECT r.system, r.name AS job, ${wantsSuccess} AS wants_success
  FROM mirrored_records r
  JOIN paired_systems p ON p.system = r.system
  WHERE r.kind = 'job'
`;

// Finds the newest stored run, and the newest that succeeded, of each of
// `jobs`, a query for `system`, `job` and `wants_success`, that the mirror
// cannot speak for: the System's latest runs were over budget, this job's could
// not be read, or the history holds a newer run or success than the mirror, or
// the mirror's with another exit status that arrived after it. That is so after
// the System's clock stepped back and the Hub refused its latest runs, or after
// the job was forgotten and recorded again. A run or success that does not count
// is left out, and the answer is undefined for a job with neither.
//
// A job is matched as a range and leads the order, so only the primary key
// gives that order. With `job = …`, PostgreSQL may walk the fleet's time index
// backwards for each job. A job that never succeeded is read as far back as the
// history goes: 90 days, or its latest 14 runs. So a caller wants the success
// only of a job it states it for, and one page never looks for it twice.
export const readStoredResults = async (
  sql: SQL,
  jobs: SQL.Query<unknown>,
): Promise<(system: string, job: string) => StoredRuns | undefined> => {
  const rows: StoredResultRow[] = await sql`
    WITH mirrored AS MATERIALIZED (
      SELECT j.system, j.job, bool_or(j.wants_success) AS wants_success,
        bool_or(rs.over_budget_bytes IS NOT NULL OR rs.unreadable ? j.job) AS dropped,
        -- PostgreSQL does not read year 0000, which a Report can carry, as text.
        min(CASE WHEN u.latest_run->>'started' NOT LIKE '0000-%'
          THEN (u.latest_run->>'started')::timestamptz END) AS kept_run,
        min((u.latest_run->>'exitStatus')::integer) AS kept_exit_status,
        min(CASE WHEN u.latest_success->>'started' NOT LIKE '0000-%'
          THEN (u.latest_success->>'started')::timestamptz END) AS kept_success,
        min(rs.received_at) AS received_at
      FROM (${jobs}) j
      JOIN run_sets rs ON rs.system = j.system
      LEFT JOIN mirrored_runs u ON u.system = j.system AND u.job = j.job
      GROUP BY j.system, j.job
    )
    SELECT j.system, j.job,
      CASE WHEN history.names_run THEN run.started_at END AS run_started_at,
      CASE WHEN history.names_run THEN run.finished_at END AS run_finished_at,
      CASE WHEN history.names_run THEN run.exit_status END AS run_exit_status,
      replaced.success_failed,
      CASE WHEN history.names_success THEN success.started_at END AS success_started_at,
      CASE WHEN history.names_success THEN success.finished_at END AS success_finished_at
    FROM mirrored j
    LEFT JOIN LATERAL (
      SELECT started_at, finished_at, exit_status, received_at FROM job_runs
      WHERE system = j.system AND job >= j.job AND job <= j.job
      ORDER BY job DESC, started_at DESC
      LIMIT 1
    ) run ON true
    LEFT JOIN LATERAL (
      SELECT started_at, finished_at, received_at FROM job_runs
      WHERE j.wants_success AND system = j.system AND job >= j.job AND job <= j.job
        AND exit_status = 0
      ORDER BY job DESC, started_at DESC
      LIMIT 1
    ) success ON true
    CROSS JOIN LATERAL (
      SELECT EXISTS (
        SELECT 1 FROM job_runs
        WHERE j.wants_success AND system = j.system AND job = j.job
          AND started_at = j.kept_success AND exit_status <> 0
          AND (j.dropped OR received_at > j.received_at)
      ) AS success_failed
    ) replaced
    CROSS JOIN LATERAL (
      SELECT j.dropped OR run.started_at > coalesce(j.kept_run, '-infinity')
        OR (run.started_at = j.kept_run AND run.exit_status <> j.kept_exit_status
          AND run.received_at > j.received_at) AS names_run,
        -- With none in the mirror, a success that is not its latest run is from
        -- before the job was forgotten.
        j.dropped OR replaced.success_failed OR success.received_at >= j.received_at
        OR (j.kept_success IS NULL AND success.started_at IS DISTINCT FROM j.kept_run)
          AS names_success
    ) history
    WHERE history.names_run OR replaced.success_failed
      OR (history.names_success AND success.started_at > coalesce(j.kept_success, '-infinity'))
  `;
  const results = new Map(
    rows.map((row): [string, StoredRuns] => [
      JSON.stringify([row.system, row.job]),
      {
        latestRun: runOf(row.run_started_at, row.run_finished_at, row.run_exit_status),
        latestSuccess: runOf(row.success_started_at, row.success_finished_at, 0),
        successFailed: row.success_failed,
      },
    ]),
  );
  return (system, job) => results.get(JSON.stringify([system, job]));
};
