import { PURGE_SCOPES } from '@heimdall/schema';
import type { PurgeScope } from '@heimdall/schema';
import type { SQL } from 'bun';

import { DELIVERY_LOCK } from './delivery.ts';
import { holdUnpaired } from './pairing.ts';
import { holdProjection, holdSpawningLinks } from './projection.ts';
import { holdsAny, isReviewed, readPurgeMarks } from './purge-preview.ts';
import type { PurgeMarks } from './purge-preview.ts';
import { refreshStatistics } from './statistics.ts';
import { holdEveryArea, purgeSystemSettings } from './stored-settings.ts';
import type { Removed } from './transcripts.ts';
import { holdHistory } from './uploads.ts';

// Why the Hub deletes nothing of a System: it is paired; a Pairing code waits that
// could pair it; it holds something in the scope that was not there when the caller
// reviewed it; or it holds nothing in the scope, where `transcripts_only` says that it
// holds something in the other part.
export type PurgeRefused = 'code_waiting' | 'nothing' | 'paired' | 'stale' | 'transcripts_only';

// What one purge deletes. `review` is what its caller reviewed (purge-preview.ts), if
// it has to have.
export type SystemPurge = {
  review?: string | undefined;
  scope: readonly PurgeScope[];
  system: string;
};

// A purge of years of Vitals can outlast the usual statement timeout.
const PURGE_TIMEOUT = '10min';

// How long a Service purge waits on each of its steps: a delivery pass, or a
// statistics refresh queued behind another purge or a VACUUM.
const SERVICE_PURGE_TIMEOUT = '2min';

// What a System's Reports left, children before the rows they reference and
// the System's row last. Vitals go before Harness process readings, the order
// the Vitals prune deletes them in, so the two cannot deadlock. Each statement
// takes the System's name as $1.
const HISTORY = [
  'DELETE FROM condition_transitions WHERE condition IN (SELECT id FROM conditions WHERE system = $1)',
  'DELETE FROM load_episode_samples WHERE condition IN (SELECT id FROM conditions WHERE system = $1)',
  'DELETE FROM conditions WHERE system = $1',
  'DELETE FROM deliveries WHERE system = $1',
  'DELETE FROM load_evaluations WHERE system = $1',
  'DELETE FROM hot_process_evaluations WHERE system = $1',
  'DELETE FROM vitals_samples WHERE system = $1',
  'DELETE FROM vitals_rollups WHERE system = $1',
  'DELETE FROM disk_rollups WHERE system = $1',
  'DELETE FROM harness_process_samples WHERE process IN (SELECT id FROM harness_processes WHERE system = $1)',
  'DELETE FROM harness_process_rollups WHERE process IN (SELECT id FROM harness_processes WHERE system = $1)',
  'DELETE FROM harness_processes WHERE system = $1',
  'DELETE FROM harness_installs WHERE system = $1',
  'DELETE FROM record_sets WHERE system = $1',
  'DELETE FROM mirrored_records WHERE system = $1',
  'DELETE FROM records_first_mirrored WHERE system = $1',
  'DELETE FROM run_sets WHERE system = $1',
  'DELETE FROM mirrored_runs WHERE system = $1',
  'DELETE FROM check_sets WHERE system = $1',
  'DELETE FROM service_stops WHERE system = $1',
  'DELETE FROM job_runs WHERE system = $1',
  'DELETE FROM service_versions WHERE system = $1',
  'DELETE FROM update_managers WHERE system = $1',
  'DELETE FROM update_subjects WHERE system = $1',
  'DELETE FROM reboot_observations WHERE system = $1',
  'DELETE FROM transcript_sources WHERE system = $1',
  'DELETE FROM systems WHERE name = $1',
] as const;

// A System's transcripts and every row derived from them. The
// stale marks come last, since deleting what they mark adds more. Subagents go
// before tool calls, so deleting a spawning call updates no subagent about to go.
const TRANSCRIPTS = [
  'DELETE FROM parse_progress WHERE generation IN (SELECT id FROM transcript_generations WHERE system = $1)',
  'DELETE FROM projected_holders WHERE system = $1',
  'DELETE FROM projected_requests WHERE system = $1',
  'DELETE FROM projected_subagents WHERE system = $1',
  'DELETE FROM projected_tool_calls WHERE system = $1',
  'DELETE FROM projected_sessions WHERE system = $1',
  'DELETE FROM rederiving_sessions WHERE system = $1',
  // Every stored table of a Session references its key, so they go with it.
  'DELETE FROM session_keys WHERE system = $1',
  'DELETE FROM transcript_chunks WHERE generation IN (SELECT id FROM transcript_generations WHERE system = $1)',
  'DELETE FROM transcript_generations WHERE system = $1',
  'DELETE FROM transcript_source_harnesses WHERE system = $1',
  'DELETE FROM kept_repositories WHERE system = $1',
  'DELETE FROM stale_sessions WHERE system = $1',
  'DELETE FROM stale_ranges WHERE system = $1',
] as const;

