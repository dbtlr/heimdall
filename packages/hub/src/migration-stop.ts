import { setTimeout as delay } from 'node:timers/promises';

import type { SQL } from 'bun';

import { openDatabase } from './database.ts';

// PostgreSQL ignores a cancel that lands between two statements, so it is sent
// again this often until the transaction ends.
const CANCEL_INTERVAL_MS = 100;

// How long a stop waits for the transaction to end before it gives up on the
// database. It leaves most of the Hub's 10-second shutdown unused.
const STOP_BOUND_MS = 3000;

// A database session: its backend's pid and when that backend started, as
// PostgreSQL prints the epoch. A pid alone can name a later session, since the
// server hands pids out again, above all after it restarts.
export type Backend = { pid: number; started: string };

// Cancels the statement `backend` runs, from a connection of its own, until
// `settled` aborts. At the bound it closes `sql`, which fails the transaction
// here even when the database cannot be reached.
const cancelUntilSettled = async (
  sql: SQL,
  url: URL,
  backend: () => Backend | undefined,
  settled: AbortSignal,
) => {
  const canceller = openDatabase(url, { max: 1 });
  const bound = setTimeout(() => {
    void sql.close({ timeout: 0 });
    void canceller.close({ timeout: 0 });
  }, STOP_BOUND_MS);
  try {
    while (!settled.aborted) {
      const session = backend();
      if (session !== undefined) {
        // Only the session that reported itself is cancelled: after the
        // database restarts, another session can hold the pid. A failed cancel
        // is tried again until the bound.
        // oxlint-disable-next-line no-await-in-loop -- each cancel follows the last.
        await canceller`
          SELECT pg_cancel_backend(pid) FROM pg_stat_activity
          WHERE pid = ${session.pid}
            AND extract(epoch FROM backend_start)::text = ${session.started}
        `.catch(() => {});
      }
      // oxlint-disable-next-line no-await-in-loop -- the interval is the point.
      await delay(CANCEL_INTERVAL_MS, undefined, { signal: settled }).catch(() => {});
    }
  } finally {
    clearTimeout(bound);
    await canceller.close({ timeout: 0 });
  }
};

// What stops a migration: the signal that asks for it, and the database's URL,
// which the connection that cancels it opens.
export type MigrationStop = { signal: AbortSignal; url: URL };

// Runs `transaction` on `sql`, and when `stop` asks, cancels it at the server,
// since closing a connection does not stop the statement it runs. The
// transaction reports its backend through its argument, and each cancel names
// that backend by pid and start time, so a session that later gets the pid is
// left alone. This settles only after the last cancel has. When the database
// does not end the transaction within a few seconds, `sql` is closed.
export const cancelOnStop = async <T>(
  sql: SQL,
  stop: MigrationStop | undefined,
  transaction: (onBackend: (backend: Backend | undefined) => void) => Promise<T>,
): Promise<T> => {
  stop?.signal.throwIfAborted();
  const settled = new AbortController();
  let backend: Backend | undefined;
  let cancelling: Promise<void> | undefined;
  const cancel = () => {
    if (stop !== undefined) {
      cancelling = cancelUntilSettled(sql, stop.url, () => backend, settled.signal);
    }
  };
  stop?.signal.addEventListener('abort', cancel, { once: true });
  try {
    return await transaction((reported) => {
      backend = reported;
    });
  } finally {
    stop?.signal.removeEventListener('abort', cancel);
    settled.abort();
    await cancelling;
  }
};
