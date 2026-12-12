import { describe, expect, test } from 'bun:test';

import {
  ApplicationRecordSchema,
  FilesRecordSchema,
  JobRecordSchema,
  RunRecordSchema,
  ServiceRecordSchema,
} from './records.ts';

const SHA = 'a'.repeat(64);
const JOB = { label: 'l', name: 'j', schedule: [{ hour: 1 }], scheduler: 'launchd' };

const service = (health: string) => ({ health, name: 'api', supervisor: 'none' });
const serviceNamed = (record: object) => ServiceRecordSchema.safeParse({ name: 'api', ...record });
const job = (schedule: object[]) => ({
  name: 'backup',
  schedule,
  scheduler: 'systemd-timer',
  unit: 'backup.timer',
});
const files = (paths: string[]) => ({
  files: paths.map((path) => ({ path, sha256: SHA })),
  name: 'config',
});
const run = { exitStatus: 0, finished: '2026-10-01T03:00:05Z', started: '2026-10-01T03:00:00Z' };
const entryOf = (field: string, value: number) => ({ ...JOB, schedule: [{ [field]: value }] });
const scheduleOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    hour: Math.floor(index / 60),
    minute: index % 60,
  }));
const filesOf = (count: number) => ({
  files: Array.from({ length: count }, (_, index) => ({
    path: `/f${String(index)}`,
    sha256: SHA,
  })),
  name: 'c',
});
const one = (path: string, sha256 = SHA) => ({ files: [{ path, sha256 }], name: 'c' });

