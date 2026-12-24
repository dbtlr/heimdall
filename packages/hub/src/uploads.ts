import type { SQL } from 'bun';

import { systemForToken } from './tokens.ts';

// Keeps what a System uploads, and what the Hub judges of it, apart from the purge of
// that System (docs/architecture.md#purge-a-system).

// The advisory lock of what the Hub holds for one System. The number only has to
// differ from any other lock's that hashes a name.
const historyLock = (sql: SQL, system: string) => sql`hashtextextended(${system}, 388)`;

// Waits for every upload of `system` that is being stored and every Condition pass
// that is judging it, then keeps others out until `tx` ends. Take it only once the
// System is known to be unpaired and its name is held: an upload that finds it taken
// is refused, and a pass skips the System. Neither is kept waiting.
export const holdHistory = async (tx: SQL, system: string): Promise<void> => {
  await tx`SELECT pg_advisory_xact_lock(${historyLock(tx, system)})`;
};

// Keeps a purge of `system` from starting to delete until `tx` ends, or answers false
// once a purge holds the lock or waits for it. Uploads and Condition passes share it, so
// none waits for another here. The System's row lock still orders them.
const shareHistory = async (tx: SQL, system: string): Promise<boolean> => {
  const [lock]: { held: boolean }[] = await tx`
    SELECT pg_try_advisory_xact_lock_shared(${historyLock(tx, system)}) AS held
  `;
  return lock?.held === true;
};

// Runs `judge`, a Condition pass's work on `system`, in one transaction, or does nothing
// once a purge of the System holds the lock or waits for it: the next pass judges what is
// left. The lock comes before `judge` reads anything, so no purge deletes the System
// between what it reads, such as the pairing, and what it writes.
export const unlessPurging = (
  sql: SQL,
  system: string,
  judge: (tx: SQL) => Promise<void>,
): Promise<void> =>
  sql.begin(async (tx) => {
    if (await shareHistory(tx, system)) {
      await judge(tx);
    }
  });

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
