// What the Jobs page reads. Four statements over every paired System, so
// their count does not grow with Systems or jobs. History supplies at most
// STRIP_RUNS stored runs per job, which also give a selected job its runs, and
// the result of a job whose latest runs the mirror lacks. A separate lookup
// finds the earliest start in the backlog received since the job was first
// mirrored, which can move the cutoff for missed runs earlier.

import { latestScheduledTime, nextScheduledTime, SYSTEM_MAX_JOBS } from '@heimdall/schema';
import type { SQL } from 'bun';

import { homeJob, orderJobs } from '../lib/home-jobs.ts';
import { jobResult, jobWithResult } from '../lib/job-result.ts';
import { DEFAULT_GRACE_MINUTES, jobStrip, STRIP_RUNS } from '../lib/jobs.ts';
import { inSnapshot } from './fleet-overview.ts';
import { field, scheduleOf, text, toRun } from './hub-rows.ts';
import type { RunRow } from './hub-rows.ts';
import type { JobEvidence, JobSelection, Jobs, JobsRow, JobsSelection } from './jobs-types.ts';
import { settleAll } from './snapshot.ts';
import { pairedJobs, readStoredResults } from './stored-results.ts';
import type { JobRun } from './system-detail-types.ts';

const DAY_MS = 86_400_000;

// How long the Hub keeps every run of a job; past it, only the job's latest
// STRIP_RUNS stay. The Collector keeps the same 90 days and sends them all, so
// the history holds every run of these days, and none from before it says
// anything about them.
const HISTORY_MS = 90 * DAY_MS;

type JobRow = {
  first_mirrored_at: Date | null;
  oldest_backlog_run: Date | null;
  latest_run: RunRow['latest_run'] | null;
  latest_success: RunRow['latest_run'] | null;
  name: string;
  record: unknown;
  runs_sent: boolean;
  sends_history: boolean | null;
  system: string;
  time_zone: string | null;
};

type OpenRow = {
  id: string;
  latest_reason: string;
  kind: string;
  raised_at: Date;
  subject: string;
  system: string;
};

type StoredRunRow = {
  exit_status: number;
  finished_at: Date;
  job: string;
  started_at: Date;
  system: string;
};

const keyOf = (system: string, job: string) => JSON.stringify([system, job]);

// The page covers paired Systems. A named System keeps its jobs after unpairing.
//
// sends_history is true when the Hub's run history holds any run of the
// System, of a job it still records or not. It is probed once per System: the
// materialized CTE runs the probe before the join with the jobs, whatever the
// planner knows of the tables, and the ORDER BY holds it to the primary key,
// since a bare EXISTS or LIMIT 1 may scan all of job_runs.
const readJobRows = (sql: SQL, system?: string): Promise<JobRow[]> => sql`
  WITH s AS MATERIALIZED (
    SELECT y.name, y.time_zone, h.sends_history
    FROM systems y
    LEFT JOIN LATERAL (
      SELECT true AS sends_history FROM job_runs
      WHERE system = y.name
      ORDER BY system, job, started_at
      LIMIT 1
    ) h ON true
    WHERE y.name = coalesce(${system ?? null}::text, y.name)
  )
  SELECT r.system, r.name, r.record, u.latest_run, u.latest_success, s.time_zone,
    s.sends_history, rs.system IS NOT NULL AS runs_sent,
    f.first_mirrored_at,
    (
      SELECT min(j.started_at) FILTER (WHERE j.received_at >= f.first_mirrored_at)
      FROM job_runs j
      WHERE j.system = r.system AND j.job = r.name AND j.started_at < f.first_mirrored_at
    ) AS oldest_backlog_run
  FROM mirrored_records r
  LEFT JOIN paired_systems p ON p.system = r.system
  LEFT JOIN mirrored_runs u ON u.system = r.system AND u.job = r.name
  LEFT JOIN run_sets rs ON rs.system = r.system
  LEFT JOIN s ON s.name = r.system
  LEFT JOIN records_first_mirrored f
    ON f.system = r.system AND f.kind = 'job' AND f.name = r.name
  WHERE r.kind = 'job'
    AND r.system = coalesce(${system ?? null}::text, p.system)
`;

