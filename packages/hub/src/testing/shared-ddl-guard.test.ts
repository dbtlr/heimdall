import { beforeAll, expect, test } from 'bun:test';

import { failure } from './hub.ts';
import { migratedDatabase, startTestServer } from './postgres.ts';

beforeAll(startTestServer, 60_000);

test('the shared test database refuses permanent DDL, allows temporary tables, and leaves { fresh: true } open to DDL', async () => {
  await using db = await migratedDatabase();

  // Temporary tables are allowed on the shared database, provided the test drops
  // them before releasing the pooled connection.
  await db.sql.unsafe(`
    CREATE TEMPORARY TABLE scratch_check AS SELECT 1 AS n;
    DROP TABLE scratch_check;
  `);

  const alterError = await failure(
    db.sql`ALTER TABLE scale_daily RENAME COLUMN level TO old_level`,
  );
  expect(alterError).toBeInstanceOf(Error);
  expect((alterError as Error).message).toContain('{ fresh: true }');

  const dropError = await failure(db.sql`DROP TABLE hub_status`);
  expect(dropError).toBeInstanceOf(Error);
  expect((dropError as Error).message).toContain('{ fresh: true }');

  // Both rejected statements rolled back, so the schema is still intact.
  expect(await db.sql`SELECT level FROM scale_daily LIMIT 0`).toEqual([]);
  expect(await db.sql`SELECT version FROM hub_status LIMIT 0`).toEqual([]);

  // A fresh database cloned from the template carries no guard and allows DDL.
  await using fresh = await migratedDatabase({ fresh: true });
  await fresh.sql`ALTER TABLE scale_daily RENAME COLUMN level TO old_level`;
  expect(await fresh.sql`SELECT old_level FROM scale_daily LIMIT 0`).toEqual([]);
});
