import type { ChangeRecord } from '@heimdall/schema';
import type { SQL } from 'bun';

import { recordAttempt, settleAttempt } from './change-records.ts';
import type { Actor } from './change-records.ts';
import { holdUnpaired } from './pairing.ts';
import { checkHeld, deleteSystem, PurgeRolledBackError } from './purge.ts';
import type { PurgeRefused, SystemPurge } from './purge.ts';
import { retryOnDeadlock } from './transcripts.ts';
import type { Removed } from './transcripts.ts';

// A System's purge as a recorded change that can outlast the request that asked for it
// (docs/architecture.md#purge-a-system). The CLI and the operator API share these steps,
// in this order: `holdPurges` keeps every other purge out, `startPurge` commits an
// `unknown` record, and `runPurge` deletes everything in one transaction that also
// records `applied`. The hold spans both transactions and ends with its connection, so
// an `unknown` record that nothing holds is a purge that did not commit.

const PURGES_LOCK = 'heimdall-purges';

// The connection that runs the one purge at a time.
export type PurgeHold = { connection: SQL; release: () => Promise<void> };

const LOCK_NOT_AVAILABLE = '55P03';

const isLockTimeout = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  'errno' in error &&
  error.errno === LOCK_NOT_AVAILABLE;

// Waits up to `waitMs` for a purge that runs, in this process or another, and answers
// undefined if it still does.
export const holdPurges = async (sql: SQL, waitMs: number): Promise<PurgeHold | undefined> => {
  const connection = await sql.reserve();
  try {
    // The lock outlives this transaction, whose timeouts apply to the wait alone.
    await connection.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL statement_timeout = 0`);
      await tx.unsafe(`SET LOCAL lock_timeout = ${String(waitMs)}`);
      await tx`SELECT pg_advisory_lock(hashtext(${PURGES_LOCK}))`;
    });
  } catch (error) {
    await connection.release();
    if (isLockTimeout(error)) {
      return undefined;
    }
    throw error;
  }
  return {
    connection,
    release: async () => {
      // A connection that broke has let the lock go already.
      await connection`SELECT pg_advisory_unlock(hashtext(${PURGES_LOCK}))`.catch(() => {});
      await connection.release();
    },
  };
};

// What the record says until the purge ends.
const NOT_ENDED = 'The purge started and has not finished.';
const LOST = 'The purge stopped before it finished, so nothing was deleted.';

const REFUSED: Record<PurgeRefused, string> = {
  code_waiting: 'A Pairing code was waiting for the System, so nothing was deleted.',
  nothing: 'The Hub held nothing more to delete.',
  paired: 'The System was paired again, so nothing was deleted.',
  stale:
    'The System held something that was not there when the purge was reviewed, so nothing was deleted.',
  transcripts_only: 'The Hub held only transcripts, so nothing was deleted.',
};

export type PurgeRequest = SystemPurge & { actor: Actor; now: number };
export type StartedPurge = { change: ChangeRecord; kind: 'started' } | { kind: PurgeRefused };

// Records that `purge` is about to run, or says why it may not. `tx` commits before the
// purge runs.
export const startPurge = async (
  tx: SQL,
  { actor, now, ...purge }: PurgeRequest,
): Promise<StartedPurge> => {
  const held = await holdUnpaired(tx, purge.system, now);
  if (held !== undefined) {
    return { kind: held };
  }
  const checked = await checkHeld(tx, purge);
  if (checked.kind !== 'clear') {
    return checked;
  }
  const settings: { area: string; field: string; manager: string | null }[] = purge.scope.includes(
    'monitoring',
  )
    ? await tx`
          SELECT area, field, manager FROM hub_settings
          WHERE system = ${purge.system} AND (value IS NOT NULL OR manager IS NOT NULL)
          ORDER BY area, field
        `
    : [];
  const change = await recordAttempt(tx, {
    actor,
    detail: { scope: [...purge.scope], settings: [...settings] },
    now,
    operation: 'purge_system',
    reason: NOT_ENDED,
    target: { id: null, kind: 'system', name: purge.system },
  });
  return { change, kind: 'started' };
};

export type PurgeEnd =
  | { change: ChangeRecord; kind: 'failed'; refused?: PurgeRefused }
  | { change: ChangeRecord; kind: 'purged'; transcripts: Removed | undefined };

// PostgreSQL ignores a cancel that lands between two statements, so it is sent again
// this often.
const CANCEL_INTERVAL_MS = 100;

// Runs `work` on `connection`, and cancels what it runs there once `signal` aborts,
// since the server finishes a statement whose client is gone. It settles only after the
// last cancel has, so none reaches what the connection runs next.
const cancelled = async <T>(
  sql: SQL,
  connection: SQL,
  signal: AbortSignal | undefined,
  work: () => Promise<T>,
): Promise<T> => {
  const [backend]: { pid: number }[] = await connection`SELECT pg_backend_pid() AS pid`;
  const ended = new AbortController();
  let cancelling: Promise<void> | undefined;
  const cancel = async () => {
    while (!ended.signal.aborted) {
      // oxlint-disable-next-line no-await-in-loop -- each cancel follows the last.
      await sql`SELECT pg_cancel_backend(${backend?.pid ?? null}::int)`.catch(() => {});
      // oxlint-disable-next-line no-await-in-loop -- the interval is the point.
      await Bun.sleep(CANCEL_INTERVAL_MS);
    }
  };
  const onAbort = () => {
    cancelling = cancel();
  };
  signal?.throwIfAborted();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await work();
  } finally {
    ended.abort();
    signal?.removeEventListener('abort', onAbort);
    await cancelling;
  }
};

// Runs the purge that `change` records, and records how it ended. A refresh that marks
// the same Sessions stale can deadlock with it, and then it tries again, as a transcript
// delete does. `mayStill` answers why its caller may not purge any more. A failure to
// delete is reported and answered, not thrown; one to record it is thrown, and
// `settleLostPurges` then records it.
export const runPurge = async (
  sql: SQL,
  { connection }: PurgeHold,
  {
    change,
    clock,
    mayStill = () => Promise.resolve(undefined),
    onError,
    purge,
    signal,
  }: {
    change: ChangeRecord;
    clock: () => number;
    mayStill?: (tx: SQL) => Promise<{ denied: string } | undefined>;
    onError: (error: unknown) => void;
    purge: SystemPurge;
    signal?: AbortSignal | undefined;
  },
): Promise<PurgeEnd> => {
  const failed = async (reason: string, refused?: PurgeRefused): Promise<PurgeEnd> => ({
    change: await settleAttempt(connection, change, { outcome: 'failed', reason }),
    kind: 'failed',
    ...(refused === undefined ? {} : { refused }),
  });
  try {
    const ended = await cancelled(sql, connection, signal, () =>
      retryOnDeadlock(
        (ms) => Bun.sleep(ms),
        () =>
          connection.begin(async (tx) => {
            const result = await deleteSystem(tx, purge, { clock, mayStill });
            return result.kind === 'purged'
              ? {
                  ...result,
                  change: await settleAttempt(tx, change, { outcome: 'applied', reason: null }),
                }
              : result;
          }),
      ),
    );
    return ended.kind === 'purged' ? ended : await failed(REFUSED[ended.kind], ended.kind);
  } catch (error) {
    if (error instanceof PurgeRolledBackError) {
      const { why } = error;
      return typeof why === 'string'
        ? failed(REFUSED[why], why)
        : failed(`${why.denied} Nothing was deleted.`);
    }
    if (signal?.aborted === true) {
      return failed(LOST);
    }
    onError(error);
    return failed('The purge failed, so nothing was deleted. The Hub’s log says why.');
  }
};

// Records as `failed` every purge that ended without a result, and answers how many.
// One that still runs, in any process, holds the lock, so this leaves it for later.
export const settleLostPurges = async (sql: SQL): Promise<number> => {
  const lost: unknown[] = await sql`
    SELECT 1 FROM change_records WHERE operation = 'purge_system' AND outcome = 'unknown' LIMIT 1
  `;
  const hold = lost.length === 0 ? undefined : await holdPurges(sql, 100);
  if (hold === undefined) {
    return 0;
  }
  try {
    const settled: unknown[] = await hold.connection`
      UPDATE change_records SET outcome = 'failed', reason = ${LOST}
      WHERE operation = 'purge_system' AND outcome = 'unknown' RETURNING 1
    `;
    return settled.length;
  } finally {
    await hold.release();
  }
};

// How long the CLI waits for a purge that runs, and for the request of another.
const CLI_WAIT_MS = 10 * 60_000;

// Purges a System from start to end, as the CLI does.
export const purgeSystem = async (
  sql: SQL,
  {
    onError = () => {},
    signal,
    ...request
  }: PurgeRequest & { onError?: (error: unknown) => void; signal?: AbortSignal | undefined },
): Promise<PurgeEnd | { kind: PurgeRefused } | { kind: 'busy' }> => {
  const hold = await holdPurges(sql, CLI_WAIT_MS);
  if (hold === undefined) {
    return { kind: 'busy' };
  }
  try {
    const started = await hold.connection.begin((tx) => startPurge(tx, request));
    return started.kind === 'started'
      ? await runPurge(sql, hold, {
          change: started.change,
          clock: Date.now,
          onError,
          purge: request,
          signal,
        })
      : started;
  } finally {
    await hold.release();
  }
};

// How long a request waits for a purge that runs, long enough to outlast
// `settleLostPurges`.
const REQUEST_WAIT_MS = 1000;

type Run = Omit<Parameters<typeof runPurge>[2], 'onError' | 'signal'>;

// The purges that the running Hub starts for its operator API.
export const purgeRunner = ({ onError, sql }: { onError: (error: unknown) => void; sql: SQL }) => {
  const stopping = new AbortController();
  let running: Promise<void> = Promise.resolve();
  return {
    // Runs `request`, the transaction that starts a purge, and then the purge it asks
    // for with `then`, after this answers. Undefined while another runs.
    begin: async <T>(
      request: (tx: SQL, then: (run: Run) => void) => Promise<T>,
    ): Promise<T | undefined> => {
      const hold = await holdPurges(sql, REQUEST_WAIT_MS);
      if (hold === undefined) {
        return undefined;
      }
      let asked: Run | undefined;
      let answer: T;
      try {
        answer = await hold.connection.begin((tx) =>
          request(tx, (run) => {
            asked = run;
          }),
        );
      } catch (error) {
        await hold.release();
        throw error;
      }
      const finish = async () => {
        try {
          if (asked !== undefined) {
            await runPurge(sql, hold, { ...asked, onError, signal: stopping.signal });
          }
        } catch (error) {
          onError(error);
        } finally {
          await hold.release();
        }
      };
      running = finish();
      return answer;
    },
    // Resolves once no purge runs.
    settled: () => running,
    // Stops the one that runs, which deletes nothing and is recorded as failed.
    stop: () => {
      stopping.abort();
      return running;
    },
  };
};
