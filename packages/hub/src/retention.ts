import type { RetentionField, RetentionWindows } from '@heimdall/schema';
import type { SQL } from 'bun';

import { retryOnDeadlock } from './transcripts.ts';

const DAY_MS = 86_400_000;

// One table of Vitals: the column with the time that a window is measured on, and
// which window. `isBySystem` is whether its key leads with the System, so that a batch
// of one System is a range of the key.
type VitalsTable = {
  isBySystem: boolean;
  name: keyof Pruned;
  table: string;
  time: 'bucket' | 't';
  // What `kept_vitals` counts its rows by.
  unit: '1 day' | '1 hour';
  window: RetentionField;
};

export type Pruned = {
  diskRollups: number;
  processRollups: number;
  processSamples: number;
  samples: number;
  vitalsRollups: number;
};

// What the two retention windows cover. Vitals go before Harness process readings, the
// order a System's purge deletes them in (purge.ts). The process rows stay.
export const VITALS_TABLES: readonly VitalsTable[] = [
  {
    isBySystem: true,
    name: 'samples',
    table: 'vitals_samples',
    time: 't',
    unit: '1 hour',
    window: 'rawVitalsDays',
  },
  {
    isBySystem: true,
    name: 'vitalsRollups',
    table: 'vitals_rollups',
    time: 'bucket',
    unit: '1 day',
    window: 'rollupDays',
  },
  {
    isBySystem: true,
    name: 'diskRollups',
    table: 'disk_rollups',
    time: 'bucket',
    unit: '1 day',
    window: 'rollupDays',
  },
  {
    isBySystem: false,
    name: 'processSamples',
    table: 'harness_process_samples',
    time: 't',
    unit: '1 hour',
    window: 'rawVitalsDays',
  },
  {
    isBySystem: false,
    name: 'processRollups',
    table: 'harness_process_rollups',
    time: 'bucket',
    unit: '1 day',
    window: 'rollupDays',
  },
];

// The moment a window reaches back to at `now` (epoch milliseconds).
export const cutoffAt = (now: number, days: number): Date => new Date(now - days * DAY_MS);

// Which rows of a table a prune deletes, given the parameter that holds its window's
// cutoff: those strictly older. The preview counts by it too, so the two cannot differ.
export const isPruned = ({ time }: Pick<VitalsTable, 'time'>, cutoff: string): string =>
  `${time} < ${cutoff}::timestamptz`;

// How many rows one statement deletes at most, give or take the rows of one instant, so
// that none comes near the statement timeout however much a shorter window leaves.
const PRUNE_BATCH_ROWS = 10_000;

// How long one pass goes on deleting. What is left then is for the next pass, which the
// Hub starts at once.
export const PRUNE_BUDGET_MS = 20_000;

// What one batch deleted, and the time that the next goes on after, or null after the last.
type Batch = { count: number; next: Date | null };

// Deletes the oldest pruned rows of one table after `after`, of one System where the
// table goes by System, and answers how many, and where the next batch goes on.
const deleteBatch = async (
  sql: SQL,
  { isBySystem, table, ...by }: VitalsTable,
  {
    after,
    batchRows,
    cutoff,
    system,
  }: { after: Date | null; batchRows: number; cutoff: Date; system: string },
): Promise<Batch> => {
  const { time } = by;
  const within = `${isBySystem ? 'system = $1 AND ' : '$1::text IS NOT NULL AND '}
    ${time} > coalesce($2::timestamptz, '-infinity') AND ${isPruned(by, '$3')}`;
  const attempt = () =>
    sql.begin(async (tx) => {
      const [last]: { at: Date }[] = await tx.unsafe(
        `SELECT ${time} AS at FROM ${table} WHERE ${within}
       ORDER BY ${isBySystem ? 'system, ' : ''}${time} OFFSET $4 LIMIT 1`,
        [system, after, cutoff, batchRows - 1],
      );
      const next = last?.at ?? null;
      const deleted = await tx.unsafe(
        `DELETE FROM ${table} WHERE ${within} AND ${time} <= coalesce($4::timestamptz, 'infinity')`,
        [system, after, cutoff, next],
      );
      return { count: deleted.count, next };
    });
  return retryOnDeadlock((ms) => Bun.sleep(ms), attempt);
};

