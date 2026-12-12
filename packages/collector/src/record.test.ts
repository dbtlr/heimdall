import { describe, expect, test } from 'bun:test';
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { openRecords } from './records.ts';
import { invoke } from './testing/cli.ts';
import { tempStateDir } from './testing/fixtures.ts';

const DAY_MS = 86_400_000;
const SHA = 'ab'.repeat(32);

const application = { name: 'webapp', source: 'https://example.com/webapp.tgz', version: '1.4.2' };
const service = {
  health: 'http://127.0.0.1:8080/healthz',
  name: 'webapp',
  port: 8080,
  provenance: { by: 'my-tool', revision: 'abc123' },
  supervisor: 'systemd' as const,
  unit: 'webapp.service',
};
const job = {
  label: 'com.example.backup',
  name: 'backup',
  schedule: [{ hour: 3, minute: 30 }, { weekday: 0 }],
  scheduler: 'launchd',
};
const files = { files: [{ path: '/etc/webapp.conf', sha256: SHA }], name: 'webapp-config' };
const kinds = { application, files, job, service };

const at = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/u, 'Z');
const run = (daysAgo: number, exitStatus = 0) => {
  const started = Math.floor((Date.now() - daysAgo * DAY_MS) / 1000) * 1000;
  return { exitStatus, finished: at(started + 5000), started: at(started) };
};

const pipe = (argv: string[], value: unknown, dir: string) =>
  invoke([...argv, '--state-dir', dir], {
    stdin: typeof value === 'string' ? value : JSON.stringify(value),
  });

const stored = async (dir: string) => {
  const store = await openRecords({ stateDir: dir });
  try {
    return store.read();
  } finally {
    store.close();
  }
};