// Runs each statement with `params` in order and answers how many rows they
// deleted in all.
const deleteAll = async (tx: SQL, statements: readonly string[], params: readonly string[]) => {
  let deleted = 0;
  for (const statement of statements) {
    // oxlint-disable-next-line no-await-in-loop -- children go before their parents.
    const result = await tx.unsafe(statement, [...params]);
    deleted += result.count;
  }
  return deleted;
};

// Keeps the repository of each working directory of `system` that a Harness process
// named, before the process goes. Its Sessions, those parsed later included, take their
// project from it. A directory kept before takes the newer answer.
const keepRepositories = async (tx: SQL, system: string) => {
  await tx`
    INSERT INTO kept_repositories (system, cwd, repository)
    SELECT DISTINCT ON (md5(cwd)) system, cwd, repository FROM harness_processes
    WHERE system = ${system} AND cwd IS NOT NULL AND repository IS NOT NULL
      AND EXISTS (SELECT 1 FROM transcript_generations
                  WHERE system = ${system} AND deleted_at IS NULL)
    ORDER BY md5(cwd), started_at DESC, id DESC
    ON CONFLICT (system, md5(cwd))
      DO UPDATE SET cwd = excluded.cwd, repository = excluded.repository
  `;
};

// Why `purge` may not go ahead by what the System holds, or what that is.
export const checkHeld = async (
  tx: SQL,
  { review, scope, system }: SystemPurge,
): Promise<{ kind: PurgeRefused } | { kind: 'clear'; marks: PurgeMarks }> => {
  const marks = await readPurgeMarks(tx, system);
  if (!holdsAny(marks, scope)) {
    return { kind: holdsAny(marks, PURGE_SCOPES) ? 'transcripts_only' : 'nothing' };
  }
  return review === undefined || isReviewed(marks, { review, scope })
    ? { kind: 'clear', marks }
    : { kind: 'stale' };
};

// Why a purge that had deleted something rolled back.
export class PurgeRolledBackError extends Error {
  override readonly name = 'PurgeRolledBackError';
  readonly why: PurgeRefused | { denied: string };

  constructor(why: PurgeRefused | { denied: string }) {
    super('The purge rolled back.');
    this.why = why;
  }
}

// Deletes what `purge` names in the transaction `tx`, or says why not. `mayStill`
// answers why its caller may not purge any more. It throws `PurgeRolledBackError` if
// that or a setting of the System's own changed while it deleted. Transcripts it keeps
// recompute their stretches without the deleted Harness processes, as the stale marks
// their deletion adds say to.
export const deleteSystem = async (
  tx: SQL,
  purge: SystemPurge,
  {
    clock,
    mayStill,
  }: { clock: () => number; mayStill: (tx: SQL) => Promise<{ denied: string } | undefined> },
): Promise<{ kind: PurgeRefused } | { kind: 'purged'; transcripts: Removed | undefined }> => {
  const { scope, system } = purge;
  const transcripts = scope.includes('transcripts');
  await tx.unsafe(`SET LOCAL statement_timeout = '${PURGE_TIMEOUT}'`);
  // As a transcript delete does, so no projection batch stores facts of a
  // generation this deletes.
  if (transcripts) {
    await holdProjection(tx);
    await holdSpawningLinks(tx);
  }
  const held = await holdUnpaired(tx, system, clock());
  if (held !== undefined) {
    return { kind: held };
  }
  // An upload that was being stored can still bring something new, so what the System
  // holds is checked after it.
  await holdHistory(tx, system);
  const checked = await checkHeld(tx, purge);
  if (checked.kind !== 'clear') {
    return checked;
  }
  // Generation rows lock before the System's row, as uploads take them.
  const generations: { deleted_at: Date | null; stored_bytes: string }[] = await tx`
    SELECT deleted_at, stored_bytes FROM transcript_generations
    WHERE system = ${system}
    ORDER BY id
    FOR UPDATE
  `;
  await tx`SELECT 1 FROM systems WHERE name = ${system} FOR UPDATE`;
  if (scope.includes('monitoring')) {
    if (!transcripts) {
      await keepRepositories(tx, system);
    }
    // As a transcript delete does, so the history deletes that look up the
    // System's Conditions and Harness processes by subselect are planned on what
    // those two tables hold now, not on statistics from a bulk insert (HMD-296).
    await refreshStatistics(tx, ['conditions', 'harness_processes']);
    await deleteAll(tx, HISTORY, [system]);
  }
  if (transcripts) {
    // Likewise for the deletes that look up the System's generations.
    await refreshStatistics(tx, ['transcript_generations', 'transcript_chunks', 'parse_progress']);
    await deleteAll(tx, TRANSCRIPTS, [system]);
  }
  // Now and not before the deletes, so a long purge never keeps a revocation waiting.
  const denied = await mayStill(tx);
  if (denied !== undefined) {
    throw new PurgeRolledBackError(denied);
  }
  if (scope.includes('monitoring')) {
    // Last, so a long purge never keeps a change to a Hub setting waiting. The
    // settings come before the Hub's copy of them, as the Hub takes them.
    await holdEveryArea(tx);
    const { settings } = await readPurgeMarks(tx, system);
    if (settings !== checked.marks.settings) {
      throw new PurgeRolledBackError('stale');
    }
    await purgeSystemSettings(tx, system);
    await tx`DELETE FROM condition_limits WHERE system = ${system}`;
  }
  // Generations deleted before hold no transcripts to count.
  const live = generations.filter((row) => row.deleted_at === null);
  return {
    kind: 'purged',
    transcripts: transcripts
      ? {
          bytes: live.reduce((sum, row) => sum + Number(row.stored_bytes), 0),
          generations: live.length,
        }
      : undefined,
  };
};

