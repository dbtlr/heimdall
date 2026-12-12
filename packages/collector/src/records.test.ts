import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { JobRecord } from '@heimdall/schema';

import { openRecords } from './records.ts';
import { tempStateDir } from './testing/fixtures.ts';

const DAY_MS = 86_400_000;
const START = Date.parse('2026-01-01T00:00:00Z');

const job: JobRecord = {
  name: 'backup',
  schedule: [{ hour: 3 }],
  scheduler: 'systemd-timer',
  unit: 'backup.timer',
};

const run = (day: number, exitStatus = 0) => ({
  exitStatus,
  finished: new Date(START + day * DAY_MS + 5000).toISOString().replace('.000Z', 'Z'),
  started: new Date(START + day * DAY_MS).toISOString().replace('.000Z', 'Z'),
});

const stored = async (stateDir: string) => {
  const store = await openRecords({ stateDir });
  try {
    return store.read();
  } finally {
    store.close();
  }
};

test('prunes runs older than 90 days per job, keeps latest success forever, and reports putRun outcomes', async () => {
  await using dir = await tempStateDir();
  let now = START;
  const store = await openRecords({ now: () => now, stateDir: dir.path });
  store.put('job', job);
  store.put('job', { ...job, name: 'sync' });
  store.putRun('backup', run(0, 1));
  store.putRun('backup', run(1, 1));
  store.putRun('sync', run(0, 1));

  now = START + 90 * DAY_MS;
  store.putRun('backup', run(90, 1));
  const atNinety = store
    .read()
    .runs.filter((r) => r.job === 'backup')
    .map((e) => e.run.started);
  now = START + 91 * DAY_MS + 1;
  store.putRun('backup', run(91, 1));
  const afterNinety = store
    .read()
    .runs.filter((r) => r.job === 'backup')
    .map((e) => e.run.started);

  // Recording backup does not prune sync; latest success survives 200 days.
  expect(store.read().runs.some((r) => r.job === 'sync')).toBe(true);
  expect(atNinety).toEqual([run(0).started, run(1).started, run(90).started]);
  expect(afterNinety).toEqual([run(90).started, run(91).started]);

  store.putRun('backup', run(1));
  store.putRun('backup', run(2));
  now = START + 200 * DAY_MS;
  expect([
    store.putRun('ghost', run(199)),
    store.putRun('backup', run(199, 1)),
    store.putRun('backup', run(10, 1)),
  ]).toEqual(['no job', 'kept', 'expired']);
  expect(
    store
      .read()
      .runs.filter((r) => r.job === 'backup')
      .map((e) => e.run.started),
  ).toEqual([run(2).started, run(199).started]);
  store.close();
});

test('persists across opens, preserves runs on job re-record, and keeps unreadable rows visible', async () => {
  await using dir = await tempStateDir();
  const first = await openRecords({ stateDir: dir.path });
  first.put('application', { name: 'fine', version: '1' });
  first.put('job', job);
  first.putRun('backup', run(0));
  expect(first.read().unreadable).toEqual({ records: [], runs: [] });
  first.close();

  const second = await openRecords({ stateDir: dir.path });
  second.put('job', { ...job, schedule: [{ hour: 4 }] });
  second.close();

  const db = new Database(join(dir.path, 'records.sqlite'));
  const insert = db.query('INSERT INTO records (kind, name, body) VALUES (?, ?, ?)');
  insert.run('application', 'newer', JSON.stringify({ channel: 'x', name: 'newer', version: '2' }));
  insert.run('widget', 'future', JSON.stringify({ name: 'future' }));
  insert.run('files', 'broken', '{not json');
  db.query(
    'INSERT INTO runs (job, started, startedMs, exitStatus, body) VALUES (?, ?, ?, ?, ?)',
  ).run(
    'backup',
    '2026-01-02T00:00:00Z',
    Date.parse('2026-01-02T00:00:00Z'),
    0,
    '{"surprise":true}',
  );
  db.close();

  const read = await stored(dir.path);
  expect(read.records).toEqual([
    { kind: 'application', name: 'fine', record: { name: 'fine', version: '1' } },
    { kind: 'job', name: 'backup', record: { ...job, schedule: [{ hour: 4 }] } },
  ]);
  expect(read.runs).toHaveLength(1);
  expect(read.unreadable).toEqual({
    records: [
      { kind: 'application', name: 'newer' },
      { kind: 'files', name: 'broken' },
      { kind: 'widget', name: 'future' },
    ],
    runs: [{ job: 'backup', started: '2026-01-02T00:00:00Z' }],
  });
});

