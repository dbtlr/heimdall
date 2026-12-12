import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { filesRecordDigest } from '@heimdall/schema';
import type { ChecksSection, FilesRecord } from '@heimdall/schema';

import { openRecords } from '../records.ts';
import type { RecordStore } from '../records.ts';
import { tempStateDir } from '../testing/fixtures.ts';
import { createChecks, RECHECK_MS } from './loop.ts';

const sha = (content: string) => new Bun.CryptoHasher('sha256').update(content).digest('hex');
const START = Date.parse('2026-10-10T08:00:00Z');

const record = (name: string, files: Record<string, string>): FilesRecord => ({
  files: Object.entries(files).map(([path, content]) => ({ path, sha256: sha(content) })),
  name,
});

const section = async (
  records: FilesRecord[],
  files: { path: string; record: string; since: number; state: string }[] = [],
) => ({
  fileRecords: await Promise.all(
    records.map(async (r) => ({ digest: await filesRecordDigest(r), record: r.name })),
  ),
  files,
});

const fileRecordsOf = (checks: ChecksSection | undefined) =>
  checks !== undefined && 'fileRecords' in checks ? checks.fileRecords : undefined;
const filesOf = (checks: ChecksSection | undefined) =>
  checks !== undefined && 'files' in checks ? checks.files : undefined;

const setup = async (
  dir: { path: string },
  { open, signal }: { open?: () => Promise<RecordStore>; signal?: AbortSignal } = {},
) => {
  const warnings: string[] = [];
  let now = START;
  const checks = createChecks({
    log: { info: () => 0, warn: (m) => warnings.push(m) },
    now: () => now,
    open: open ?? (() => openRecords({ stateDir: join(dir.path, 'state') })),
    ...(signal === undefined ? {} : { signal }),
  });
  const elsewhere = async (change: (store: RecordStore) => void) => {
    const other = await openRecords({ stateDir: join(dir.path, 'state') });
    change(other);
    other.close();
  };
  const at = (name: string) => join(dir.path, name);
  await mkdir(at('etc'));
  return {
    advance: (ms: number) => {
      now += ms;
    },
    at,
    checks,
    elsewhere,
    now: () => now,
    warnings,
  };
};

const insertRaw = (dir: { path: string }, row: { body: unknown; kind: string; name: string }) => {
  const db = new Database(join(dir.path, 'state', 'records.sqlite'));
  db.run('INSERT INTO records (kind, name, body) VALUES (?, ?, ?)', [
    row.kind,
    row.name,
    JSON.stringify(row.body),
  ]);
  db.close();
};

test('tracks drifted/missing/restored files, since timestamps, forgotten records, and ignores unrecorded files', async () => {
  await using dir = await tempStateDir();
  const c = await setup(dir);
  expect(c.checks.latest()).toBeUndefined();
  await c.checks.tick();
  expect(c.checks.latest()).toEqual({ fileRecords: [], files: [] });

  await writeFile(c.at('etc/a.conf'), 'one');
  await writeFile(c.at('etc/b.conf'), 'two');
  await writeFile(c.at('etc/manifest.json'), '{"files": []}');
  const app = record('app', {
    [c.at('etc/a.conf')]: 'one',
    [c.at('etc/b.conf')]: 'two',
  });
  await c.elsewhere((store) => {
    store.put('files', app);
    store.put('application', { name: 'webapp', version: '1.0.0' });
  });
  await c.checks.tick();
  expect(c.checks.latest()).toEqual(await section([app]));

  // Unrecorded file deletion has no effect; recorded drift & deletion are tracked with since.
  await rm(c.at('etc/manifest.json'));
  await writeFile(c.at('etc/a.conf'), 'changed');
  await rm(c.at('etc/b.conf'));
  c.advance(RECHECK_MS);
  await c.checks.tick();
  const driftedAt = c.now();
  expect(c.checks.latest()).toEqual(
    await section(
      [app],
      [
        { path: c.at('etc/a.conf'), record: 'app', since: driftedAt, state: 'drifted' },
        { path: c.at('etc/b.conf'), record: 'app', since: driftedAt, state: 'missing' },
      ],
    ),
  );

  // State stays missing -> keeps since; restored -> leaves list; forgotten -> leaves fileRecords.
  c.advance(RECHECK_MS);
  await writeFile(c.at('etc/a.conf'), 'one');
  await c.checks.tick();
  expect(c.checks.latest()).toEqual(
    await section(
      [app],
      [{ path: c.at('etc/b.conf'), record: 'app', since: driftedAt, state: 'missing' }],
    ),
  );

  await c.elsewhere((store) => store.forget('files', 'app'));
  await c.checks.tick();
  expect(c.checks.latest()).toEqual(await section([]));
  c.checks.close();
});

