import { lstat, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SQL } from 'bun';

import { migrate } from '../migrations.ts';

// The server tests run against: the one `HEIMDALL_TEST_DATABASE_URL` names, or
// else a throwaway cluster started from the `initdb` and `pg_ctl` on PATH on
// first use. The test preload stops it after the last test (or `scripts/test.ts`
// stops the cluster it started across shards), and a later run stops it if this
// run is killed first.
let server: Promise<URL> | undefined;
let stopThrowawayCluster: (() => Promise<void>) | undefined;

const run = async (command: string, args: string[]) => {
  let failure: string;
  try {
    const child = Bun.spawn([command, ...args], { stderr: 'pipe', stdout: 'ignore' });
    if ((await child.exited) === 0) {
      return;
    }
    failure = await new Response(child.stderr).text();
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  throw new Error(
    `${command} failed. Set HEIMDALL_TEST_DATABASE_URL to a PostgreSQL server, or put PostgreSQL's initdb and pg_ctl on PATH.\n${failure}`,
  );
};

// A TCP port nothing listens on right now, from the operating system.
const freePort = () => {
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data: () => {} } });
  const { port } = probe;
  probe.stop(true);
  return port;
};

// Each cluster directory records the pid of the test process that started it in
// an `owner` file, so a later run can tell a cluster whose run was killed from
// one still in use.
const CLUSTER_PREFIX = 'heimdall-pg-';
const OWNER_FILE = 'owner';

const startCluster = async (dir: string, owner: number) => {
  await writeFile(join(dir, OWNER_FILE), String(owner));
  const data = join(dir, 'data');
  const port = freePort();
  await run('initdb', ['--auth=trust', '--username=postgres', '--no-sync', '--pgdata', data]);
  await run('pg_ctl', [
    'start',
    '--pgdata',
    data,
    '--log',
    join(dir, 'server.log'),
    '--wait',
    '--options',
    `-c listen_addresses=127.0.0.1 -c port=${String(port)} -c unix_socket_directories='${dir}' -c fsync=off`,
  ]);
  return {
    stop: () => stopCluster(dir),
    url: new URL(`postgres://postgres@127.0.0.1:${String(port)}/postgres`),
  };
};

// Whether the server a data directory's `postmaster.pid` names still runs.
const serverRuns = async (data: string) => {
  let pid: string | undefined;
  try {
    [pid] = (await readFile(join(data, 'postmaster.pid'), 'utf8')).split('\n');
  } catch {
    return false;
  }
  const ps = Bun.spawn(['ps', '-o', 'comm=', '-p', String(pid)], { stderr: 'ignore' });
  const command = (await new Response(ps.stdout).text()).trim();
  await ps.exited;
  return command.endsWith('postgres');
};

const stopCluster = async (dir: string) => {
  const data = join(dir, 'data');
  if (await serverRuns(data)) {
    try {
      await run('pg_ctl', ['stop', '--pgdata', data, '--mode', 'immediate']);
    } catch (error) {
      if (await serverRuns(data)) {
        throw error;
      }
    }
  }
  await rm(dir, { force: true, recursive: true });
};

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
};

const ownerOf = async (dir: string) => {
  try {
    if ((await lstat(dir)).uid !== process.getuid?.()) {
      return undefined;
    }
    const owner = Number.parseInt(await readFile(join(dir, OWNER_FILE), 'utf8'), 10);
    return Number.isNaN(owner) ? undefined : owner;
  } catch {
    return undefined;
  }
};

const stopIfOrphaned = async (dir: string) => {
  const owner = await ownerOf(dir);
  if (owner === undefined || isAlive(owner)) {
    return;
  }
  try {
    await stopCluster(dir);
  } catch (error) {
    console.warn(`Could not stop the orphaned test cluster in ${dir}: ${String(error)}`);
  }
};

const stopOrphanedClusters = async (root: string) => {
  const entries = await readdir(root, { withFileTypes: true });
  await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && entry.name.startsWith(CLUSTER_PREFIX))
      .map((entry) => stopIfOrphaned(join(root, entry.name))),
  );
};