// Whether a schema accepts `value`.
const accepts = (schema: { safeParse: (value: unknown) => { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe('a Service record', () => {
  test('validates optional Application name', () => {
    const record = {
      application: 'api-software',
      name: 'api',
      supervisor: 'systemd' as const,
      unit: 'api.service',
    };
    expect(ServiceRecordSchema.parse(record)).toEqual(record);
    expect(serviceNamed({ application: '../api', supervisor: 'none' }).success).toBe(false);
  });

  test('accepts loopback health URLs and refuses non-loopback or malformed ones', () => {
    for (const health of [
      'http://127.0.0.1:8080',
      'http://127.0.0.1:8080/healthz?full=1',
      'http://[::1]:65535/health',
    ]) {
      expect(accepts(ServiceRecordSchema, service(health))).toBe(true);
    }
    for (const health of [
      'http://localhost:8080/health',
      'http://127.0.0.1/health',
      'http://127.0.0.1:65536/health',
      'http://127.0.0.1:0/health',
      'https://127.0.0.1:8080/health',
      'http://127.0.0.1:8080@example.com/',
      'http://10.0.0.5:8080/health',
      'http://127.0.0.1:8080/a b',
    ]) {
      expect(accepts(ServiceRecordSchema, service(health))).toBe(false);
    }
  });

  test('needs the target its supervisor names and refuses unknown fields', () => {
    for (const target of [
      { supervisor: 'systemd', unit: 'api.service' },
      { supervisor: 'systemd-user', unit: 'api.service' },
      { label: 'com.example.api', supervisor: 'launchd' },
      { container: 'api', supervisor: 'docker' },
      { supervisor: 'none' },
    ]) {
      const valid = { name: 's', ...target };
      expect(accepts(ServiceRecordSchema, valid)).toBe(true);
      expect(accepts(ServiceRecordSchema, { ...valid, restart: true })).toBe(false);
    }
    for (const invalid of [
      { supervisor: 'systemd' },
      { supervisor: 'systemd-user' },
      { supervisor: 'docker' },
      { supervisor: 'launchd', unit: 'api.service' },
      { supervisor: 'none', unit: 'api.service' },
      { supervisor: 'pm2' },
    ]) {
      expect(serviceNamed(invalid).success).toBe(false);
    }
  });

  test('validates port bounds', () => {
    for (const [port, accepted] of [
      [0, false],
      [1, true],
      [65_535, true],
      [65_536, false],
      [8080.5, false],
    ] as const) {
      expect(accepts(ServiceRecordSchema, { name: 's', port, supervisor: 'none' })).toBe(accepted);
    }
  });

  test('validates systemd units, launchd labels, and docker container names', () => {
    for (const unit of ['web*', 'web?.service', 'web[12].service', '12345']) {
      expect(accepts(ServiceRecordSchema, { name: 's', supervisor: 'systemd', unit })).toBe(false);
      expect(accepts(ServiceRecordSchema, { name: 's', supervisor: 'systemd-user', unit })).toBe(
        false,
      );
    }
    const refused = ServiceRecordSchema.safeParse({
      name: 's',
      supervisor: 'systemd',
      unit: 'web*',
    });
    expect(JSON.stringify(refused.error?.issues)).toContain(
      'must name one unit: no *, ? or [ and not only digits',
    );
    for (const unit of ['web@1.service', 'v2']) {
      expect(accepts(ServiceRecordSchema, { name: 's', supervisor: 'systemd', unit })).toBe(true);
    }
    expect(
      accepts(ServiceRecordSchema, { label: 'com.example/web', name: 's', supervisor: 'launchd' }),
    ).toBe(false);
    expect(
      accepts(ServiceRecordSchema, { label: 'com.example.*', name: 's', supervisor: 'launchd' }),
    ).toBe(true);
    for (const container of ['my-app.v2', '123', 'a'.repeat(256)]) {
      expect(accepts(ServiceRecordSchema, { container, name: 's', supervisor: 'docker' })).toBe(
        true,
      );
    }
    for (const container of [
      '',
      '.',
      '..',
      '-web',
      'a/b',
      'a:b',
      'a?b',
      'a#b',
      'a%2Fb',
      'web\n',
      'a'.repeat(257),
    ]) {
      expect(accepts(ServiceRecordSchema, { container, name: 's', supervisor: 'docker' })).toBe(
        false,
      );
    }
    expect(
      accepts(ServiceRecordSchema, { name: 's', supervisor: 'systemd', unit: 'a\ud800' }),
    ).toBe(false);
    expect(
      accepts(ServiceRecordSchema, { name: 's', supervisor: 'systemd', unit: 'x'.repeat(257) }),
    ).toBe(false);
  });
});

describe('a job record', () => {
  test('refuses duplicate entries (including Sunday 0/7), empty entries, and empty schedules', () => {
    const result = JobRecordSchema.safeParse(job([{ weekday: 0 }, { weekday: 7 }]));
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([
      'duplicate schedule entry',
    ]);
    expect(JobRecordSchema.safeParse(job([{ hour: 3 }, { hour: 3, minute: 30 }])).success).toBe(
      true,
    );
    expect(JobRecordSchema.safeParse(job([{}])).success).toBe(false);
    expect(JobRecordSchema.safeParse(job([])).success).toBe(false);
  });

  test('validates calendar entry field bounds and schedule count 1 to 100', () => {
    for (const [field, value, accepted] of [
      ['minute', 0, true],
      ['minute', 59, true],
      ['minute', 60, false],
      ['minute', -1, false],
      ['minute', 1.5, false],
      ['hour', 0, true],
      ['hour', 23, true],
      ['hour', 24, false],
      ['hour', -1, false],
      ['day', 0, false],
      ['day', 1, true],
      ['day', 31, true],
      ['day', 32, false],
      ['weekday', 0, true],
      ['weekday', 7, true],
      ['weekday', 8, false],
      ['weekday', -1, false],
      ['month', 0, false],
      ['month', 1, true],
      ['month', 12, true],
      ['month', 13, false],
    ] as const) {
      expect(accepts(JobRecordSchema, entryOf(field, value))).toBe(accepted);
    }
    expect(accepts(JobRecordSchema, { ...JOB, schedule: scheduleOf(1) })).toBe(true);
    expect(accepts(JobRecordSchema, { ...JOB, schedule: scheduleOf(100) })).toBe(true);
    expect(accepts(JobRecordSchema, { ...JOB, schedule: scheduleOf(101) })).toBe(false);
  });

  test('needs its scheduler target, refuses unknown fields, and bounds graceMinutes', () => {
    expect(
      accepts(JobRecordSchema, { name: 'j', schedule: [{ hour: 1 }], scheduler: 'launchd' }),
    ).toBe(false);
    expect(
      accepts(JobRecordSchema, { name: 'j', schedule: [{ hour: 1 }], scheduler: 'systemd-timer' }),
    ).toBe(false);
    expect(accepts(JobRecordSchema, { ...JOB, unit: 'j.timer' })).toBe(false);
    for (const target of [
      { label: 'l', scheduler: 'launchd' },
      { scheduler: 'systemd-timer', unit: 'j.timer' },
    ]) {
      const valid = { name: 'j', schedule: [{ hour: 1 }], ...target };
      expect(accepts(JobRecordSchema, valid)).toBe(true);
      expect(accepts(JobRecordSchema, { ...valid, cron: '0 3 * * *' })).toBe(false);
    }
    expect(accepts(JobRecordSchema, { ...JOB, graceMinutes: 1 })).toBe(true);
    expect(accepts(JobRecordSchema, { ...JOB, graceMinutes: 10_080 })).toBe(true);
    expect(accepts(JobRecordSchema, { ...JOB, graceMinutes: 0 })).toBe(false);
    expect(accepts(JobRecordSchema, { ...JOB, graceMinutes: 10_081 })).toBe(false);
    expect(accepts(JobRecordSchema, { ...JOB, graceMinutes: 90.5 })).toBe(false);
  });
});

describe('a files record', () => {
  test('validates file count 1 to 10,000, unknown fields, and duplicate paths', () => {
    expect(accepts(FilesRecordSchema, filesOf(1))).toBe(true);
    expect(accepts(FilesRecordSchema, filesOf(10_000))).toBe(true);
    expect(accepts(FilesRecordSchema, filesOf(10_001))).toBe(false);
    expect(accepts(FilesRecordSchema, filesOf(0))).toBe(false);
    expect(FilesRecordSchema.safeParse(files(['/etc/a', '/etc/a'])).success).toBe(false);
    expect(
      accepts(FilesRecordSchema, { files: [{ mode: 1, path: '/a', sha256: SHA }], name: 'c' }),
    ).toBe(false);
    expect(accepts(FilesRecordSchema, { ...one('/a'), extra: 1 })).toBe(false);
  });

  test('validates sha256 hashes and 4096-byte path length limit', () => {
    for (const [sha256, accepted] of [
      ['a'.repeat(64), true],
      ['a'.repeat(63), false],
      ['a'.repeat(65), false],
      ['A'.repeat(64), false],
      [`${'a'.repeat(63)}g`, false],
    ] as const) {
      expect(accepts(FilesRecordSchema, one('/a', sha256))).toBe(accepted);
    }
    expect(accepts(FilesRecordSchema, one(`/${'a'.repeat(4095)}`))).toBe(true);
    expect(accepts(FilesRecordSchema, one(`/${'a'.repeat(4096)}`))).toBe(false);
    expect(accepts(FilesRecordSchema, one(`/${'é'.repeat(2047)}a`))).toBe(true);
    expect(accepts(FilesRecordSchema, one(`/${'é'.repeat(2048)}`))).toBe(false);
  });

  test('validates absolute normalized paths and refuses traversal or control characters', () => {
    for (const [path, accepted] of [
      ['/etc/app.conf', true],
      ['/a', true],
      ['/a/.hidden', true],
      ['/a/..b', true],
      ['/', false],
      ['//a', false],
      ['/a/', false],
      ['/a/./b', false],
      ['/a/../b', false],
      ['a/b', false],
      ['etc/app.conf', false],
      ['', false],
      ['/etc/app\n.conf', false],
      ['/a\nb', false],
      ['/a\u0000b', false],
      ['/a\u007fb', false],
      ['/a\ud800b', false],
    ] as const) {
      expect(accepts(FilesRecordSchema, one(path))).toBe(accepted);
    }
  });
});

describe('a run record', () => {
  test('validates start/finish ordering, timestamp format, and exit status bounds', () => {
    expect(accepts(RunRecordSchema, run)).toBe(true);
    expect(accepts(RunRecordSchema, { ...run, finished: run.started })).toBe(true);
    expect(accepts(RunRecordSchema, { ...run, finished: '2026-10-01T02:59:59Z' })).toBe(false);
    expect(accepts(RunRecordSchema, { ...run, started: '2026-10-01T03:00:00.5Z' })).toBe(false);
    expect(accepts(RunRecordSchema, { ...run, started: '2026-10-01T03:00:00+02:00' })).toBe(false);
    for (const [exitStatus, accepted] of [
      [-1, false],
      [0, true],
      [255, true],
      [256, false],
      [1.5, false],
    ] as const) {
      expect(accepts(RunRecordSchema, { ...run, exitStatus })).toBe(accepted);
    }
  });

  test('validates output file names, sizes, and unknown fields', () => {
    for (const [file, sizeBytes, accepted] of [
      ['a.tar.gz', 1, true],
      ['x'.repeat(255), 1, true],
      ['x'.repeat(256), 1, false],
      ['.', 1, false],
      ['..', 1, false],
      ['', 1, false],
      ['...', 1, true],
      ['a/b', 1, false],
      ['a\u0007', 1, false],
      ['é', 1, false],
      ['a b', 1, true],
      ['a.gz', 0, true],
      ['a.gz', -1, false],
      ['a.gz', 1.5, false],
    ] as const) {
      expect(accepts(RunRecordSchema, { ...run, output: { file, sizeBytes } })).toBe(accepted);
    }
    expect(accepts(RunRecordSchema, { ...run, output: { file: 'a', mode: 1, sizeBytes: 1 } })).toBe(
      false,
    );
    expect(accepts(RunRecordSchema, { ...run, host: 'x' })).toBe(false);
  });
});

describe('names and text fields', () => {
  test('validates record names and unknown fields on ApplicationRecord', () => {
    for (const [name, accepted] of [
      ['a', true],
      ['a'.repeat(128), true],
      ['a'.repeat(129), false],
      ['', false],
      ['-a', false],
      ['a.b_c-d', true],
      ['é', false],
    ] as const) {
      expect(accepts(ApplicationRecordSchema, { name, version: '1' })).toBe(accepted);
    }
    expect(accepts(ApplicationRecordSchema, { extra: 1, name: 'app', version: '1.0.0' })).toBe(
      false,
    );
    expect(
      accepts(ApplicationRecordSchema, {
        name: 'app',
        provenance: { by: 'fleet', extra: 1 },
        version: '1.0.0',
      }),
    ).toBe(false);
  });

  test('validates text field lengths, control characters, and lone surrogates', () => {
    const limits = [
      [128, (value: string) => ({ name: 'a', version: value })],
      [256, (value: string) => ({ name: 'a', source: value, version: '1' })],
      [64, (value: string) => ({ name: 'a', provenance: { by: value }, version: '1' })],
      [
        128,
        (value: string) => ({ name: 'a', provenance: { by: 'p', revision: value }, version: '1' }),
      ],
    ] as const;
    for (const [max, record] of limits) {
      expect(accepts(ApplicationRecordSchema, record('x'.repeat(max)))).toBe(true);
      expect(accepts(ApplicationRecordSchema, record('x'.repeat(max + 1)))).toBe(false);
      expect(accepts(ApplicationRecordSchema, record(''))).toBe(false);
    }
    const version = limits[0][1];
    expect(accepts(ApplicationRecordSchema, version('a\u0007b'))).toBe(false);
    expect(accepts(ApplicationRecordSchema, version('a\u007fb'))).toBe(false);
    expect(accepts(ApplicationRecordSchema, version('a\ud800b'))).toBe(false);
    expect(accepts(ApplicationRecordSchema, version('a\u{1f600}b'))).toBe(true);
  });
});