const readOpenJobConditions = (sql: SQL, system?: string): Promise<OpenRow[]> => sql`
  SELECT c.system, c.subject, c.kind, c.raised_at, c.id, c.latest_reason
  FROM conditions c
  LEFT JOIN paired_systems p ON p.system = c.system
  WHERE c.kind IN ('job_failing', 'job_overdue') AND c.cleared_at IS NULL
    AND c.system = coalesce(${system ?? null}::text, p.system)
`;

// Take just the keys first. Asking for the results inside the LIMIT can
// make PostgreSQL walk the fleet's time index backwards for each job, even
// for a monthly job whose 14th run is over a year old.
const readStoredRuns = (sql: SQL, system?: string): Promise<StoredRunRow[]> => sql`
  SELECT j.system, j.job, r.started_at, r.finished_at, r.exit_status
  FROM (
    SELECT m.system, m.name AS job
    FROM mirrored_records m
    LEFT JOIN paired_systems p ON p.system = m.system
    WHERE m.kind = 'job'
      AND m.system = coalesce(${system ?? null}::text, p.system)
  ) j
  CROSS JOIN LATERAL (
    SELECT started_at
    FROM job_runs
    WHERE system = j.system AND job = j.job
    ORDER BY started_at DESC
    LIMIT ${STRIP_RUNS}
  ) recent
  JOIN job_runs r ON r.system = j.system AND r.job = j.job AND r.started_at = recent.started_at
`;

const toStoredRun = (row: StoredRunRow): JobRun => ({
  exitStatus: row.exit_status,
  finished: row.finished_at.getTime(),
  started: row.started_at.getTime(),
});

// The earliest time a job's strip can call a scheduled time missed: no earlier
// than the job existed, and no earlier than the history speaks for. The
// history speaks for every scheduled time since its oldest run when it holds
// STRIP_RUNS of them, since it keeps all later runs; with fewer, it speaks for
// the 90 days a Collector sends and no further back, even when it holds an
// older run: a Collector keeps a job's latest success past its 90 days, but
// pruned the runs around it unsent.
const missedSince = ({
  existed,
  history,
  now,
}: {
  existed: number;
  history: readonly JobRun[];
  now: number;
}): number => {
  const starts = history.map(({ started }) => started);
  const held = history.length >= STRIP_RUNS ? Math.min(...starts) : now - HISTORY_MS;
  return Math.max(existed, held);
};

// A job's runs, newest first: the stored history, with the latest run the Hub
// mirrors added when the history does not hold it yet. A run is the same run
// as a stored one when it started at the same time.
const runsOf = (latestRun: JobRun | undefined, history: readonly JobRun[]): JobRun[] =>
  latestRun === undefined || history.some(({ started }) => started === latestRun.started)
    ? [...history]
    : [latestRun, ...history].toSorted((a, b) => b.started - a.started);

// Order by state and latest run before computing schedules and strips, so
// jobs left out by the cap never need a calendar search.
const jobState = (row: JobRow, opened: ReadonlyMap<string, OpenRow>) => {
  const latestRun = row.latest_run === null ? undefined : toRun(row.latest_run);
  const overdueSince = opened
    .get(`${keyOf(row.system, row.name)}/job_overdue`)
    ?.raised_at.getTime();
  const home = homeJob({
    dueAt: undefined,
    failing: opened.has(`${keyOf(row.system, row.name)}/job_failing`),
    latestRun,
    name: row.name,
    overdueSince,
    system: row.system,
  });
  return { ...home, latestRun, overdueSince, row };
};