const startThrowawayCluster = async (): Promise<URL> => {
  await stopOrphanedClusters(tmpdir());
  const dir = await mkdtemp(join(tmpdir(), CLUSTER_PREFIX));
  try {
    const cluster = await startCluster(dir, process.pid);
    stopThrowawayCluster = cluster.stop;
    return cluster.url;
  } catch (error) {
    await rm(dir, { force: true, recursive: true });
    throw error;
  }
};

const testServer = () => {
  const configured = process.env.HEIMDALL_TEST_DATABASE_URL;
  server ??=
    configured === undefined || configured === ''
      ? startThrowawayCluster()
      : Promise.resolve(new URL(configured));
  return server;
};

// Starts the test server, if it is not running, so a file whose first test is
// timed can pay for `initdb` in `beforeAll`: `beforeAll(startTestServer, 60_000)`.
export const startTestServer = async () => {
  await testServer();
};

// Starts the test server if needed and returns its base connection URL, so a
// multi-process test runner can share one throwaway cluster across shards.
export const testServerUrl = () => testServer();

const SHARED_APP = 'heimdall_shared';

// A single migrated template database cloned with CREATE DATABASE ... TEMPLATE
// whenever a test asks for a fresh migrated database, avoiding re-running all
// migrations per test.
let template: Promise<{ name: string; serverUrl: URL }> | undefined;

const migratedTemplate = () => {
  template ??= (async () => {
    const serverUrl = await testServer();
    const name = `heimdall_tpl_${crypto.randomUUID().replaceAll('-', '')}`;
    const admin = new SQL(serverUrl.href, { max: 1 });
    try {
      await admin.unsafe(`CREATE DATABASE ${name}`);
      await admin.unsafe(`ALTER DATABASE ${name} SET TimeZone TO 'America/New_York'`);
      const url = new URL(serverUrl);
      url.pathname = `/${name}`;
      const sql = new SQL(url.href, { max: 1 });
      try {
        await migrate(sql);
      } finally {
        await sql.close();
      }
      // Ensure no lingering connection blocks CREATE DATABASE ... TEMPLATE.
      await admin.unsafe(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${name}' AND pid <> pg_backend_pid()`,
      );
      return { name, serverUrl };
    } catch (error) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => undefined);
      template = undefined;
      throw error;
    } finally {
      await admin.close();
    }
  })();
  return template;
};

const cloneTemplate = async () => {
  const { name: templateName, serverUrl } = await migratedTemplate();
  const name = `heimdall_test_${crypto.randomUUID().replaceAll('-', '')}`;
  const admin = new SQL(serverUrl.href, { max: 1 });
  await admin.unsafe(`CREATE DATABASE ${name} TEMPLATE ${templateName}`);
  try {
    // Database-level settings are not copied by CREATE DATABASE ... TEMPLATE.
    await admin.unsafe(`ALTER DATABASE ${name} SET TimeZone TO 'America/New_York'`);
  } catch (error) {
    await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.close();
    throw error;
  }
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  const sql = new SQL(url.href);
  return {
    sql,
    url,
    [Symbol.asyncDispose]: async () => {
      await sql.close();
      await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.close();
    },
  };
};