test('heldRuns skips mismatched bodies and survives forget+re-record races against in-flight settle()', async () => {
  await using dir = await tempStateDir();
  const store = await openRecords({ stateDir: dir.path });
  store.put('job', job);
  store.putRun('backup', run(0));
  store.putRun('backup', run(0));
  const inFlight = store.heldRuns();
  store.forget('job', 'backup');
  store.put('job', job);
  store.putRun('backup', run(0));
  inFlight.settle();
  expect(store.heldRuns().runs).toEqual([{ ...run(0), job: 'backup' }]);
  store.close();

  const db = new Database(join(dir.path, 'records.sqlite'));
  db.query(
    'INSERT INTO runs (job, started, startedMs, exitStatus, body) VALUES (?, ?, ?, ?, ?)',
  ).run('backup', run(1).started, Date.parse(run(1).started), 0, JSON.stringify(run(2)));
  db.close();

  const reader = await openRecords({ stateDir: dir.path });
  const first = reader.heldRuns();
  const again = reader.heldRuns();
  reader.close();
  expect(first.runs).toEqual([{ ...run(0), job: 'backup' }]);
  expect(first.skipped).toEqual([{ job: 'backup', started: run(1).started }]);
  expect(again.skipped).toEqual([]);
});

test('latestRuns returns latest run & success, ignores older damaged runs, and marks unreadable latest/success jobs', async () => {
  await using dir = await tempStateDir();
  const store = await openRecords({ now: () => START + 10 * DAY_MS, stateDir: dir.path });
  for (const name of ['backup', 'sync', 'idle', 'tidy', 'bad-success']) {
    store.put('job', { ...job, name });
  }
  for (const day of [3, 1, 4]) {
    store.putRun('backup', run(day, day === 4 ? 1 : 0));
  }
  store.putRun('sync', run(2, 1));
  store.putRun('tidy', run(1));
  store.putRun('tidy', run(2));
  store.putRun('tidy', run(3));
  store.putRun('bad-success', run(1));
  store.putRun('bad-success', run(2, 1));
  store.close();

  const db = new Database(join(dir.path, 'records.sqlite'));
  // Damage older non-latest runs of tidy (must NOT affect latestRuns/readRecords).
  db.query('UPDATE runs SET body = $body WHERE job = $job AND startedMs < $cutoff').run({
    $body: '{not json',
    $cutoff: START + 3 * DAY_MS,
    $job: 'tidy',
  });
  // Damage latest success of bad-success while its latest run is valid.
  db.query('UPDATE runs SET body = $body WHERE job = $job AND started = $started').run({
    $body: '{not json',
    $job: 'bad-success',
    $started: run(1).started,
  });
  db.close();

  const reopened = await openRecords({ stateDir: dir.path });
  expect(reopened.latestRuns()).toEqual({
    jobs: [
      { job: 'backup', latestRun: run(4, 1), latestSuccess: run(3) },
      { job: 'sync', latestRun: run(2, 1), latestSuccess: null },
      { job: 'tidy', latestRun: run(3), latestSuccess: run(3) },
    ],
    unreadable: ['bad-success'],
  });
  expect(reopened.readRecords().unreadable).toEqual([]);
  reopened.close();
});

const HOLDER = `
import { Database } from 'bun:sqlite';
const [path, holdMs] = process.argv.slice(1);
const db = new Database(path);
db.run('BEGIN IMMEDIATE');
db.query("INSERT INTO records (kind, name, body) VALUES ('application', 'held', ?)").run(JSON.stringify({ name: 'held', version: '1' }));
console.log('locked');
await new Promise((resolve) => setTimeout(resolve, Number(holdMs)));
db.run('COMMIT');
`;

test('uses WAL mode and waits for another process holding the write lock', async () => {
  await using dir = await tempStateDir();
  const store = await openRecords({ stateDir: dir.path });
  store.put('job', job);

  const db = new Database(join(dir.path, 'records.sqlite'));
  expect(db.query<{ journal_mode: string }, []>('PRAGMA journal_mode').get()?.journal_mode).toBe(
    'wal',
  );
  db.close();

  const child = Bun.spawn(
    [process.execPath, '-e', HOLDER, join(dir.path, 'records.sqlite'), '80'],
    { stdout: 'pipe' },
  );
  await child.stdout.getReader().read();

  expect(store.putRun('backup', run(0))).toBe('kept');
  expect(store.forget('application', 'held')).toBe(true);
  await child.exited;
  const read = store.read();
  store.close();
  expect(read.runs).toHaveLength(1);
  expect(read.records.map(({ name }) => name)).toEqual(['backup']);
});

const openFiles = async () => (await readdir('/dev/fd')).length;
const openFails = async (stateDir: string) => {
  try {
    (await openRecords({ stateDir })).close();
    return false;
  } catch {
    return true;
  }
};

test('corrupt or wrong-schema records files fail to open without leaking file descriptors', async () => {
  for (const make of [
    async (path: string) => Bun.write(path, 'this is not a database'),
    async (path: string) => {
      const db = new Database(path, { create: true });
      db.run('CREATE TABLE records (x TEXT)');
      db.close();
    },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- isolated FD measurement.
    await using dir = await tempStateDir();
    // oxlint-disable-next-line no-await-in-loop -- isolated FD measurement.
    await make(join(dir.path, 'records.sqlite'));
    // oxlint-disable-next-line no-await-in-loop -- isolated FD measurement.
    const before = await openFiles();
    for (let i = 0; i < 5; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential.
      expect(await openFails(dir.path)).toBe(true);
    }
    // oxlint-disable-next-line no-await-in-loop -- isolated FD measurement.
    expect(await openFiles()).toBe(before);
  }
});
