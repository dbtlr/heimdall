import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { join } from 'node:path';

import { tempStateDir } from '../testing/fixtures.ts';
import { MAX_STOPS_PER_SERVICE, openStopLog } from './stop-log.ts';
import type { StopFacts } from './stop-log.ts';

const DAY = 86_400_000;
const T = Date.parse('2026-10-24T02:00:00Z');

const facts = (stoppedAt: number | null, startedAt: number | null): StopFacts => ({
  exitStatus: startedAt === null ? 1 : 0,
  restarts: 0,
  result: startedAt === null ? 'exit-code' : 'success',
  running: startedAt !== null,
  startedAt: startedAt ?? T - DAY,
  stoppedAt,
});

const setup = async (dir: { path: string }, maxStopsPerService = MAX_STOPS_PER_SERVICE) => {
  let now = T;
  const stops = await openStopLog({ maxStopsPerService, now: () => now, stateDir: dir.path });
  const observe = (seen: StopFacts) =>
    stops.observe({ boot: 'b', checkedAt: now, facts: seen, key: 'proxy', service: 'proxy' });
  observe(facts(null, T - DAY));
  return {
    advance: (ms: number) => {
      now += ms;
    },
    observe,
    stops,
  };
};

test('retains unsettled stops for 7 days, caps per-Service count, and still ends >7-day ongoing stops (normally or on reboot)', async () => {
  await using dir1 = await tempStateDir();
  const s1 = await setup(dir1);
  s1.observe(facts(T, T + 1000));
  s1.advance(7 * DAY - 1);
  expect(s1.stops.pending().stops).toHaveLength(1);
  s1.advance(2);
  expect(s1.stops.pending().stops).toEqual([]);
  s1.stops.close();

  await using dir2 = await tempStateDir();
  const s2 = await setup(dir2, 3);
  for (let i = 0; i <= 3; i += 1) {
    s2.observe(facts(T + i * 1000, T + i * 1000 + 500));
  }
  const capped = s2.stops.pending().stops;
  expect(capped).toHaveLength(3);
  expect(capped[0]?.stoppedAt).toBe(T + 1000);
  s2.stops.close();

  // Ongoing stop >7 days ends normally or on new boot.
  await using dir3 = await tempStateDir();
  const s3 = await setup(dir3);
  s3.observe(facts(T, null));
  s3.stops.pending().settle();
  s3.advance(8 * DAY);
  s3.observe(facts(T, T + 8 * DAY));
  expect(s3.stops.pending().stops).toMatchObject([
    { ongoing: false, startedAt: T + 8 * DAY, stoppedAt: T },
  ]);
  s3.stops.close();

  await using dir4 = await tempStateDir();
  const s4 = await setup(dir4);
  s4.observe(facts(T, null));
  s4.stops.pending().settle();
  s4.advance(8 * DAY);
  s4.stops.observe({
    boot: 'b2',
    checkedAt: T,
    facts: facts(null, T + 8 * DAY),
    key: 'proxy',
    service: 'proxy',
  });
  expect(s4.stops.pending().stops).toMatchObject([
    { ongoing: false, startedAt: null, stoppedAt: T },
  ]);
  s4.stops.close();
});

test('updates ongoing stops on result/exitStatus changes, keeps prior cause on null updates, suppresses unchanged, and handles in-flight end', async () => {
  await using dir = await tempStateDir();
  const { observe, stops } = await setup(dir);
  observe({ ...facts(T, null), exitStatus: 0, result: 'success' });
  stops.pending().settle();

  // Unchanged ongoing stop sends nothing.
  observe({ ...facts(T, null), exitStatus: 0, result: 'success' });
  expect(stops.pending().stops).toEqual([]);

  // New result or new exitStatus updates and marks pending.
  observe({ ...facts(T, null), exitStatus: 9, result: 'timeout' });
  expect(stops.pending().stops).toMatchObject([
    { exitStatus: 9, ongoing: true, result: 'timeout' },
  ]);
  stops.pending().settle();

  observe({ ...facts(T, null), exitStatus: 2, result: 'timeout' });
  expect(stops.pending().stops).toMatchObject([{ exitStatus: 2, ongoing: true }]);
  stops.pending().settle();

  // Null result/exitStatus keeps previous cause and sends nothing until stop ends.
  observe({ ...facts(T, null), exitStatus: null, result: null });
  expect(stops.pending().stops).toEqual([]);

  // Stop ending while a pending Report is in flight stays pending after settle().
  observe({ ...facts(T, null), exitStatus: 1, result: 'exit-code' });
  const carried = stops.pending();
  observe(facts(T, T + 60_000));
  carried.settle();
  expect(carried.stops).toMatchObject([{ ongoing: true }]);
  expect(stops.pending().stops).toMatchObject([
    { exitStatus: 1, ongoing: false, result: 'exit-code', startedAt: T + 60_000, stoppedAt: T },
  ]);
  stops.close();
});

test('deduplicates legacy pre-unique stop logs on open', async () => {
  await using dir = await tempStateDir();
  const old = new Database(join(dir.path, 'stops.sqlite'), { create: true });
  old.run(
    'CREATE TABLE stops (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, service TEXT NOT NULL, stopped_at INTEGER NOT NULL, started_at INTEGER, ongoing INTEGER NOT NULL, restarts INTEGER NOT NULL, result TEXT, exit_status INTEGER, revision INTEGER NOT NULL, settled INTEGER NOT NULL DEFAULT 0, changed_at INTEGER NOT NULL)',
  );
  const insert = old.query(
    "INSERT INTO stops (key, service, stopped_at, started_at, ongoing, restarts, revision, changed_at) VALUES ('proxy', 'proxy', ?, ?, 0, 0, 1, ?)",
  );
  insert.run(T, T + 5000, T);
  insert.run(T, T + 7000, T);
  old.close();

  const stops = await openStopLog({ now: () => T, stateDir: dir.path });
  expect(stops.pending().stops).toMatchObject([{ startedAt: T + 7000, stoppedAt: T }]);
  stops.close();
});