describe('record', () => {
  test('validates, stores, replaces, links application/service, and honors stateDir & HEIMDALL_STATE_DIR', async () => {
    await using dir = await tempStateDir();
    const stateDir = join(dir.path, 'not', 'yet');

    for (const [kind, body] of Object.entries(kinds)) {
      // oxlint-disable-next-line no-await-in-loop -- sequential CLI invocations.
      const res = await pipe(['record', kind], body, stateDir);
      expect(res.stdout).toBe(`Recorded ${kind} ${body.name}.\n`);
      expect(res.stderr).toBe('');
      expect(res.code).toBe(0);
    }
    expect((await stat(stateDir)).mode & 0o777).toBe(0o700);

    // Replacing same kind+name updates in place without colliding across kinds.
    await pipe(['record', 'application'], { ...application, version: '1.5.0' }, stateDir);
    const after = (await stored(stateDir)).records;
    expect(after.find((r) => r.kind === 'application')?.record).toMatchObject({ version: '1.5.0' });
    expect(after.map(({ kind, name }) => `${kind}:${name}`)).toContain('service:webapp');

    // Service linked to Application survives forgetting Application.
    await using dir2 = await tempStateDir();
    const linked = { ...service, application: application.name };
    expect((await pipe(['record', 'service'], linked, dir2.path)).code).toBe(0);
    expect((await pipe(['record', 'application'], application, dir2.path)).code).toBe(0);
    expect((await pipe(['forget', 'application', application.name], '', dir2.path)).code).toBe(0);
    expect((await stored(dir2.path)).records).toEqual([
      { kind: 'service', name: linked.name, record: linked },
    ]);

    // HEIMDALL_STATE_DIR env var works.
    await using envDir = await tempStateDir();
    const envRes = await invoke(['record', 'application'], {
      env: { HEIMDALL_STATE_DIR: envDir.path },
      stdin: JSON.stringify(application),
    });
    expect(envRes.code).toBe(0);
    expect((await stored(envDir.path)).records).toHaveLength(1);
  });

  test('refuses unknown fields, duplicate schedules, non-objects, bad JSON/values without echoing secrets, empty/TTY/non-UTF-8 input', async () => {
    await using dir = await tempStateDir();
    for (const [kind, body, message] of [
      ['application', { ...application, extra: 1 }, 'extra'],
      ['job', { ...job, schedule: [{ hour: 3, year: 2026 }] }, 'schedule[0]'],
      ['job', { ...job, schedule: [{ hour: 3 }, { hour: 3 }] }, 'duplicate schedule entry'],
      ['application', '[1]', 'expected object'],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- sequential.
      const res = await pipe(['record', kind], body, dir.path);
      expect(res.code).toBe(1);
      expect(res.stdout).toBe('');
      expect(res.stderr).toContain(message);
    }

    const badJson = await pipe(['record', 'application'], '{"name": "SECRET-VALUE"', dir.path);
    expect(badJson.code).toBe(1);
    expect(badJson.stderr).toContain('not valid JSON');
    expect(badJson.stderr).not.toContain('SECRET-VALUE');

    const badVal = await pipe(
      ['record', 'application'],
      { ...application, version: 'SECRET-VALUE\u0007' },
      dir.path,
    );
    expect(badVal.code).toBe(1);
    expect(badVal.stderr).toContain('version');
    expect(badVal.stderr).not.toContain('SECRET-VALUE');

    const empty = await invoke(['record', 'application', '--state-dir', dir.path], {
      stdin: ' \n',
    });
    expect(empty.code).toBe(1);
    expect(empty.stderr).toContain('empty');

    const tty = await invoke(['record', 'application', '--state-dir', dir.path], {
      stdinIsTerminal: true,
    });
    expect(tty.code).toBe(1);
    expect(tty.stderr).toContain('Pipe a JSON record');

    const nonUtf8 = Buffer.concat([
      Buffer.from('{"name": "webapp", "version": "1'),
      Buffer.from([195, 40]),
      Buffer.from('"}'),
    ]);
    const utf8Res = await invoke(['record', 'application', '--state-dir', dir.path], {
      stdin: nonUtf8,
    });
    expect(utf8Res.code).toBe(1);
    expect(utf8Res.stderr).toContain('not valid UTF-8');
    expect(await stored(dir.path)).toMatchObject({ records: [], runs: [] });
  });

  test('enforces 1 MiB input cap, escapes control chars in keys, caps problem list at 10, truncates long problems, and refuses uncreatable stateDir', async () => {
    await using dir = await tempStateDir();
    const json = JSON.stringify(application);
    const padded = (extra: number) => json + ' '.repeat(1024 * 1024 - json.length + extra);
    expect((await pipe(['record', 'application'], padded(0), dir.path)).code).toBe(0);
    const over = await pipe(['record', 'application'], padded(1), dir.path);
    expect(over.code).toBe(1);
    expect(over.stderr).toContain('1 MiB');

    const esc = await pipe(
      ['record', 'application'],
      '{"name": "webapp", "version": "1", "a\u009b[31mb": 1}',
      dir.path,
    );
    expect(esc.code).toBe(1);
    expect(esc.stderr).toContain('Unrecognized key');
    expect(esc.stderr).toContain(String.raw`"a\u009b[31mb"`);

    const manyBad = await pipe(
      ['record', 'files'],
      {
        ...files,
        files: Array.from({ length: 13 }, (_, index) => ({
          path: `/f${String(index)}`,
          sha256: 'x',
        })),
      },
      dir.path,
    );
    expect(manyBad.code).toBe(1);
    expect(manyBad.stderr.match(/files\[\d+\]\.sha256/gu)).toHaveLength(10);
    expect(manyBad.stderr).toContain('and 3 more');

    const longKey = 'k'.repeat(300);
    const longRes = await pipe(
      ['record', 'application'],
      { ...application, [longKey]: 1 },
      dir.path,
    );
    expect(longRes.code).toBe(1);
    expect(longRes.stderr).not.toContain(longKey);
    const line = longRes.stderr.split('\n').find((candidate) => candidate.includes('Unrecognized'));
    expect(line?.trim()).toMatch(/^the record: Unrecognized key: "k+\.\.\.$/u);
    expect(line?.trim()).toHaveLength(203);

    await writeFile(join(dir.path, 'a-file'), '');
    const badDir = await pipe(
      ['record', 'application'],
      application,
      join(dir.path, 'a-file', 'x'),
    );
    expect(badDir.code).toBe(1);
    expect(badDir.stderr).toContain('state directory');
  });
});

describe('record run', () => {
  test('stores and replaces runs for recorded jobs, handles expired runs, and refuses unknown/invalid jobs or bad runs', async () => {
    await using dir = await tempStateDir();

    const noJob = await pipe(['record', 'run', 'backup'], run(1), dir.path);
    expect(noJob.code).toBe(1);
    expect(noJob.stderr).toContain('No job backup is recorded');

    const badName = await pipe(['record', 'run', '../x'], run(1), dir.path);
    expect(badName.code).toBe(1);
    expect(badName.stderr).toContain('name');

    await pipe(['record', 'job'], job, dir.path);
    const badFinish = await pipe(
      ['record', 'run', 'backup'],
      { ...run(1), finished: at(Date.now() - 3 * DAY_MS) },
      dir.path,
    );
    expect(badFinish.code).toBe(1);
    expect(badFinish.stderr).toContain('finished');

    const first = { ...run(1), output: { file: 'backup-1.tar.gz', sizeBytes: 2048 } };
    const storedRes = await pipe(['record', 'run', 'backup'], first, dir.path);
    expect(storedRes.code).toBe(0);
    expect(storedRes.stdout).toBe(`Recorded run of backup started ${first.started}.\n`);

    await pipe(['record', 'run', 'backup'], { ...first, exitStatus: 1 }, dir.path);
    expect((await stored(dir.path)).runs).toEqual([
      { job: 'backup', run: { ...first, exitStatus: 1 } },
    ]);

    const old = run(120, 1);
    const expired = await pipe(['record', 'run', 'backup'], old, dir.path);
    expect(expired.code).toBe(0);
    expect(expired.stdout).toBe(
      `Run of backup started ${old.started} is older than 90 days and was not kept.\n`,
    );
    expect((await stored(dir.path)).runs).toHaveLength(1);
  });
});

describe('forget', () => {
  test('removes recorded items, cascades job runs, succeeds when absent, and rejects invalid/missing names', async () => {
    await using dir = await tempStateDir();

    const ghost = await invoke(['forget', 'application', 'ghost', '--state-dir', dir.path]);
    expect(ghost.code).toBe(0);
    expect(ghost.stdout).toBe('No application ghost is recorded.\n');

    await pipe(['record', 'application'], application, dir.path);
    await pipe(['record', 'application'], { ...application, name: 'other' }, dir.path);
    const forgot = await invoke([
      'forget',
      'application',
      application.name,
      '--state-dir',
      dir.path,
    ]);
    expect(forgot.code).toBe(0);
    expect(forgot.stdout).toBe(`Forgot application ${application.name}.\n`);
    expect((await stored(dir.path)).records.map((entry) => entry.name)).toEqual(['other']);

    await pipe(['record', 'job'], job, dir.path);
    await pipe(['record', 'job'], { ...job, name: 'sync' }, dir.path);
    await pipe(['record', 'run', 'backup'], run(1), dir.path);
    await pipe(['record', 'run', 'sync'], run(1), dir.path);
    await invoke(['forget', 'job', 'backup', '--state-dir', dir.path]);
    expect((await stored(dir.path)).runs.map(({ job: name }) => name)).toEqual(['sync']);

    const badName = await invoke(['forget', 'application', 'a/b', '--state-dir', dir.path]);
    expect(badName.code).toBe(1);
    expect(badName.stderr).toContain('name');

    const missing = await invoke(['forget', 'application', '--state-dir', dir.path]);
    expect(missing.code).toBe(2);
  });
});