// What `purgeService` did: refused a Service its System still records, found
// nothing of it, or purged it.
export type PurgedService = { kind: 'recorded' } | { kind: 'nothing' } | { kind: 'purged' };

// A Service's stops, installed versions, and its Service down and Service
// restarted Conditions, with their Timeline and deliveries. Each statement
// takes the System's name as $1 and the Service's as $2.
const SERVICE_HISTORY = [
  `DELETE FROM condition_transitions WHERE condition IN (
     SELECT id FROM conditions WHERE system = $1 AND kind IN ('service_down', 'service_restarted') AND subject = $2
   )`,
  `DELETE FROM conditions WHERE system = $1 AND kind IN ('service_down', 'service_restarted') AND subject = $2`,
  `DELETE FROM deliveries WHERE system = $1 AND kind IN ('service_down', 'service_restarted') AND subject = $2`,
  `DELETE FROM service_stops WHERE system = $1 AND service = $2`,
  `DELETE FROM service_versions WHERE system = $1 AND service = $2`,
] as const;

// Deletes the stops, installed versions, and Service Conditions held for
// `service` on `system`, with their transitions and deliveries, under the
// System's row lock, so it orders with Reports and Service evaluations.
// It refuses while the Hub mirrors a record of the Service; an
// unreadable service record does not hold it back, since the operator names a
// Service they know is gone. An open Service down goes too, and its delivery
// with it, so no recovered message follows. It waits out a delivery pass in
// progress, as a silence does, so the pass cannot record a delivery for a
// Condition it deletes, which nothing would close.
export const purgeService = async (
  sql: SQL,
  { service, system }: { service: string; system: string },
): Promise<PurgedService> => {
  // So the delete of Condition transitions, which looks up the Service's
  // Conditions by subselect, is planned on what the table holds now (HMD-296).
  // It runs in its own transaction before the purge's, so a refresh that waits
  // behind another purge or a VACUUM never holds the delivery lock and stalls
  // alerts, and it waits as long as the purge would, not the pool's timeout.
  await sql.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL statement_timeout = '${SERVICE_PURGE_TIMEOUT}'`);
    await refreshStatistics(tx, ['conditions']);
  });
  return sql.begin(async (tx) => {
    // A pass can outlast the pool's statement timeout. Its lock comes before
    // the System's row, which a pass's delivery insert waits on.
    await tx.unsafe(`SET LOCAL statement_timeout = '${SERVICE_PURGE_TIMEOUT}'`);
    await tx`SELECT pg_advisory_xact_lock(hashtext(${DELIVERY_LOCK}))`;
    const held: unknown[] = await tx`SELECT 1 FROM systems WHERE name = ${system} FOR UPDATE`;
    if (held.length === 0) {
      return { kind: 'nothing' };
    }
    const recorded: unknown[] = await tx`
      SELECT 1 FROM mirrored_records
      WHERE system = ${system} AND kind = 'service' AND name = ${service}
    `;
    if (recorded.length > 0) {
      return { kind: 'recorded' };
    }
    const deleted = await deleteAll(tx, SERVICE_HISTORY, [system, service]);
    return { kind: deleted === 0 ? 'nothing' : 'purged' };
  });
};
