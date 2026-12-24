import type { OpenGeneration } from '@heimdall/schema';
import type { SQL } from 'bun';

import { forgetDeletedGenerations, holdProjection, holdSpawningLinks } from './projection.ts';
import { refreshStatistics } from './statistics.ts';
import { seeSystem } from './store.ts';

export type Opened = { generation: number; kind: 'opened' } | { kind: 'deleted' };

// A random generation id from 1 to 2^53 - 1, the safe integers a Collector
// reads. Ids are random rather than sequential so a database restored from a
// backup never reissues an id it issued since: a Collector still holding one
// is told the generation is unknown and opens another, where a reissued id
// would splice two files.
export const randomGenerationId = (): number => {
  const [high = 0, low = 0] = crypto.getRandomValues(new Uint32Array(2));
  return (((high >>> 11) * 2 ** 32 + low) % (2 ** 53 - 1)) + 1;
};

// Opens a new generation of a file for `system`, which is seen at `now`,
// unless every generation already at its path was deleted on purpose.
// A path with no generation, or with one surviving, opens.
// `newId` draws the generation's id, again while the one drawn is taken.
// `tx` is the upload's own transaction.
export const openGeneration = async (
  tx: SQL,
  {
    newId = randomGenerationId,
    now,
    path,
    source,
    system,
  }: OpenGeneration & { newId?: () => number; now: number; system: string },
): Promise<Opened> => {
  // Locking the path's generations waits out a delete that is marking them,
  // then reads them as it left them, so a path it refused stays refused.
  // Generation rows lock before the System's row everywhere, so uploads
  // cannot deadlock.
  const existing: { deleted_at: Date | null }[] = await tx`
      SELECT deleted_at FROM transcript_generations
      WHERE system = ${system} AND source = ${source} AND md5(path) = md5(${path}) AND path = ${path}
      ORDER BY id
      FOR UPDATE
    `;
  await seeSystem(tx, { at: now, system });
  if (existing.length > 0 && existing.every((row) => row.deleted_at !== null)) {
    return { kind: 'deleted' };
  }
  const at = new Date(now);
  for (;;) {
    const id = newId();
    // oxlint-disable-next-line no-await-in-loop -- draws again only while the id is taken.
    const opened: unknown[] = await tx`
        INSERT INTO transcript_generations (id, system, source, path, opened_at, last_upload_at)
        VALUES (${id}, ${system}, ${source}, ${path}, ${at}, ${at})
        ON CONFLICT (id) DO NOTHING
        RETURNING id
      `;
    if (opened.length > 0) {
      return { generation: id, kind: 'opened' };
    }
  }
};

// One chunk of a generation's content: `content` is gzipped, as uploaded, and
// unpacks to `length` bytes of the file, starting at `offset`.
export type Chunk = {
  content: Uint8Array;
  generation: number;
  length: number;
  now: number;
  offset: number;
  system: string;
};

export type Appended =
  | { held: number; kind: 'held' }
  | { held: number; kind: 'mismatch' }
  | { kind: 'deleted' }
  | { kind: 'unknown' };

