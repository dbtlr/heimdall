import { beforeAll, expect, test } from 'bun:test';

import { NOW, pruneVitals, startHub, testRetention, timeline } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';

import { hasRawFrom, readRetention, readRetentionReach } from './retention.ts';
import { readSnapshot } from './snapshot.ts';
import { readVitalsWindow } from './vitals-window.ts';

// A test run on its own would otherwise pay for `initdb` within its timeout.
beforeAll(async () => {
  const h = await startHub();
  await h.db[Symbol.asyncDispose]();
}, 60_000);

const MINUTE = 60;
const DAY = 86_400;
const { addVitals, at } = timeline(NOW);

const store = (h: Hub, field: string, value: number | null, version = 2) =>
  h.db.sql.begin(async (tx) => {
    await tx`
      INSERT INTO hub_settings (area, system, field, value, origin, actor_kind, set_at)
      VALUES ('retention', '', ${field}, ${value === null ? null : String(value)}::text::jsonb,
        'set', 'cli', ${new Date(NOW)})
      ON CONFLICT (area, system, field) DO UPDATE SET value = excluded.value`;
    await tx`UPDATE hub_settings_areas SET version = ${version} WHERE area = 'retention'`;
  });

const withStatus = (h: Hub) => h.db.sql`
  INSERT INTO hub_status (version, started_at, delivery_configured, last_runs)
  VALUES ('test', ${new Date(NOW)}, false, '{}')`;

const pruneAt = (h: Hub, rawVitalsDays: number) =>
  pruneVitals(h.db.sql, { now: NOW, windows: () => ({ rawVitalsDays, rollupDays: 365 }) });

test('a reader goes by the active windows, then the stored ones, then the built-in ones', async () => {
  await using h = await startHub();
  const windows = async () => (await readRetention(h.db.sql)).windows;
  expect(await windows()).toEqual({ rawVitalsDays: 14, rollupDays: 365 });
  await store(h, 'rawVitalsDays', 30);
  expect(await windows()).toEqual({ rawVitalsDays: 30, rollupDays: 365 });

  await withStatus(h);
  await testRetention(h.db.sql).start();
  // Stored now, and the running Hub has not taken it up.
  await store(h, 'rawVitalsDays', 7, 3);
  expect(await windows()).toEqual({ rawVitalsDays: 30, rollupDays: 365 });
  // An older Hub that started since recorded none.
  await h.db.sql`UPDATE hub_status SET started_at = ${new Date(NOW + 1)}`;
  expect(await windows()).toEqual({ rawVitalsDays: 7, rollupDays: 365 });
});

test('after a window grew, samples that the shorter one pruned are not asked for', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems (name) VALUES ('server-1')`;
  for (const day of [20, 10, 1]) {
    // oxlint-disable-next-line no-await-in-loop -- a few fixture rows.
    await addVitals(sql, 'server-1', -day * DAY);
  }
  await pruneAt(h, 14);
  await store(h, 'rawVitalsDays', 30);
  const has = (day: number) =>
    hasRawFrom(sql, { from: at(-day * DAY).getTime(), now: NOW, system: 'server-1' });
  expect([await has(20), await has(10), await has(5)]).toEqual([false, true, true]);

  const around = await readVitalsWindow(sql, {
    from: at(-20 * DAY - 10 * MINUTE).getTime(),
    limits: undefined,
    now: NOW,
    platform: undefined,
    system: 'server-1',
    to: at(-20 * DAY + 10 * MINUTE).getTime(),
  });
  expect(around).toMatchObject({ source: 'rollups' });
  expect(around.points).toHaveLength(1);
});

test('a late sample from before the pruned ones does not vouch for them', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems (name) VALUES ('server-1')`;
  await addVitals(sql, 'server-1', -20 * DAY);
  await addVitals(sql, 'server-1', -DAY);
  await pruneAt(h, 14);
  await store(h, 'rawVitalsDays', 30);
  await addVitals(sql, 'server-1', -25 * DAY);
  const from = at(-21 * DAY).getTime();
  expect(await hasRawFrom(sql, { from, now: NOW, system: 'server-1' })).toBe(false);
});

test('each day and week back from now counts its rows, and the oldest says since when', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems (name) VALUES ('laptop-1'), ('server-1')`;
  await addVitals(sql, 'server-1', -3 * DAY);
  await addVitals(sql, 'server-1', -DAY - 3600);
  await addVitals(sql, 'laptop-1', -MINUTE);
  await addVitals(sql, 'server-1', -MINUTE);
  await addVitals(sql, 'server-1', -20 * DAY);
  await pruneAt(h, 14);

  expect(await readRetentionReach(sql, { now: NOW })).toMatchObject({
    raw: { bars: [1, 1, 2], oldestAt: at(-3 * DAY).toISOString() },
    rollups: { bars: [1, 0, 4], oldestAt: at(-20 * DAY).toISOString() },
  });
});

test('a Hub upgrade that brings the counts mid-read leaves them out, not empty', async () => {
  await using h = await startHub({ fresh: true });
  const { sql } = h.db;
  await sql`INSERT INTO systems (name) VALUES ('server-1')`;
  await addVitals(sql, 'server-1', -MINUTE);
  // A Hub too old to keep counts, whose upgrade commits the table with its rows.
  await sql.unsafe('CREATE TABLE counts AS TABLE kept_vitals; DROP TABLE kept_vitals CASCADE');

  const reach = await readSnapshot(sql, async (tx) => {
    await tx`SELECT count(*) FROM systems`;
    await sql.unsafe('CREATE TABLE kept_vitals AS TABLE counts');
    return readRetentionReach(tx, { now: NOW });
  });
  expect(reach).toBeUndefined();
});