// The job by its evidence. Its latest run and state come from the latest run
// the Hub mirrors and the job Conditions, as in the Hub's judgment; the history lists the earlier runs, with the latest run added when
// the history does not hold it yet. A System with no run in the Hub's run
// history has no strip, since its earlier runs are unknown, not missed.
const jobRow = (
  { latestRun, overdueSince, row, ...home }: ReturnType<typeof jobState>,
  {
    history,
    now,
    sendsHistory,
  }: { history: readonly JobRun[]; now: number; sendsHistory: boolean },
): JobEvidence => {
  const schedule = scheduleOf(field(row.record, 'schedule'));
  const graceMinutes = field(row.record, 'graceMinutes');
  const grace = typeof graceMinutes === 'number' ? graceMinutes : DEFAULT_GRACE_MINUTES;
  const graceMs = grace * 60_000;
  const timeZone = row.time_zone;
  const timed = <T>(find: (zone: string) => T | undefined) => {
    if (timeZone === null) {
      return undefined;
    }
    try {
      return find(timeZone);
    } catch {
      // A zone this runtime does not know.
      return undefined;
    }
  };
  // The job existed from when the Hub first mirrored it, or from any run the
  // Hub received since then, such as the Collector's first backlog, which can
  // span several Reports. With no first-mirrored row it existed from the
  // history's reach, HISTORY_MS ago, or from an earlier run the strip holds,
  // as before this rule. A run the Hub stored before a record was forgotten
  // and recorded again (a Report left it out, a later one listed it, and
  // `forget` kept its runs) does not count: the gap is not the job's missed
  // times. Two limits are known. (a) When a forget and the re-record both
  // happen before the Hub sees a Report without the record (inside one Report
  // window, or while the Collector cannot reach the Hub), the Hub never resets
  // the mirror start, and the gap still counts as missed. (b) Runs the Hub
  // received before it first mirrored the job's record (for example while the
  // records section was over budget) do not lower the floor, so a miss among
  // them is not shown.
  const earlierRuns =
    row.first_mirrored_at === null
      ? history.map(({ started }) => started)
      : [row.oldest_backlog_run?.getTime() ?? Infinity];
  const existed = Math.min(row.first_mirrored_at?.getTime() ?? now - HISTORY_MS, ...earlierRuns);
  const runs = runsOf(latestRun, history);
  return {
    ...home,
    graceMinutes: grace,
    latestRun,
    nextDue: timed((zone) => nextScheduledTime({ after: now, schedule, timeZone: zone })),
    schedule,
    scheduler: text(field(row.record, 'scheduler')) ?? '',
    strip: sendsHistory
      ? jobStrip({
          graceMs,
          notBefore: missedSince({ existed, history, now }),
          now,
          runs,
          schedule,
          timeZone,
        })
      : undefined,
    timeZone,
    // The Hub is overdue for a time its grace has passed since; on the wall
    // clock that is the latest at least the grace ago, which for a System that
    // slept can be later than the time the Hub names.
    wasDueAt:
      overdueSince === undefined
        ? undefined
        : timed((zone) =>
            latestScheduledTime({
              atOrBefore: now - graceMs,
              notBefore: existed,
              schedule,
              timeZone: zone,
            }),
          ),
  };
};

