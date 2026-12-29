import type { SQL } from 'bun';

import { systemForToken } from './tokens.ts';

// Keeps what a System uploads, what the Hub judges of it, and what it prunes of it, apart
// from the purge of that System (docs/architecture.md#purge-a-system).

// The advisory lock of what the Hub holds for one System. The number only has to
// differ from any other lock's that hashes a name.
const historyLock = (sql: SQL, system: unknown) => sql`hashtextextended(${system}, 388)`;

// Waits for every upload of `system` that is being stored, every Condition pass that
// is judging it and every batch of a prune that is deleting it, then keeps others out
// until `tx` ends. Take it only once the System is known to be unpaired and its name is
// held: an upload that finds it taken is refused, and a pass or a prune skips the
// System. None is kept waiting.
export const holdHistory = async (tx: SQL, system: string): Promise<void> => {
  await tx`SELECT pg_advisory_xact_lock(${historyLock(tx, system)})`;
};

// Keeps a purge of `system` from starting to delete until `tx` ends, or answers false
// once a purge holds the lock or waits for it. Uploads, Condition passes and prunes share
// it, so none waits for another here. The System's row lock still orders uploads and
// passes.
const shareHistory = async (tx: SQL, system: string): Promise<boolean> => {
  const [lock]: { held: boolean }[] = await tx`
    SELECT pg_try_advisory_xact_lock_shared(${historyLock(tx, system)}) AS held
  `;
  return lock?.held === true;
};

// Runs `work` on `system`, such as a Condition pass's, in one transaction, or does nothing
// and answers undefined once a purge of the System holds the lock or waits for it: a later
// pass does what is left. The lock comes before `work` reads anything, so no purge deletes
// the System between what it reads, such as the pairing, and what it writes.
export const unlessPurging = <T>(
  sql: SQL,
  system: string,
  work: (tx: SQL) => Promise<T>,
): Promise<T | undefined> =>
  sql.begin(async (tx) => ((await shareHistory(tx, system)) ? work(tx) : undefined));

// For work on every System at once: the Systems that a purge holds or waits for, which
// `tx` leaves out. No purge of any other starts to delete until `tx` ends. Call it before
// `tx` reads anything.
export const purgingSystems = async (tx: SQL): Promise<string[]> => {
  const rows: { name: string }[] = await tx`
    SELECT name FROM systems
    WHERE NOT pg_try_advisory_xact_lock_shared(${historyLock(tx, tx`name`)})
  `;
  return rows.map((row) => row.name);
};

// Who an upload came from: the System its token named when it arrived.
export type Uploader = { system: string; token: string };

// Runs `store` in one transaction if the uploader's token still stands, and answers
// `unpaired` if it ended since the upload arrived. The lock comes before the token
// is read again, and the two are apart so that the read sees what a purge that just
// ended left. So an upload is stored before a purge deletes, or never.
export const storeUpload = <T>(
  sql: SQL,
  { system, token }: Uploader,
  store: (tx: SQL) => Promise<T>,
): Promise<T | 'unpaired'> =>
  sql.begin(async (tx) =>
    (await shareHistory(tx, system)) && (await systemForToken(tx, token)) === system
      ? store(tx)
      : 'unpaired',
  );
