import { expect, test } from 'bun:test';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import type { Socket } from 'node:net';
import { join } from 'node:path';

import { tempHome } from '@heimdall/service/testing';
import { SQL } from 'bun';

import {
  backoffMs,
  describeLockWait,
  lockHolders,
  migrateWhenFree,
  oncePerInterval,
} from './migration-wait.ts';
import type { LockHolder } from './migration-wait.ts';
import { migrate, MIGRATION_LOCK, MIGRATIONS } from './migrations.ts';
import { plainRows, testDatabase } from './testing/postgres.ts';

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

// How long a stopped migration may take to settle, well inside the Hub's
// 10-second shutdown.
const STOP_LIMIT_MS = 5000;

// Polls until `check` holds; the test's own timeout ends a wait that never does.
const until = async (check: () => Promise<boolean>) => {
  // oxlint-disable-next-line no-await-in-loop -- polling.
  while (!(await check())) {
    // oxlint-disable-next-line no-await-in-loop -- polling.
    await Bun.sleep(10);
  }
};

// The pids of the other sessions in this database running a statement that
// contains `text`.
const sessionsRunning = async (db: Awaited<ReturnType<typeof testDatabase>>, text: string) => {
  const rows: { pid: number }[] = await db.sql`
    SELECT pid FROM pg_stat_activity
    WHERE datname = current_database() AND state = 'active' AND pid <> pg_backend_pid()
      AND strpos(query, ${text}) > 0
  `;
  return rows.map((row) => row.pid);
};