// Deletes the Vitals that have outlived the windows in force at `now` (epoch
// milliseconds), in bounded batches that each commit, and answers what it deleted and
// whether that was all of it. A row exactly at its cutoff stays until a later prune.
// `windows` is read again before each batch: one that became longer meanwhile keeps what
// is left, and one that became shorter is for the next pass, so that no pass deletes
// more than the windows it began with say.
export const pruneVitals = async (
  sql: SQL,
  {
    batchRows = PRUNE_BATCH_ROWS,
    budgetMs = PRUNE_BUDGET_MS,
    elapsed = () => performance.now(),
    now,
    signal,
    windows,
  }: {
    batchRows?: number;
    budgetMs?: number;
    // A monotonic clock in milliseconds.
    elapsed?: () => number;
    now: number;
    // Ends the pass after the batch in progress.
    signal?: AbortSignal;
    windows: () => RetentionWindows;
  },
): Promise<{ finished: boolean; pruned: Pruned }> => {
  const pruned: Pruned = {
    diskRollups: 0,
    processRollups: 0,
    processSamples: 0,
    samples: 0,
    vitalsRollups: 0,
  };
  const begun = windows();
  const until = elapsed() + budgetMs;
  const systems: { name: string }[] = await sql`SELECT name FROM systems ORDER BY name`;
  const isOver = () => elapsed() >= until || signal?.aborted === true;
  for (const table of VITALS_TABLES) {
    const days = () => Math.max(begun[table.window], windows()[table.window]);
    for (const { name: system } of table.isBySystem ? systems : [{ name: '' }]) {
      let after: Date | null | undefined;
      while (after !== null) {
        if (isOver()) {
          return { finished: false, pruned };
        }
        // oxlint-disable-next-line no-await-in-loop -- one batch at a time, oldest first.
        const batch: Batch = await deleteBatch(sql, table, {
          after: after ?? null,
          batchRows,
          cutoff: cutoffAt(now, days()),
          system,
        });
        pruned[table.name] += batch.count;
        after = batch.next;
      }
    }
  }
  // The hours and days that nothing is left of.
  const oldest = cutoffAt(now, begun.rawVitalsDays);
  await sql`DELETE FROM kept_vitals WHERE rows = 0 AND since < ${oldest}`;
  return { finished: true, pruned };
};

// How long the Hub keeps a Service stop that has ended, counted from when it
// stopped.
export const SERVICE_STOP_RETENTION_DAYS = 90;

// Retention follows stopped_at, not when an ended view arrives. An ongoing
// stop stays however old it is, so a later Report can settle it.
export const pruneServiceStops = async (sql: SQL, now: number): Promise<number> => {
  const cutoff = new Date(now - SERVICE_STOP_RETENTION_DAYS * DAY_MS);
  const deleted = await sql`DELETE FROM service_stops WHERE NOT ongoing AND stopped_at < ${cutoff}`;
  return deleted.count;
};

// How long the Hub keeps a job run, counted from its `started`, unless the run
// is among its job's latest runs.
export const JOB_RUN_RETENTION_DAYS = 90;

// How many of each job's latest runs the Hub keeps however old they are, so a
// job that runs weekly or less often still shows its recent runs.
export const JOB_RUNS_KEPT_PER_JOB = 14;

// Deletes the job runs past their retention at `now` (epoch milliseconds). A
// run goes when it started more than 90 days before `now` and 14 later runs
// of its job exist. The latest runs are found through the primary key, which
// leads with System, job, and start, and the old candidates through the index
// on the start, so the cost follows the runs old enough to go.
export const pruneJobRuns = async (sql: SQL, now: number): Promise<number> => {
  const cutoff = new Date(now - JOB_RUN_RETENTION_DAYS * DAY_MS);
  const deleted = await sql`
    DELETE FROM job_runs old
    WHERE old.started_at < ${cutoff}
      AND (
        SELECT count(*) FROM (
          SELECT 1 FROM job_runs later
          WHERE later.system = old.system AND later.job = old.job AND later.started_at > old.started_at
          LIMIT ${JOB_RUNS_KEPT_PER_JOB}
        ) AS latest
      ) >= ${JOB_RUNS_KEPT_PER_JOB}
  `;
  return deleted.count;
};

// How long the Hub keeps a change record, counted from its latest attempt.
export const CHANGE_RECORD_RETENTION_DAYS = 365;

// Deletes the change records past their retention at `now` (epoch
// milliseconds), and the approval codes that expired before it.
export const pruneApprovals = (sql: SQL, now: number): Promise<{ changeRecords: number }> =>
  sql.begin(async (tx) => {
    const cutoff = new Date(now - CHANGE_RECORD_RETENTION_DAYS * DAY_MS);
    await tx`DELETE FROM approval_codes WHERE expires_at <= ${new Date(now)}`;
    const records = await tx`DELETE FROM change_records WHERE last_at < ${cutoff}`;
    return { changeRecords: records.count };
  });