const openSharedPool = (url: URL) => {
  const raw = new SQL(url.href, { connection: { application_name: SHARED_APP } });
  const pool = new Proxy(raw, {
    get: (target, property) => {
      if (property === 'close') {
        return (...args: Parameters<SQL['close']>) => {
          sharedDirty = true;
          return target.close(...args);
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { pool, raw };
};

// A migrated database kept to be reused across tests, with the reset script
// that returns its tables and sequences to the post-migration state.
const createShared = async () => {
  const db = await cloneTemplate();
  await db.sql.close();
  const own = new SQL(db.url.href, { max: 1 });
  const tables: { name: string }[] = await own`
    SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
    WHERE schemaname NOT LIKE 'pg\\_%' AND schemaname <> 'information_schema'
      AND tablename <> 'schema_migrations'`;
  const sequences: { name: string; restart: string }[] = await own`
    SELECT format('%I.%I', schemaname, sequencename) AS name,
           CASE WHEN last_value IS NULL THEN 'RESTART'
                ELSE format('RESTART WITH %s', last_value + increment_by) END AS restart
    FROM pg_sequences
    WHERE schemaname NOT LIKE 'pg\\_%'`;
  const seeds = await Promise.all(
    tables.map(async ({ name }) => {
      const [row]: { rows: string | null }[] = await own.unsafe(
        `SELECT quote_literal(json_agg(t)::text) AS rows FROM ${name} t`,
      );
      return row?.rows == null
        ? []
        : [
            `INSERT INTO ${name} OVERRIDING SYSTEM VALUE SELECT * FROM json_populate_recordset(NULL::${name}, ${row.rows})`,
          ];
    }),
  );
  // Forbid permanent transactional DDL on the shared database so forgetting
  // `{ fresh: true }` fails at the offending test instead of corrupting a later
  // file (non-transactional DDL such as `CREATE INDEX CONCURRENTLY` can still
  // leave an invalid index behind). Temporary tables (`pg_temp*`) stay allowed,
  // and `reset` opts in via `heimdall.allow_ddl`.
  try {
    await own.unsafe(`
      BEGIN;
      SET LOCAL heimdall.allow_ddl = 'on';
      CREATE FUNCTION public._heimdall_forbid_shared_ddl() RETURNS event_trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF current_setting('heimdall.allow_ddl', true) = 'on' THEN
          RETURN;
        END IF;
        IF EXISTS (
          SELECT 1 FROM pg_event_trigger_ddl_commands()
          WHERE schema_name IS NULL OR schema_name NOT LIKE 'pg\\_temp%'
        ) THEN
          RAISE EXCEPTION 'DDL (%) on the shared test database is forbidden; pass { fresh: true } to migratedDatabase() or startHub()', tg_tag;
        END IF;
      END;
      $$;
      CREATE FUNCTION public._heimdall_forbid_shared_drop() RETURNS event_trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF current_setting('heimdall.allow_ddl', true) = 'on' THEN
          RETURN;
        END IF;
        IF EXISTS (
          SELECT 1 FROM pg_event_trigger_dropped_objects()
          WHERE NOT is_temporary
        ) THEN
          RAISE EXCEPTION 'DDL (%) on the shared test database is forbidden; pass { fresh: true } to migratedDatabase() or startHub()', tg_tag;
        END IF;
      END;
      $$;
      CREATE EVENT TRIGGER _heimdall_forbid_shared_ddl ON ddl_command_end
        EXECUTE FUNCTION public._heimdall_forbid_shared_ddl();
      CREATE EVENT TRIGGER _heimdall_forbid_shared_drop ON sql_drop
        EXECUTE FUNCTION public._heimdall_forbid_shared_drop();
      COMMIT;
    `);
  } catch (error) {
    await own.close().catch(() => undefined);
    await db[Symbol.asyncDispose]().catch(() => undefined);
    throw error;
  }
  const reset = [
    // End any extra connections an earlier test opened (leaving the reused shared pool intact).
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
     WHERE datname = current_database() AND pid <> pg_backend_pid() AND application_name <> '${SHARED_APP}'`,
    'BEGIN',
    "SET LOCAL heimdall.allow_ddl = 'on'",
    'SET LOCAL session_replication_role = replica',
    `DO $$
     DECLARE
       name text;
       filled text[] := '{}';
       holds boolean;
     BEGIN
       FOREACH name IN ARRAY ARRAY[${tables.map(({ name }) => `'${name.replaceAll("'", "''")}'`).join(', ')}] LOOP
         EXECUTE format('SELECT EXISTS (SELECT FROM %s)', name) INTO holds;
         IF holds THEN filled := filled || name; END IF;
       END LOOP;
       IF cardinality(filled) > 0 THEN
         EXECUTE 'TRUNCATE ' || array_to_string(filled, ', ') || ' CASCADE';
       END IF;
     END $$`,
    ...sequences.map(({ name, restart }) => `ALTER SEQUENCE ${name} ${restart}`),
    ...seeds.flat(),
    'COMMIT',
  ].join(';\n');
  const { pool, raw } = openSharedPool(db.url);
  return { db, own, pool, raw, reset };
};

type Shared = Awaited<ReturnType<typeof createShared>>;
let shared: Promise<Shared> | undefined;
let sharedInUse = false;
let sharedDirty = false;
let sharedClaim = 0;

const dropShared = async () => {
  const pending = shared;
  shared = undefined;
  sharedDirty = false;
  const current = await pending?.catch(() => undefined);
  await current?.raw.close({ timeout: 0 }).catch(() => undefined);
  await current?.own.close().catch(() => undefined);
  await current?.db[Symbol.asyncDispose]().catch(() => undefined);
};

class ReleasedDuringSetupError extends Error {
  constructor() {
    super('The test ended before its migrated database was ready.');
    this.name = 'ReleasedDuringSetupError';
  }
}

// A database migrated to the current schema, holding only what migrating seeds:
// `await using db = await migratedDatabase()`. Tests reuse one such database
// and its connection pool, reset between tests. Any test that modifies schema
// (DDL), depends on fresh planner statistics, or runs concurrently with another
// database must pass `{ fresh: true }`.
export const migratedDatabase = async ({ fresh = false }: { fresh?: boolean } = {}) => {
  if (fresh || sharedInUse) {
    return cloneTemplate();
  }
  sharedInUse = true;
  const claim = ++sharedClaim;
  const holds = () => {
    if (sharedClaim !== claim) {
      throw new ReleasedDuringSetupError();
    }
  };
  try {
    let created = false;
    if (shared === undefined) {
      shared = createShared();
      created = true;
    }
    const current = await shared;
    holds();
    if (!created) {
      if (sharedDirty) {
        sharedDirty = false;
        await current.own.unsafe(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
           WHERE datname = current_database() AND pid <> pg_backend_pid()`,
        );
        const reopened = openSharedPool(current.db.url);
        current.pool = reopened.pool;
        current.raw = reopened.raw;
      }
      await current.own.unsafe(current.reset);
    }
    holds();
    const { pool } = current;
    return {
      sql: pool,
      url: current.db.url,
      [Symbol.asyncDispose]: async () => {
        if (sharedClaim === claim) {
          sharedInUse = false;
        }
      },
    };
  } catch (error) {
    if (sharedClaim !== claim) {
      throw error;
    }
    await dropShared();
    sharedInUse = false;
    throw error;
  }
};

// Releases the shared database when a test ends without disposing it (e.g., on
// timeout), closing its pool so the next test starts cleanly.
export const releaseSharedDatabase = async () => {
  sharedClaim += 1;
  if (!sharedInUse) {
    return;
  }
  sharedInUse = false;
  sharedDirty = true;
  const current = await shared?.catch(() => undefined);
  await current?.raw.close({ timeout: 0 }).catch(() => undefined);
};

// Stops the throwaway cluster, if this run started one, after dropping the
// shared and template databases.
export const stopTestServer = async () => {
  await dropShared();
  const pendingTemplate = template;
  template = undefined;
  const tpl = await pendingTemplate?.catch(() => undefined);
  if (tpl !== undefined) {
    const admin = new SQL(tpl.serverUrl.href, { max: 1 });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${tpl.name} WITH (FORCE)`).catch(() => undefined);
    await admin.close().catch(() => undefined);
  }
  const stop = stopThrowawayCluster;
  stopThrowawayCluster = undefined;
  server = undefined;
  await stop?.();
};

// A fresh, empty database that drops itself when disposed:
// `await using db = await testDatabase()`.
export const testDatabase = async () => {
  const serverUrl = await testServer();
  const name = `heimdall_test_${crypto.randomUUID().replaceAll('-', '')}`;
  const admin = new SQL(serverUrl.href, { max: 1 });
  await admin.unsafe(`CREATE DATABASE ${name}`);
  try {
    // A zone with DST, so nothing passes only because the session happens to be UTC.
    await admin.unsafe(`ALTER DATABASE ${name} SET TimeZone TO 'America/New_York'`);
  } catch (error) {
    await admin.unsafe(`DROP DATABASE ${name}`);
    await admin.close();
    throw error;
  }
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  const sql = new SQL(url.href);
  return {
    sql,
    url,
    [Symbol.asyncDispose]: async () => {
      await sql.close();
      await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.close();
    },
  };
};

// A query's rows as a plain array. Bun types an awaited query as its rows
// together with the result's metadata, which a matcher's expected value lacks.
export const plainRows = async <Row extends object>(query: PromiseLike<Row[]>): Promise<Row[]> => [
  ...(await query),
];
