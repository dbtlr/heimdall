import { app } from '../application.ts';
import { MIGRATIONS } from '../migrations.ts';
import type { Migration } from '../migrations.ts';

// The Hub's command line with one more pending migration, which runs until it is
// cancelled, for tests that stop a real Hub process while it migrates. The list
// is read-only by type alone, so adding to it here needs no option in the Hub.
const slow: Migration = {
  sql: 'CREATE TABLE slow (x int); SELECT pg_sleep(60)',
  version: 9999,
};
Object.assign(MIGRATIONS, { [MIGRATIONS.length]: slow });

await app.run();
