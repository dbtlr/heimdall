import type { SQL } from 'bun';

import { systemForToken } from './tokens.ts';

// Keeps what a System uploads and the purge of that System apart
// (docs/architecture.md#purge-a-system).

// The advisory lock of what the Hub holds for one System. The number only has to
// differ from any other lock's that hashes a name.
const historyLock = (sql: SQL, system: string) => sql`hashtextextended(${system}, 388)`;

// Waits for every upload of `system` that is being stored, then keeps others out
// until `tx` ends. Take it only once the System is known to be unpaired and its
// name is held: an upload that finds it taken is refused, not kept waiting.
export const holdHistory = async (tx: SQL, system: string): Promise<void> => {
  await tx`SELECT pg_advisory_xact_lock(${historyLock(tx, system)})`;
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
  sql.begin(async (tx) => {
    const [lock]: { held: boolean }[] = await tx`
      SELECT pg_try_advisory_xact_lock_shared(${historyLock(tx, system)}) AS held
    `;
    return lock?.held === true && (await systemForToken(tx, token)) === system
      ? store(tx)
      : 'unpaired';
  });