// Selection and the MCP answer use the same history as the strip.
export const readJobEvidence = async (
  sql: SQL,
  now: number,
  scope?: { system: string; job?: string | undefined },
) => {
  const [rows, open, stored] = await settleAll([
    readJobRows(sql, scope?.system),
    readOpenJobConditions(sql, scope?.system),
    readStoredRuns(sql, scope?.system),
  ]);
  const opened = new Map(open.map((row) => [`${keyOf(row.system, row.subject)}/${row.kind}`, row]));
  const historyOf = new Map<string, JobRun[]>();
  for (const row of stored) {
    const key = keyOf(row.system, row.job);
    historyOf.set(key, [...(historyOf.get(key) ?? []), toStoredRun(row)]);
  }
  // A Collector sends every run it keeps, so a System with any run in the
  // Hub's run history sends the history, and its jobs without one have none to
  // send. Forgetting the job that ran does not take that back.
  const sendingHistory = new Set(
    rows.filter((row) => row.sends_history === true).map(({ system }) => system),
  );
  const historyFor = (row: Pick<JobRow, 'system' | 'name'>) =>
    (historyOf.get(keyOf(row.system, row.name)) ?? []).toSorted((a, b) => b.started - a.started);
  const ordered = orderJobs(
    rows
      .filter((row) => scope?.job === undefined || row.name === scope.job)
      .map((row) => jobState(row, opened)),
  );
  const shown = scope === undefined ? ordered : ordered.slice(0, SYSTEM_MAX_JOBS);
  const jobs = shown.map((item) =>
    jobRow(item, {
      history: historyFor(item),
      now,
      sendsHistory: sendingHistory.has(item.system),
    }),
  );
  const runsFor = (job: JobEvidence) =>
    job.strip === undefined
      ? undefined
      : runsOf(job.latestRun, historyFor(job)).slice(0, STRIP_RUNS);
  const conditionFor = (item: JobEvidence, kind: 'job_overdue' | 'job_failing') =>
    opened.get(`${keyOf(item.system, item.name)}/${kind}`);
  const rowOf = new Map(rows.map((row) => [keyOf(row.system, row.name), row]));
  const mirrorFor = (item: JobEvidence) => {
    const row = rowOf.get(keyOf(item.system, item.name));
    return {
      latestSuccess: row?.latest_success == null ? undefined : toRun(row.latest_success),
      runsSent: row?.runs_sent === true,
    };
  };
  return { conditionFor, jobs, mirrorFor, omitted: ordered.length - jobs.length, runsFor };
};

// A stored start is unique per job. Check for the mirrored start across
// *all* stored runs, even if it fell outside the strip. All the selected
// jobs with known history share one count query.
export const readRunCounts = async (sql: SQL, system: string, jobs: readonly JobEvidence[]) => {
  const known = jobs
    .filter((job) => job.strip !== undefined)
    .map((job) => ({ name: job.name, started: job.latestRun?.started }));
  const rows: { name: string; total: number }[] = await sql`
    SELECT j.name, count(r.started_at)::int +
      CASE WHEN j.started IS NOT NULL AND count(r.started_at) FILTER (
        WHERE r.started_at = to_timestamp(j.started::float8 / 1000)
      ) = 0 THEN 1 ELSE 0 END AS total
    FROM jsonb_to_recordset(${JSON.stringify(known)}::text::jsonb) j(name text, started bigint)
    LEFT JOIN job_runs r ON r.system = ${system} AND r.job = j.name
    GROUP BY j.name, j.started
  `;
  return new Map(rows.map(({ name, total }) => [name, total]));
};

// Every job a paired System's provisioner recorded, failing first, then
// overdue, then by latest run, at `now`, with the selected job's runs when
// the page selects one. Selecting adds no statement.
const readJobsSnapshot = async (
  sql: SQL,
  { now, selection }: { now: number; selection?: JobSelection | undefined },
): Promise<Jobs> => {
  const [{ conditionFor, jobs: evidence, mirrorFor, runsFor }, storedOf] = await settleAll([
    readJobEvidence(sql, now),
    readStoredResults(sql, pairedJobs(sql)),
  ]);
  const jobs = orderJobs(
    evidence.map((job): JobsRow => {
      const { latestSuccess, runsSent } = mirrorFor(job);
      const failing = conditionFor(job, 'job_failing') !== undefined;
      const result = jobResult({
        failing,
        mirrored: { latestRun: job.latestRun, latestSuccess },
        runsSent,
        stored: storedOf(job.system, job.name),
      });
      const facts = {
        dueAt: undefined,
        failing,
        name: job.name,
        overdueSince: conditionFor(job, 'job_overdue')?.raised_at.getTime(),
        system: job.system,
      };
      return { ...job, ...jobWithResult(facts, result), ...result };
    }),
  );
  if (selection === undefined) {
    return { jobs, now };
  }
  const selected = evidence.find(
    ({ name, system }) => system === selection.system && name === selection.job,
  );
  const found: JobsSelection =
    selected === undefined
      ? { ...selection, found: false }
      : { ...selection, found: true, runs: runsFor(selected) };
  return { jobs, now, selection: found };
};

// One snapshot, so a run stored between the reads cannot leave a job's state
// disagreeing with its strip.
export const readJobs = inSnapshot(readJobsSnapshot);
