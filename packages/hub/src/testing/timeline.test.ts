import { beforeAll, expect, test } from 'bun:test';

import { PARSERS, projectTranscripts } from '../projection.ts';
import { refreshSessionInsight } from '../stored-insight.ts';
import { migratedDatabase, startTestServer } from './postgres.ts';
import { seedParsers, timeline } from './timeline.ts';

// A test run on its own would otherwise pay for `initdb` within its timeout.
beforeAll(startTestServer, 60_000);

test('a Hub running its passes on a seeded database keeps the seeded Sessions listed', async () => {
  await using db = await migratedDatabase();
  await db.sql`INSERT INTO systems (name, last_seen_at) VALUES ('laptop-1', now())`;
  await seedParsers(db.sql);
  const { addSession } = timeline(Date.parse('2026-10-01T12:00:00Z'));
  // One per parser the Hub runs, so a new one is covered too.
  const seeded = PARSERS.map(({ harness }) => harness).toSorted();
  for (const harness of seeded) {
    // oxlint-disable-next-line no-await-in-loop -- a few fixture Sessions.
    await addSession(db.sql, { harness, id: harness, requests: [0, 60] });
  }

  for (let pass = 0; pass < 3; pass += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one pass after another, as a Hub runs them.
    await projectTranscripts(db.sql);
    // oxlint-disable-next-line no-await-in-loop -- after the parse pass it follows.
    await refreshSessionInsight(db.sql, { budgetMs: Number.POSITIVE_INFINITY });
  }

  const listed: { session_id: string }[] = await db.sql`
    SELECT session_id FROM insight.sessions ORDER BY session_id
  `;
  expect(listed.map((row) => row.session_id)).toEqual(seeded);
});
