import { beforeAll, expect, test } from 'bun:test';

import { migrate, MIGRATIONS } from './migrations.ts';
import type { Migration } from './migrations.ts';
import { migratedDatabase, startTestServer, testDatabase } from './testing/postgres.ts';

// A test run on its own would otherwise pay for `initdb` within its timeout.
beforeAll(startTestServer, 60_000);

test('migrate brings an empty database to the latest version', async () => {
  await using db = await testDatabase();

  const applied = await migrate(db.sql);

  expect(applied).toEqual(MIGRATIONS.map((m) => m.version));
});

test('migrate applies nothing to a database already at the latest version', async () => {
  await using db = await migratedDatabase();

  expect(await migrate(db.sql)).toEqual([]);
});

test('concurrent migrations apply each version once', async () => {
  await using db = await testDatabase();

  const [first, second] = await Promise.all([migrate(db.sql), migrate(db.sql)]);

  expect([...first, ...second].toSorted((a, b) => a - b)).toEqual(MIGRATIONS.map((m) => m.version));
});

test('a write to the fetched price table marks its models from their first day, and one that changes nothing marks none', async () => {
  await using db = await migratedDatabase();
  await db.sql`DELETE FROM stale_ranges`;
  await db.sql`
    INSERT INTO fetched_model_prices (model, valid_from, input_per_mtok, output_per_mtok, context_window)
    VALUES ('m', '2026-01-01T00:00:00Z', 1, 2, 1000), ('n', '2026-01-01T00:00:00Z', 1, 2, 1000)
  `;
  await db.sql`DELETE FROM fetched_model_prices WHERE model = 'absent'`;
  expect(
    await db.sql`SELECT models, repriced, since, stretches, totals, until FROM stale_ranges`,
  ).toEqual([
    {
      models: ['m', 'n'],
      repriced: true,
      since: new Date('2026-01-01T00:00:00Z'),
      stretches: false,
      totals: false,
      until: null,
    },
  ]);
});

test('only insight.requests reads the price tables, and no function does', async () => {
  await using db = await migratedDatabase();
  const views: { view: string }[] = await db.sql`
    SELECT DISTINCT v.oid::regclass::text AS view
    FROM pg_depend d
    JOIN pg_rewrite w ON w.oid = d.objid
    JOIN pg_class v ON v.oid = w.ev_class
    WHERE d.refobjid IN ('model_prices'::regclass, 'fetched_model_prices'::regclass)
      AND v.oid NOT IN ('model_prices'::regclass, 'fetched_model_prices'::regclass)
    ORDER BY 1
  `;
  const functions: { name: string }[] = await db.sql`
    SELECT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
      AND p.prosrc LIKE '%model\\_prices%'
  `;
  expect(views).toEqual([{ view: 'insight.requests' }]);
  expect(functions).toEqual([]);
});

test('scale observations made before limits existed keep their values without retrospective levels', async () => {
  await using db = await testDatabase();
  await migrate(
    db.sql,
    MIGRATIONS.filter(({ version }) => version <= 60),
  );
  await db.sql`INSERT INTO scale_daily (day,statistic,observed_at,value,quality)
    VALUES ('2026-12-12','max_requests',now(),40000,'complete')`;
  await migrate(db.sql);
  expect(
    await db.sql`SELECT value,unit,level,warning_limit,alert_limit,level_since,level_observed_at,changed_from FROM scale_daily`,
  ).toEqual([
    {
      alert_limit: null,
      changed_from: null,
      level: 'unevaluated',
      level_observed_at: null,
      level_since: null,
      unit: null,
      value: 40000,
      warning_limit: null,
    },
  ]);
});

test('a client from before an upgrade keeps the grants it had and gains none', async () => {
  await using db = await testDatabase();
  // The last migration before retention windows could be changed.
  await migrate(
    db.sql,
    MIGRATIONS.filter(({ version }) => version <= 76),
  );
  // Every grant there was.
  const held = [
    'silence',
    'delivery_test',
    'pairing_codes',
    'unpair',
    'condition_limits',
    'configuration_document',
    'delivery_settings',
    'prices',
  ];
  await db.sql`
    INSERT INTO clients (name, name_key, token_hash, creator_device, creator_name, created_at, grants)
    VALUES ('agent', 'agent', '\\x00', 1, 'Desk Firefox', now(), ${held}::text[])`;
  await migrate(db.sql);
  expect(await db.sql`SELECT grants FROM clients`).toEqual([{ grants: held }]);
});

// Released before this rule, and an applied migration is never edited. A new
// migration raises the timeout instead of joining this list.
const RELEASED_WITHOUT_RAISE = [21, 55];

// The versions that rewrite rows from the Session archive without raising the
// statement timeout first. Reads each migration's own text: a run would not
// show it, as one transaction carries an earlier migration's raise into the
// next. A function's body is left out, since defining it moves no rows. A
// statement reads the archive when it names one of its tables, or a
// `computed_session_*` view or function.
const backfillsWithoutRaise = (migrations: readonly Migration[]) =>
  migrations
    .filter(({ sql }) => {
      const run = sql
        .replaceAll(/--[^\n]*/g, '')
        .replaceAll(/AS \$(\w*)\$[\s\S]*?\$\1\$/g, '')
        .split(';');
      const backfill = run.findIndex(
        (statement) =>
          /\b(INSERT INTO|UPDATE \w+(\s+\w+)?\s+SET|DELETE FROM|TABLE \w+( ON COMMIT DROP)? AS)\b/.test(
            statement,
          ) &&
          /\b(projected|stored_session|computed_session)_\w+/.test(
            statement.replace(/\bINSERT INTO \w+/, ''),
          ),
      );
      const raise = run.findIndex((statement) => /SET LOCAL statement_timeout/.test(statement));
      return backfill !== -1 && (raise === -1 || raise > backfill);
    })
    .map(({ version }) => version);

test('a migration that backfills from the Session archive raises the statement timeout itself', () => {
  expect(backfillsWithoutRaise(MIGRATIONS)).toEqual(RELEASED_WITHOUT_RAISE);

  // The rule finds the three whose raise production needed.
  const withoutRaises = MIGRATIONS.map(({ sql, version }) => ({
    sql: sql.replaceAll(/SET LOCAL statement_timeout[^;]*;/g, ''),
    version,
  }));
  expect(backfillsWithoutRaise(withoutRaises)).toEqual(expect.arrayContaining([52, 54, 58]));
});
