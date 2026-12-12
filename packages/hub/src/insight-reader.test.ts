import { beforeAll, describe, expect, test } from 'bun:test';

import { SQL } from 'bun';

import { grantInsightReader, INSIGHT_READER_ROLE } from './insight-reader.ts';
import { configArgs, hubConfig, invoke } from './testing/cli.ts';
import { migratedDatabase, startTestServer } from './testing/postgres.ts';

beforeAll(startTestServer, 60_000);

type Db = Awaited<ReturnType<typeof migratedDatabase>>;

const loginRole = async (db: Db, name: string) => {
  const password = crypto.randomUUID();
  await db.sql.unsafe(`CREATE ROLE ${name} LOGIN PASSWORD '${password}'`);
  const url = new URL(db.url);
  url.username = name;
  url.password = password;
  return new SQL(url.href);
};

const testRole = async (db: Db) => {
  const name = `heimdall_reader_${crypto.randomUUID().replaceAll('-', '')}`;
  const sql = await loginRole(db, name);
  return {
    name,
    sql,
    [Symbol.asyncDispose]: async () => {
      await sql.close();
      await db.sql.unsafe(`DROP OWNED BY ${name}`);
      await db.sql.unsafe(`DROP ROLE ${name}`);
    },
  };
};

const insightViews = async (sql: SQL) => {
  const rows: { table_name: string }[] = await sql`
    SELECT table_name FROM information_schema.views WHERE table_schema = 'insight'
    ORDER BY table_name
  `;
  return rows.map((row) => row.table_name);
};

const failureOf = async (statement: Promise<unknown>) => {
  try {
    await statement;
    return undefined;
  } catch (error) {
    return typeof error === 'object' && error !== null && 'errno' in error ? error.errno : error;
  }
};

const INSUFFICIENT_PRIVILEGE = '42501';

const seedSession = async (sql: SQL) => {
  await sql`
    INSERT INTO systems (name, last_seen_at, collector_version, collector_platform, collector_arch)
    VALUES ('laptop-1', now(), '0.1.0', 'darwin', 'arm64')
  `;
  await sql`INSERT INTO current_parsers (harness, version) VALUES ('claude-code', 1)`;
  await sql`
    INSERT INTO projected_sessions (harness, parser_version, system, source, session_id)
    VALUES ('claude-code', 1, 'laptop-1', 'claude-code', 's-1')
  `;
};

describe('grantInsightReader', () => {
  test('lets the role read every insight view and tree function, and refuses reading or writing public tables', async () => {
    await using db = await migratedDatabase({ fresh: true });
    await seedSession(db.sql);
    await using reader = await testRole(db);

    expect(await grantInsightReader(db.sql, reader.name)).toEqual({ kind: 'granted' });
    // Granting again is idempotent.
    expect(await grantInsightReader(db.sql, reader.name)).toEqual({ kind: 'granted' });

    const views = await insightViews(db.sql);
    expect(views).toContain('sessions');
    expect(views).toContain('parse_status');
    for (const view of views) {
      // oxlint-disable-next-line no-await-in-loop -- one view at a time names the one that fails.
      expect(await failureOf(reader.sql.unsafe(`SELECT * FROM insight.${view}`))).toBeUndefined();
    }
    expect([...(await reader.sql`SELECT session_id FROM insight.sessions`)]).toEqual([
      { session_id: 's-1' },
    ]);
    expect([
      ...(await reader.sql`SELECT session_id, depth FROM insight.session_tree('claude-code', 'laptop-1', 'claude-code', 's-1')`),
    ]).toEqual([{ depth: 0, session_id: 's-1' }]);

    // Cannot read raw public tables or hold any write privileges.
    for (const table of ['transcript_chunks', 'transcript_generations', 'projected_sessions']) {
      // oxlint-disable-next-line no-await-in-loop -- one table at a time names the one that passes.
      expect(await failureOf(reader.sql.unsafe(`SELECT * FROM ${table}`))).toBe(
        INSUFFICIENT_PRIVILEGE,
      );
    }
    const writable: { name: string }[] = await db.sql`
      SELECT n.nspname || '.' || c.relname AS name
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('public', 'insight') AND c.relkind IN ('r', 'p', 'v', 'm')
        AND has_table_privilege(${reader.name}, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
    `;
    expect(writable).toEqual([]);
  });

  test("refuses the Hub's own role, a superuser, a member of the Hub's role, and pg_read_all_data", async () => {
    await using db = await migratedDatabase({ fresh: true });
    await using superuser = await testRole(db);
    await db.sql.unsafe(`ALTER ROLE ${superuser.name} SUPERUSER`);
    await using member = await testRole(db);
    const [{ hub } = { hub: '' }]: { hub: string }[] = await db.sql`SELECT current_user AS hub`;
    await db.sql.unsafe(`GRANT ${hub} TO ${member.name}`);
    await using readsAll = await testRole(db);
    await db.sql.unsafe(`GRANT pg_read_all_data TO ${readsAll.name}`);

    expect(await grantInsightReader(db.sql, hub)).toEqual({ kind: 'refused', reason: 'hub' });
    expect(await grantInsightReader(db.sql, superuser.name)).toEqual({
      kind: 'refused',
      reason: 'superuser',
    });
    expect(await grantInsightReader(db.sql, member.name)).toEqual({
      kind: 'refused',
      reason: 'member',
    });
    expect(await grantInsightReader(db.sql, readsAll.name)).toEqual({
      kind: 'refused',
      reason: 'readsAll',
    });
  });

  test('every insight view is a security barrier and insight holds only views', async () => {
    await using db = await migratedDatabase();
    const nonViews: { relname: string }[] = await db.sql`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'insight' AND c.relkind <> 'v'
    `;
    expect(nonViews).toEqual([]);
    const unbarriered: { relname: string }[] = await db.sql`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'insight' AND c.relkind = 'v'
        AND NOT coalesce('security_barrier=true' = ANY (c.reloptions), false)
    `;
    expect(unbarriered).toEqual([]);
  });
});

test('INSIGHT_READER_ROLE accepts plain lowercase names and refuses reserved or unsafe names', () => {
  for (const name of ['heimdall_insight', '_reader', 'r2']) {
    expect([name, INSIGHT_READER_ROLE.test(name)]).toEqual([name, true]);
  }
  for (const name of [
    'public',
    'none',
    'pg_read_all_data',
    'Reader',
    'a-b',
    'a"b',
    '',
    'x'.repeat(64),
  ]) {
    expect([name, INSIGHT_READER_ROLE.test(name)]).toEqual([name, false]);
  }
});

describe('serve', () => {
  test('grants the reader its configuration names after migrations, and refuses invalid names', async () => {
    await using db = await migratedDatabase({ fresh: true });
    await using reader = await testRole(db);
    await using config = await hubConfig(db, [`insight_reader = "${reader.name}"`]);
    let failure: unknown = 'not served';

    const { code, stderr, stdout } = await invoke(['serve', ...configArgs(config)], {
      whileServing: async () => {
        failure = await failureOf(reader.sql`SELECT * FROM insight.sessions`);
      },
    });

    expect(failure).toBeUndefined();
    expect(stdout).toContain(`Granted ${reader.name} read access to the insight views.`);
    expect(stderr).toBe('');
    expect(code).toBe(130);

    await using badConfig = await hubConfig(db, ['insight_reader = "public"']);
    const refused = await invoke(['serve', ...configArgs(badConfig)]);
    expect(refused.stderr).toContain('insight_reader');
    expect(refused.code).toBe(2);
  });
});