// Stores a chunk at the offset the Hub holds for its generation and answers
// the new total. `tx` is the upload's own transaction, so what the Hub acknowledges it holds.
// A chunk the Hub holds already changes nothing; one at any other
// offset is answered with what the Hub holds. A generation `system` did not
// open is unknown, and one deleted on purpose refuses chunks. The System is
// seen at `now` whatever the answer.
export const appendChunk = async (
  tx: SQL,
  { content, generation, length, now, offset, system }: Chunk,
): Promise<Appended> => {
  // The generation's row lock orders its chunks, so two deliveries of a
  // chunk cannot both append it. It is taken before the System's row, so a
  // delete holding the generation does not hold up the System's Reports.
  // Bun binds a number of 2^51 or more as a double, which the primary key's
  // index cannot match, so each id is cast back to bigint.
  const [row]: { deleted_at: Date | null; held: string; system: string }[] = await tx`
      SELECT system, held, deleted_at FROM transcript_generations
      WHERE id = ${generation}::bigint
      FOR UPDATE
    `;
  await seeSystem(tx, { at: now, system });
  if (row === undefined || row.system !== system) {
    return { kind: 'unknown' };
  }
  if (row.deleted_at !== null) {
    return { kind: 'deleted' };
  }
  const held = Number(row.held);
  if (offset < held && offset + length <= held) {
    return { held, kind: 'held' };
  }
  if (offset !== held) {
    return { held, kind: 'mismatch' };
  }
  if (length === 0) {
    return { held, kind: 'held' };
  }
  await tx`
      INSERT INTO transcript_chunks (generation, offset_bytes, length, content)
      VALUES (${generation}, ${offset}, ${length}, ${content})
    `;
  await tx`
      UPDATE transcript_generations SET
        held = held + ${length},
        stored_bytes = stored_bytes + ${content.byteLength},
        last_upload_at = GREATEST(last_upload_at, ${new Date(now)})
      WHERE id = ${generation}::bigint
    `;
  return { held: held + length, kind: 'held' };
};

// Which generations a delete removes: those matching every filter given.
// `before` compares each generation's last upload, in epoch milliseconds.
export type TranscriptFilter = { before?: number; source?: string; system?: string };

export type Removed = { bytes: number; generations: number };

// A delete of years of transcripts can outlast the usual statement timeout.
const DELETE_TIMEOUT = '10min';

type Matched = { id: string; stored_bytes: string };

// PostgreSQL's deadlock_detected, which Bun reports in `errno`. It aborts one
// transaction of the deadlock, and nothing of it commits.
const DEADLOCK_DETECTED = '40P01';

// How many times a delete tries its transaction when PostgreSQL aborts it for
// a deadlock, and the wait after the first failure, doubling after each.
const DELETE_TRIES = 3;
const DELETE_BACKOFF_MS = 100;

const isDeadlock = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'errno' in error &&
  error.errno === DEADLOCK_DETECTED;

// Deletes whole generations on purpose, as of `now`, and answers how many it
// removed and their gzipped size; a dry run only answers. A deleted
// generation keeps its row, without its content, so its path stays refused
// once no generation there survives, and the Session insight derived
// from it go in the same transaction. Refuses to run without a
// filter, so nothing deletes every transcript by omission.
// The projection's cleanup of stale parser versions can deadlock with a
// delete, and PostgreSQL then aborts one of them. A delete so aborted tries
// its transaction again, up to three tries with a short backoff, and one that
// deadlocks every time rejects with the deadlock, having deleted nothing.
// `sleep` is for tests.
export const deleteTranscripts = (
  sql: SQL,
  {
    dryRun = false,
    now,
    sleep = (ms) => Bun.sleep(ms),
    ...filter
  }: TranscriptFilter & { dryRun?: boolean; now: number; sleep?: (ms: number) => Promise<void> },
): Promise<Removed> => {
  const { source, system } = filter;
  const before = filter.before === undefined ? null : new Date(filter.before);
  if (before === null && source === undefined && system === undefined) {
    return Promise.reject(new Error('Name a System, a source, or a date to delete before.'));
  }
  return retryOnDeadlock(sleep, () => deleteOnce(sql, { before, dryRun, filter, now }));
};

// Runs `attempt`, a transaction, again when PostgreSQL aborts it for a
// deadlock, up to three tries with a short backoff, and rejects with the
// deadlock when every try ends in one. A purge uses it too.
export const retryOnDeadlock = async <T>(
  sleep: (ms: number) => Promise<void>,
  attempt: () => Promise<T>,
): Promise<T> => {
  for (let tried = 1; ; tried += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- each try follows the failure of the last.
      return await attempt();
    } catch (error) {
      if (!isDeadlock(error) || tried >= DELETE_TRIES) {
        throw error;
      }
      // oxlint-disable-next-line no-await-in-loop -- the backoff is the point.
      await sleep(DELETE_BACKOFF_MS * 2 ** (tried - 1));
    }
  }
};

