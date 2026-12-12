import { expect, test } from 'bun:test';

import {
  backoffMs,
  describeLockWait,
  lockHolders,
  migrateWhenFree,
  oncePerInterval,
} from './migration-wait.ts';
import type { LockHolder } from './migration-wait.ts';
import { migrate, MIGRATIONS } from './migrations.ts';
import { testDatabase } from './testing/postgres.ts';

const ALTER_SYSTEMS = { sql: 'ALTER TABLE systems ADD COLUMN note text', version: 9999 };
const SHORT_LOCK_TIMEOUT_MS = 20;

// The migrations up to the first, which creates `systems`: all these tests lock.
const SYSTEMS_MIGRATIONS = MIGRATIONS.slice(0, 1);

// A second session that holds a lock on `systems` in an open transaction, as a
// stalled backup does. `release` commits it.
const holdSystems = async (db: Awaited<ReturnType<typeof testDatabase>>) => {
  const session = await db.sql.reserve();
  await session.unsafe(`SET application_name = 'stalled-backup'`);
  await session.unsafe('BEGIN');
  await session.unsafe('LOCK TABLE systems IN ACCESS SHARE MODE');
  const [row]: { pid: number }[] = await session`SELECT pg_backend_pid() AS pid`;
  return {
    pid: row?.pid ?? 0,
    release: async () => {
      await session.unsafe('COMMIT');
      await session.release();
    },
  };
};

// What `work` rejected with, or undefined if it resolved.
const failureOf = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    return error;
  }
  return undefined;
};

const ready = async () => {
  const db = await testDatabase();
  await migrate(db.sql, SYSTEMS_MIGRATIONS);
  return db;
};

test('backoff, interval throttling, and lock wait formatting follow their bounds', () => {
  expect([0, 1, 2, 3, 4, 5, 6, 20].map(backoffMs)).toEqual([
    1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000,
  ]);

  let clock = 1_000_000;
  const allow = oncePerInterval(60_000, () => clock);
  const results = [allow()];
  clock += 59_999;
  results.push(allow());
  clock += 1;
  results.push(allow());
  clock += 30_000;
  results.push(allow());
  expect(results).toEqual([true, false, true, false]);

  const holder: LockHolder = {
    applicationName: 'pg_dump',
    locked: 'systems',
    pid: 4242,
    since: new Date('2026-10-10T01:02:03.000Z'),
    state: 'idle in transaction',
  };
  expect(describeLockWait([holder])).toBe(
    'Waiting for a database lock. Held by pid 4242 (application_name "pg_dump", idle in transaction since 2026-10-10T01:02:03.000Z) on systems. Retrying.',
  );
  expect(describeLockWait([])).toBe(
    'Waiting for a database lock. Could not tell which session holds it. Retrying.',
  );
});

test('a migration waiting on a held lock logs the holder once per minute, doubles backoff, and applies once released', async () => {
  await using db = await ready();
  const holder = await holdSystems(db);

  // lockHolders finds the blocking session and never its own connection.
  const found = await lockHolders(db.sql);
  expect(found.map((h) => h.pid)).toEqual([holder.pid]);
  expect(found[0]).toMatchObject({
    applicationName: 'stalled-backup',
    locked: 'systems',
    state: 'idle in transaction',
  });
  expect(found[0]?.since).toBeInstanceOf(Date);

  let clock = 5_000;
  const blocked: { at: number; holders: LockHolder[] }[] = [];
  const slept: number[] = [];
  const steps = [59_999, 1, 1];

  const applied = await migrateWhenFree(db.sql, {
    lockTimeoutMs: SHORT_LOCK_TIMEOUT_MS,
    migrations: [...SYSTEMS_MIGRATIONS, ALTER_SYSTEMS],
    now: () => clock,
    onBlocked: (holders) => {
      blocked.push({ at: clock, holders });
    },
    sleep: async (ms) => {
      clock += steps[slept.length] ?? 0;
      slept.push(ms);
      if (slept.length === steps.length) {
        await holder.release();
      }
    },
  });

  expect(applied).toEqual([9999]);
  expect(slept).toEqual([1000, 2000, 4000]);
  expect(blocked.map((entry) => entry.at)).toEqual([5000, 65_000]);
  expect(blocked[0]?.holders[0]).toMatchObject({
    applicationName: 'stalled-backup',
    pid: holder.pid,
  });
  const columns: { column_name: string }[] =
    await db.sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'systems'`;
  expect(columns.map((c) => c.column_name)).toContain('note');
});

test('non-lock migration errors reject immediately and an abort during backoff runs no further attempt', async () => {
  await using db = await ready();
  let slept = false;
  let logged = false;

  const failed = migrateWhenFree(db.sql, {
    migrations: [
      ...SYSTEMS_MIGRATIONS,
      { sql: 'ALTER TABLE nowhere ADD COLUMN x int', version: 9999 },
    ],
    onBlocked: () => {
      logged = true;
    },
    sleep: () => {
      slept = true;
      return Promise.resolve();
    },
  });
  expect(await failureOf(failed)).toHaveProperty('message', expect.stringContaining('nowhere'));
  expect(slept).toBe(false);
  expect(logged).toBe(false);

  const holder = await holdSystems(db);
  const controller = new AbortController();
  const aborted = await failureOf(
    migrateWhenFree(db.sql, {
      lockTimeoutMs: SHORT_LOCK_TIMEOUT_MS,
      migrations: [...SYSTEMS_MIGRATIONS, ALTER_SYSTEMS],
      onBlocked: () => {},
      signal: controller.signal,
      sleep: async () => {
        // With the lock free, any further attempt would apply the migration.
        controller.abort();
        await holder.release();
      },
    }),
  );

  expect(aborted).toMatchObject({ errno: '55P03' });
  const columns: { column_name: string }[] =
    await db.sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'systems'`;
  expect(columns.map((c) => c.column_name)).not.toContain('note');
});

test('a holder lookup that fails does not end the wait', async () => {
  await using db = await ready();
  const holder = await holdSystems(db);
  const blocked: LockHolder[][] = [];
  let sleeps = 0;

  const applied = await migrateWhenFree(db.sql, {
    lockTimeoutMs: SHORT_LOCK_TIMEOUT_MS,
    lookupHolders: () => Promise.reject(new Error('permission denied for pg_locks')),
    migrations: [...SYSTEMS_MIGRATIONS, ALTER_SYSTEMS],
    onBlocked: (holders) => {
      blocked.push(holders);
    },
    sleep: async () => {
      sleeps += 1;
      if (sleeps === 2) {
        await holder.release();
      }
    },
  });

  expect(applied).toEqual([9999]);
  expect(blocked).toEqual([[]]);
});
