import type { PurgeRefusal, PurgeScope, SystemPurgePreview } from '@heimdall/schema';
import type { SQL } from 'bun';

import { digest } from './tokens.ts';

// What a purge of one System would delete and keep, and how the Hub later tells that
// nothing was added since (docs/architecture.md#purge-a-system).

// What a part of the history holds, as far as uploads and operators fill it: null for
// nothing, and empty for a row that only the Hub wrote. Two reviews of it are equal while
// neither adds to it, whatever a prune or a transcript delete takes and whatever the Hub
// derives.
export type PurgeMarks = Record<PurgeScope | 'settings', string | null>;

// Every Report, taken or rejected, and every transcript upload rewrites the System's
// row, so the transaction that wrote it last (`xmin`) marks them all. One transaction
// can have written many Systems, as a restore does, so the mark names its System too. A
// row of a System never seen is the Hub's own, written so that it can hold a Condition.
// Its mark is empty: there is something to delete, but nobody uploaded it. A generation's
// id is random, so the sum of the ids says which ones are held: the same files uploaded again
// after a purge are not the ones reviewed. Deleted generations keep their rows, so a
// transcript delete changes nothing here, while an upload adds length, a row, or a source.
export const readPurgeMarks = async (sql: SQL, system: string): Promise<PurgeMarks> => {
  const [row]: PurgeMarks[] = await sql`
    SELECT (SELECT CASE WHEN last_seen_at IS NULL THEN '' ELSE concat_ws(' ', name, xmin) END
            FROM systems WHERE name = ${system}) AS monitoring,
      (SELECT string_agg(concat_ws(' ', system, area, field, xmin), ',' ORDER BY area, field)
       FROM hub_settings WHERE system = ${system}) AS settings,
      (SELECT nullif(concat_ws(' ', count(*), sum(id), sum(held),
         (SELECT count(*) FROM transcript_source_harnesses WHERE system = ${system})), '0 0')
       FROM transcript_generations WHERE system = ${system}) AS transcripts
  `;
  if (row === undefined) {
    throw new Error('The Hub could not read what the System holds.');
  }
  return row;
};

// Whether there is anything in `scope` to delete.
export const holdsAny = (
  { monitoring, settings, transcripts }: PurgeMarks,
  scope: readonly PurgeScope[],
): boolean =>
  scope.some((part) =>
    part === 'monitoring' ? monitoring !== null || settings !== null : transcripts !== null,
  );

const hashOf = (parts: readonly (string | null)[]) =>
  digest(JSON.stringify(parts)).toString('hex').slice(0, 24);

// The marks as the confirmation of a preview sends them back, one part for each scope.
export const reviewOf = ({ monitoring, settings, transcripts }: PurgeMarks): string =>
  `${hashOf([monitoring === '' ? null : monitoring, settings])}.${hashOf([transcripts])}`;

// Whether `review` still describes all that `scope` holds.
export const isReviewed = (
  marks: PurgeMarks,
  { review, scope }: { review: string; scope: readonly PurgeScope[] },
): boolean => {
  const [monitoring, transcripts] = review.split('.');
  const [monitoringNow, transcriptsNow] = reviewOf(marks).split('.');
  return scope.every((part) =>
    part === 'monitoring' ? monitoring === monitoringNow : transcripts === transcriptsNow,
  );
};

type CodeRow = {
  actor_id: string | null;
  actor_kind: 'cli' | 'client' | 'device' | null;
  actor_name: string | null;
  at: Date | null;
  id: string;
};

const readRefusal = async (tx: SQL, system: string, now: number): Promise<PurgeRefusal | null> => {
  const paired: unknown[] = await tx`SELECT 1 FROM paired_systems WHERE system = ${system}`;
  if (paired.length > 0) {
    return { kind: 'paired' };
  }
  const [code]: CodeRow[] = await tx`
    SELECT c.id::text, r.at, r.actor_kind, r.actor_id,
      coalesce(d.name, r.actor_name) AS actor_name
    FROM pairing_codes c
    LEFT JOIN change_records r ON r.operation = 'issue_pairing_code'
      AND r.target_name = c.system AND r.target_id = c.id::text
    LEFT JOIN approved_devices d ON r.actor_kind = 'device' AND d.id::text = r.actor_id
    WHERE c.system = ${system} AND c.expires_at > ${new Date(now)}
  `;
  if (code !== undefined) {
    const { actor_id: id, actor_kind: kind, actor_name: name, at } = code;
    return {
      issued:
        at === null || kind === null ? null : { at: at.toISOString(), by: { id, kind, name } },
      kind: 'code_waiting',
      pairingCodeId: code.id,
    };
  }
  const [running]: { at: Date; system: string }[] = await tx`
    SELECT at, target_name AS system FROM change_records
    WHERE operation = 'purge_system' AND outcome = 'unknown' ORDER BY id DESC LIMIT 1
  `;
  return running === undefined
    ? null
    : { kind: 'purge_running', startedAt: running.at.toISOString(), system: running.system };
};