// One transaction of `deleteTranscripts`.
const deleteOnce = (
  sql: SQL,
  {
    before,
    dryRun,
    filter: { source, system },
    now,
  }: { before: Date | null; dryRun: boolean; filter: TranscriptFilter; now: number },
): Promise<Removed> =>
  sql.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL statement_timeout = '${DELETE_TIMEOUT}'`);
    const matching = tx`
      deleted_at IS NULL
      AND (${system ?? null}::text IS NULL OR system = ${system ?? null})
      AND (${source ?? null}::text IS NULL OR source = ${source ?? null})
      AND (${before}::timestamptz IS NULL OR last_upload_at < ${before})
    `;
    if (dryRun) {
      return removedOf(
        await tx`SELECT id, stored_bytes FROM transcript_generations WHERE ${matching}`,
      );
    }
    // A batch the projection is storing commits first, and none starts until
    // this delete commits, so nothing derived from a deleted generation is
    // stored behind its back.
    await holdProjection(tx);
    await holdSpawningLinks(tx);
    await refreshStatistics(tx, ['transcript_generations', 'transcript_chunks']);
    // Marking takes each generation's row lock, which an open at its path
    // waits for. Locks are taken in id order, as an open takes them, so the
    // two cannot deadlock. A generation opened while a pass ran is not in that
    // pass's snapshot, so passes repeat until one finds nothing. Each pass
    // removes its generations' chunks in the same statement, so no list of
    // generations, however long, is sent back as parameters.
    // The locked ids are gathered once into an array the update and the
    // chunk delete look up by index. Joined as `IN (SELECT ...)` instead,
    // `transcript_generations` statistics that count almost none of its rows
    // let the planner rescan the locking subquery once per generation:
    // minutes for 70,000 of them, seconds now (HMD-199). The statistics are
    // refreshed first, since chunk statistics taken while one generation held
    // every chunk made a scan of every chunk, each checked against the whole
    // array, look cheapest: 40 seconds for 140,000 generations (HMD-209).
    const marked: Matched[] = [];
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- each pass sees what the last one missed.
      const pass: Matched[] = await tx`
        WITH marked AS (
          UPDATE transcript_generations SET deleted_at = ${new Date(now)}
          WHERE id = ANY (ARRAY(
            SELECT id FROM transcript_generations WHERE ${matching} ORDER BY id FOR UPDATE
          ))
          RETURNING id, stored_bytes
        ),
        removed AS (
          DELETE FROM transcript_chunks WHERE generation = ANY (ARRAY(SELECT id FROM marked))
        )
        SELECT id, stored_bytes FROM marked
      `;
      if (pass.length === 0) {
        break;
      }
      marked.push(...pass);
    }
    await forgetDeletedGenerations(tx);
    // Nothing derived outlives its transcript. A Session
    // left with no generation loses its key, and its stored rows with it.
    // Runs after the relinking above, so it reads where each generation's
    // progress rows ended up.
    await deleteKeysOfSessionsLeftBare(tx);
    await tx`
      DELETE FROM kept_repositories k WHERE NOT EXISTS (
        SELECT 1 FROM transcript_generations g
        WHERE g.system = k.system AND g.deleted_at IS NULL
      )
    `;
    return removedOf(marked);
  });

// Deletes the key of each Session with no surviving generation, so its stored
// rows cascade away. That includes a Codex thread keyed while it was a root
// Session and later linked under its parent, whose progress rows moved to the
// parent's root. A Session that keeps a generation keeps its key.
const deleteKeysOfSessionsLeftBare = async (sql: SQL) => {
  await sql`
    DELETE FROM session_keys k
    WHERE NOT EXISTS (
      SELECT 1 FROM parse_progress p
      JOIN transcript_generations g ON g.id = p.generation
      WHERE g.deleted_at IS NULL
        AND (p.harness, g.system, g.source, p.session_id)
          = (k.harness, k.system, k.source, k.session_id)
    )
  `;
};

const removedOf = (rows: Matched[]): Removed => ({
  bytes: rows.reduce((sum, row) => sum + Number(row.stored_bytes), 0),
  generations: rows.length,
});