// A TCP relay to the test server. Once `cut`, it drops what either side sends
// and answers no new connection, as a network that loses every packet does.
const relayTo = async (target: URL) => {
  let isCut = false;
  const sockets: Socket[] = [];
  const forward = (from: Socket, to: Socket) => {
    from.on('data', (bytes) => isCut || to.write(bytes));
    from.on('close', () => to.destroy());
    from.on('error', () => to.destroy());
  };
  const server = createServer((client) => {
    const upstream = connect(Number(target.port || 5432), target.hostname);
    sockets.push(client, upstream);
    forward(client, upstream);
    forward(upstream, client);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const url = new URL(target);
  url.port = typeof address === 'object' ? String(address?.port) : '';
  return {
    cut: () => {
      isCut = true;
    },
    url,
    [Symbol.dispose]: () => {
      server.close();
      for (const socket of sockets) {
        socket.destroy();
      }
    },
  };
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
    'The migration could not get a database lock. Sessions holding locks now: pid 4242 (application_name "pg_dump", idle in transaction since 2026-10-10T01:02:03.000Z) on systems. Retrying.',
  );
  expect(describeLockWait([])).toBe(
    'The migration could not get a database lock. Found no session to name. Retrying.',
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
      sleep: async () => {
        // With the lock free, any further attempt would apply the migration.
        controller.abort();
        await holder.release();
      },
      stop: { signal: controller.signal, url: db.url },
    }),
  );

  expect(aborted).toMatchObject({ errno: '55P03' });
  const columns: { column_name: string }[] =
    await db.sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'systems'`;
  expect(columns.map((c) => c.column_name)).not.toContain('note');
});

test('a stop while a migration runs cancels it, and the next Hub applies it once without waiting', async () => {
  await using db = await ready();
  const controller = new AbortController();
  const failed = failureOf(
    migrateWhenFree(db.sql, {
      migrations: [
        ...SYSTEMS_MIGRATIONS,
        { sql: 'CREATE TABLE slow (x int); SELECT pg_sleep(60)', version: 9999 },
      ],
      onBlocked: () => {},
      stop: { signal: controller.signal, url: db.url },
    }),
  );
  await until(async () => (await sessionsRunning(db, 'pg_sleep(60)')).length === 1);

  const stoppedAt = performance.now();
  controller.abort();

  expect(await failed).toBeDefined();
  expect(performance.now() - stoppedAt).toBeLessThan(STOP_LIMIT_MS);
  expect(await sessionsRunning(db, 'pg_sleep(60)')).toEqual([]);
  expect(await lockHolders(db.sql)).toEqual([]);

  // Creating the table and recording the version both succeed only if the
  // cancelled migration left neither. A held lock would reject, not wait.
  const applied = await migrate(
    db.sql,
    [...SYSTEMS_MIGRATIONS, { sql: 'CREATE TABLE slow (x int)', version: 9999 }],
    { lockTimeoutMs: SHORT_LOCK_TIMEOUT_MS },
  );
  expect(applied).toEqual([9999]);
}, 15_000);

test.each([
  ['a table', 'LOCK TABLE systems IN ACCESS SHARE MODE'],
  ['the migration lock', `SELECT pg_advisory_xact_lock(hashtext('${MIGRATION_LOCK}'))`],
])(
  'a stop while a migration waits for %s another session locked leaves that session alone',
  async (_, lock) => {
    await using db = await ready();
    await using holder = new SQL({ max: 1, url: db.url.href });
    await holder.unsafe('BEGIN');
    await holder.unsafe(lock);
    const [held]: { pid: number }[] = await holder`SELECT pg_backend_pid() AS pid`;
    const waiting = async () =>
      (
        await db.sql`SELECT pid FROM pg_locks WHERE NOT granted AND ${held?.pid ?? 0} = ANY(pg_blocking_pids(pid))`
      ).length;
    const controller = new AbortController();
    const failed = failureOf(
      migrateWhenFree(db.sql, {
        lockTimeoutMs: 60_000,
        migrations: [...SYSTEMS_MIGRATIONS, ALTER_SYSTEMS],
        onBlocked: () => {},
        stop: { signal: controller.signal, url: db.url },
      }),
    );
    await until(async () => (await waiting()) === 1);

    const stoppedAt = performance.now();
    controller.abort();

    expect(await failed).toBeDefined();
    expect(performance.now() - stoppedAt).toBeLessThan(STOP_LIMIT_MS);
    expect(await waiting()).toBe(0);
    // The holder's transaction is still open and still holds its lock.
    expect((await lockHolders(db.sql)).map((h) => h.pid)).toEqual([held?.pid ?? 0]);
    expect(await plainRows(holder`SELECT 1 AS alive`)).toEqual([{ alive: 1 }]);
    await holder.unsafe('COMMIT');
  },
  15_000,
);

test('a stop does not wait for a database that stopped answering', async () => {
  await using db = await ready();
  using relay = await relayTo(db.url);
  await using sql = new SQL(relay.url.href);
  const controller = new AbortController();
  const failed = failureOf(
    migrateWhenFree(sql, {
      migrations: [...SYSTEMS_MIGRATIONS, { sql: 'SELECT pg_sleep(60)', version: 9999 }],
      onBlocked: () => {},
      stop: { signal: controller.signal, url: relay.url },
    }),
  );
  await until(async () => (await sessionsRunning(db, 'pg_sleep(60)')).length === 1);
  relay.cut();

  const stoppedAt = performance.now();
  controller.abort();

  expect(await failed).toBeDefined();
  expect(performance.now() - stoppedAt).toBeLessThan(STOP_LIMIT_MS);
}, 15_000);

test('SIGTERM during a migration ends the Hub promptly, with no error and no migration left running', async () => {
  await using db = await testDatabase();
  await using home = await tempHome();
  await using hub = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, 'testing/slow-migration-hub.ts'),
      'serve',
      '--port=0',
      '--price-source=off',
      `--database=${db.url.href}`,
    ],
    {
      cwd: home.path,
      env: { HOME: home.path, PATH: process.env.PATH },
      stderr: 'pipe',
      stdout: 'pipe',
    },
  );
  await until(async () => (await sessionsRunning(db, 'pg_sleep(60)')).length === 1);

  const stoppedAt = performance.now();
  hub.kill('SIGTERM');
  await hub.exited;

  expect(performance.now() - stoppedAt).toBeLessThan(STOP_LIMIT_MS);
  expect(await sessionsRunning(db, 'pg_sleep(60)')).toEqual([]);
  expect(hub.signalCode).toBe('SIGTERM');
  expect(await hub.stderr.text()).toBe('');
  expect(await hub.stdout.text()).toMatch(
    /^\S+Z Stopped before the Hub finished preparing the database\. The next start tries again\.\n$/u,
  );
}, 30_000);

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

// Waits, on its first try, until another session queues behind it, then asks for
// the table that session holds. Its short deadlock_timeout makes PostgreSQL end
// this transaction, never the other one.
const DEADLOCKING = {
  sql: `
    SET LOCAL deadlock_timeout = '10ms';
    ALTER TABLE systems ADD COLUMN note text;
    DO $$ BEGIN
      WHILE EXISTS (
        SELECT 1 FROM pg_locks WHERE relation = 'held'::regclass AND pid <> pg_backend_pid()
      ) AND NOT EXISTS (
        SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
      ) LOOP
        PERFORM pg_sleep(0.01);
      END LOOP;
    END $$;
    ALTER TABLE held ADD COLUMN note text;
  `,
  version: 9999,
};

test('a migration that loses a deadlock to another session is tried again and applies every migration', async () => {
  await using db = await ready();
  await db.sql`CREATE TABLE held (x int)`;
  await using other = new SQL({ max: 1, url: db.url.href });
  await other.unsafe('BEGIN');
  await other.unsafe(`SET LOCAL deadlock_timeout = '1min'`);
  await other.unsafe('LOCK TABLE held IN ACCESS SHARE MODE');

  const migrations = [...MIGRATIONS, DEADLOCKING];
  let blocked = 0;
  let released: Promise<unknown> = Promise.resolve();
  const applying = migrateWhenFree(db.sql, {
    migrations,
    onBlocked: () => {
      blocked += 1;
    },
    // The other session has its lock once the migration rolls back.
    sleep: async () => {
      await released;
    },
  });
  const settled = failureOf(applying);
  await until(
    async () =>
      (
        await db.sql`
          SELECT 1 FROM pg_locks
          WHERE relation = 'systems'::regclass AND mode = 'AccessExclusiveLock' AND granted
        `
      ).length === 1,
  );
  released = (async () => {
    await other.unsafe('LOCK TABLE systems IN ACCESS SHARE MODE');
    await other.unsafe('COMMIT');
  })();

  expect(await settled).toBeUndefined();
  expect(await applying).toEqual(migrations.slice(SYSTEMS_MIGRATIONS.length).map((m) => m.version));
  expect(blocked).toBe(1);
}, 15_000);