test('rehashes immediately on files record change, skips before RECHECK_MS on unrelated writes, and preserves object identity while idle', async () => {
  await using dir = await tempStateDir();
  const c = await setup(dir);
  await writeFile(c.at('etc/a.conf'), 'one');
  const app = record('app', { [c.at('etc/a.conf')]: 'one' });
  await c.elsewhere((store) => {
    store.put('files', app);
    store.put('job', {
      name: 'backup',
      schedule: [{ hour: 3 }],
      scheduler: 'systemd-timer',
      unit: 'backup.timer',
    });
  });
  await c.checks.tick();
  const first = c.checks.latest();
  await writeFile(c.at('etc/a.conf'), 'changed');

  // Idle tick, run, application, or identical files record do not trigger rehash before RECHECK_MS.
  await c.checks.tick();
  await c.elsewhere((store) =>
    store.putRun('backup', {
      exitStatus: 0,
      finished: '2026-10-10T03:00:09Z',
      started: '2026-10-10T03:00:00Z',
    }),
  );
  await c.checks.tick();
  await c.elsewhere((store) => store.put('application', { name: 'webapp', version: '1.0.0' }));
  await c.checks.tick();
  await c.elsewhere((store) => store.put('files', app));
  await c.checks.tick();
  expect(c.checks.latest()).toBe(first);

  // Advancing RECHECK_MS runs a fresh pass and detects drift.
  c.advance(RECHECK_MS);
  await c.checks.tick();
  expect(c.checks.latest()).not.toBe(first);
  expect(c.checks.latest()).toEqual(
    await section(
      [app],
      [{ path: c.at('etc/a.conf'), record: 'app', since: c.now(), state: 'drifted' }],
    ),
  );
  c.checks.close();
});

test('skips renamed/damaged rows with one warning, honors AbortSignal, and retries unopenable stores', async () => {
  await using dir1 = await tempStateDir();
  const controller = new AbortController();
  const c1 = await setup(dir1, { signal: controller.signal });
  await writeFile(c1.at('etc/a.conf'), 'changed');
  const ok = record('app', { [c1.at('etc/a.conf')]: 'one' });
  await c1.elsewhere((store) => store.put('files', ok));
  insertRaw(dir1, {
    body: record('other', { [c1.at('etc/b.conf')]: 'x' }),
    kind: 'files',
    name: 'renamed',
  });
  insertRaw(dir1, {
    body: { files: 'not a list', name: 'damaged' },
    kind: 'files',
    name: 'damaged',
  });

  await c1.checks.tick();
  c1.advance(RECHECK_MS);
  await c1.checks.tick();
  const settled = c1.checks.latest();
  expect(fileRecordsOf(settled)).toEqual((await section([ok])).fileRecords);
  expect(filesOf(settled)).toHaveLength(1);
  expect(c1.warnings).toEqual([expect.stringContaining('"renamed"')]);

  // Aborted pass replaces nothing.
  controller.abort();
  c1.advance(RECHECK_MS);
  await c1.checks.tick();
  expect(c1.checks.latest()).toBe(settled);
  c1.checks.close();

  // Unopenable store warns once and retries on next tick.
  await using dir2 = await tempStateDir();
  let failing = true;
  const c2 = await setup(dir2, {
    open: () =>
      failing
        ? Promise.reject(new Error('disk is full'))
        : openRecords({ stateDir: join(dir2.path, 'state') }),
  });
  await c2.checks.tick();
  await c2.checks.tick();
  failing = false;
  await c2.checks.tick();
  c2.checks.close();
  expect(c2.warnings).toEqual(['Could not read the records to check: disk is full']);
  expect(c2.checks.latest()).toEqual(await section([]));
});