type MonitoringRow = {
  conditions: number;
  first_at: Date | null;
  job_runs: number;
  kept: Partial<Record<string, number>> | null;
  last_at: Date | null;
  processes: number;
  records: number;
  service_stops: number;
};

const readMonitoring = async (tx: SQL, system: string) => {
  const [row]: MonitoringRow[] = await tx`
    SELECT
      (SELECT jsonb_object_agg(kind, rows) FROM (
         SELECT kind, sum(rows) AS rows FROM kept_vitals WHERE system = ${system} GROUP BY kind
       ) k) AS kept,
      least((SELECT min(t) FROM vitals_samples WHERE system = ${system}),
            (SELECT min(bucket) FROM vitals_rollups WHERE system = ${system})) AS first_at,
      greatest((SELECT max(t) FROM vitals_samples WHERE system = ${system}),
               (SELECT max(bucket) FROM vitals_rollups WHERE system = ${system})) AS last_at,
      (SELECT count(*)::int FROM conditions WHERE system = ${system}) AS conditions,
      (SELECT count(*)::int FROM harness_processes WHERE system = ${system}) AS processes,
      (SELECT count(*)::int FROM job_runs WHERE system = ${system}) AS job_runs,
      (SELECT count(*)::int FROM mirrored_records WHERE system = ${system}) AS records,
      (SELECT count(*)::int FROM service_stops WHERE system = ${system}) AS service_stops
  `;
  const settings: { area: string; field: string; manager: string | null; value: unknown }[] =
    await tx`
      SELECT area, field, value, manager FROM hub_settings
      WHERE system = ${system} AND (value IS NOT NULL OR manager IS NOT NULL)
      ORDER BY area, field
    `;
  const kept = (table: string) => row?.kept?.[table] ?? 0;
  return {
    conditions: row?.conditions ?? 0,
    from: row?.first_at?.toISOString() ?? null,
    harnessProcesses: row?.processes ?? 0,
    jobRuns: row?.job_runs ?? 0,
    rawVitals: {
      processReadings: kept('harness_process_samples'),
      samples: kept('vitals_samples'),
    },
    records: row?.records ?? 0,
    rollups: {
      disk: kept('disk_rollups'),
      processes: kept('harness_process_rollups'),
      vitals: kept('vitals_rollups'),
    },
    serviceStops: row?.service_stops ?? 0,
    settings: [...settings],
    to: row?.last_at?.toISOString() ?? null,
  };
};

// The transcripts, and the Sessions and list-price cost that Agents counts from them.
const readTranscripts = async (tx: SQL, system: string) => {
  const [row]: {
    bytes: number;
    cost: number;
    files: number;
    sessions: number;
    unpriced: number;
  }[] = await tx`
    SELECT f.files, f.bytes, s.sessions, s.cost, s.unpriced
    FROM (
      SELECT count(*)::int AS files, coalesce(sum(bytes), 0)::float8 AS bytes FROM (
        SELECT sum(stored_bytes) AS bytes FROM transcript_generations
        WHERE system = ${system} AND deleted_at IS NULL GROUP BY source, path
      ) files
    ) f, (
      SELECT count(*)::int AS sessions, coalesce(sum(priced_cost_usd), 0)::float8 AS cost,
        coalesce(sum(unpriced_requests), 0)::float8 AS unpriced
      FROM insight.session_totals WHERE system = ${system} AND requests > 0
    ) s
  `;
  return row === undefined || (row.files === 0 && row.sessions === 0)
    ? null
    : {
        bytes: row.bytes,
        costUsd: row.cost,
        files: row.files,
        sessions: row.sessions,
        unpricedRequests: row.unpriced,
      };
};

// What each part of `system`'s history holds at `now` (epoch milliseconds), and why a
// purge would be refused. It changes nothing.
export const previewPurge = (
  sql: SQL,
  { now, system }: { now: number; system: string },
): Promise<SystemPurgePreview> =>
  sql.begin('ISOLATION LEVEL REPEATABLE READ READ ONLY', async (tx) => {
    const marks = await readPurgeMarks(tx, system);
    return {
      at: new Date(now).toISOString(),
      monitoring: holdsAny(marks, ['monitoring']) ? await readMonitoring(tx, system) : null,
      refusal: await readRefusal(tx, system, now),
      review: reviewOf(marks),
      system,
      transcripts: await readTranscripts(tx, system),
    };
  });
