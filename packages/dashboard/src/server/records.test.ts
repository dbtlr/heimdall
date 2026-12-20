import { describe, expect, test } from 'bun:test';

import {
  NOW,
  push,
  report,
  startHub,
  storeReport,
  storeToken,
  unpair,
} from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import { RecordsReadSchema } from '@heimdall/schema';
import type {
  JobRecord,
  JobRuns,
  MirroredRecord,
  RunRecord,
  ServiceRecord,
} from '@heimdall/schema';

import { Route } from '../routes/api.v1.records.ts';
import { readFleetGlance } from './fleet-overview.ts';
import { recordsAnswer } from './records.ts';

const YEAR = 365 * 24 * 60 * 60 * 1000;

const WEBAPP: ServiceRecord = { name: 'webapp', supervisor: 'systemd', unit: 'webapp.service' };
const DB: ServiceRecord = { name: 'db', supervisor: 'none' };
const BACKUP: JobRecord = {
  label: 'com.example.backup',
  name: 'backup',
  schedule: [{ hour: 3, minute: 30 }],
  scheduler: 'launchd',
};

const service = (record: ServiceRecord): MirroredRecord => ({
  kind: 'service',
  name: record.name,
  record,
});
const set = (records: object[], unreadable: { kind: string; name: string }[] = []) => ({
  records,
  unreadable,
});
const run = (started: string, exitStatus = 0): RunRecord => ({
  exitStatus,
  finished: new Date(Date.parse(started) + 60_000).toISOString().replace('.000Z', 'Z'),
  started,
});
const FAILED = run('2026-10-05T03:30:00Z', 1);
const SUCCEEDED = run('2026-10-06T03:30:00Z');
const runs = (
  jobs: { job: string; latestRun: object; latestSuccess: object | null }[],
  unreadable: string[] = [],
) => ({ jobs, unreadable });
const failing = (job: string): JobRuns => ({ job, latestRun: FAILED, latestSuccess: null });
const passing = (job: string): JobRuns => ({ job, latestRun: SUCCEEDED, latestSuccess: SUCCEEDED });
const jobsOf = (entry: Awaited<ReturnType<typeof entryOf>>) =>
  entry?.runs && 'jobs' in entry.runs ? entry.runs.jobs : undefined;

const CONF = {
  path: '/etc/webapp/webapp.conf',
  record: 'webapp-config',
  state: 'drifted',
} as const;
const DIR = { path: '/etc/webapp', record: 'webapp-config', state: 'unreadable' } as const;
const sentCheck = (
  file: { path: string; record: string; state: string },
  since = NOW - 60_000,
) => ({
  ...file,
  since,
});
const WEB = {
  check: 'supervisor',
  detail: 'ActiveState=active',
  service: 'web',
  state: 'up',
} as const;
const sentService = (
  check: { check: string; detail: string; service: string; state: string },
  since = NOW - 60_000,
) => ({ ...check, since });

let sampleTime = NOW;
const send = async (
  h: Hub,
  {
    checks,
    records,
    runs: sentRuns,
    sentAt = NOW,
    system = 'laptop-1',
    timeZone,
  }: {
    checks?: unknown;
    records?: unknown;
    runs?: unknown;
    sentAt?: number;
    system?: string;
    timeZone?: string;
  },
) => {
  sampleTime += 15_000;
  const token = system === 'laptop-1' ? 'laptop-token' : 'server-token';
  const response = await push(
    h.hub,
    {
      ...report(system, [sampleTime]),
      sentAt,
      ...(checks === undefined ? {} : { checks }),
      ...(records === undefined ? {} : { records }),
      ...(sentRuns === undefined ? {} : { runs: sentRuns }),
      ...(timeZone === undefined ? {} : { timeZone }),
    },
    { token },
  );
  expect(response.status).toBe(200);
};

const ask = (h: Hub, query = '', onError: (error: unknown) => void = () => undefined) =>
  recordsAnswer({
    database: () => Promise.resolve(h.db.sql),
    onError,
    url: new URL(`http://dashboard.test/api/v1/records${query}`),
  });

const read = async (h: Hub, query = '') => {
  const response = await ask(h, query);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('application/json');
  return RecordsReadSchema.parse(await response.json()).systems;
};

const entryOf = async (h: Hub, system = 'laptop-1') =>
  (await read(h)).find((entry) => entry.system === system);

describe('records mirroring', () => {
  test('stores, sorts by kind/name, isolates per System, handles empty sets, and keeps prior records on omission', async () => {
    await using h = await startHub();
    h.clock.now = NOW + 2500;

    await send(h, {
      records: set([service(WEBAPP), { kind: 'job', name: 'backup', record: BACKUP }, service(DB)]),
      sentAt: NOW + 1000,
    });
    await send(h, { records: set([]), system: 'server-1' });
    await send(h, { sentAt: NOW + 60_000 });

    const laptop = await entryOf(h);
    expect(laptop).toMatchObject({
      paired: true,
      receivedAt: new Date(NOW + 2500).toISOString(),
      sentAt: new Date(NOW + 1000).toISOString(),
      system: 'laptop-1',
      unreadable: [],
    });
    expect(
      laptop && 'records' in laptop && laptop.records?.map((r) => `${r.kind}/${r.name}`),
    ).toEqual(['job/backup', 'service/db', 'service/webapp']);
    expect(await entryOf(h, 'server-1')).toMatchObject({ records: [], unreadable: [] });
  });

  test('replaces sets by sentAt (ignoring older, accepting same-moment and post-bad-clock) and handles overBudget', async () => {
    await using h = await startHub();
    h.clock.now = NOW + 2000;
    await send(h, { records: set([service(WEBAPP), service(DB)]), sentAt: NOW + 1000 });
    await send(h, { records: set([service(DB)]), sentAt: NOW });
    expect(await entryOf(h)).toMatchObject({ records: [service(DB), service(WEBAPP)] });

    await send(h, { records: set([service(DB)]), sentAt: NOW + 1000 });
    expect(await entryOf(h)).toMatchObject({ records: [service(DB)] });

    await send(h, { records: set([service(WEBAPP)]), sentAt: NOW + 10 * YEAR });
    h.clock.now = NOW + 60_000;
    await send(h, { records: { overBudget: { bytes: 9_000_000 } }, sentAt: NOW + 60_000 });
    expect(await entryOf(h)).toMatchObject({
      overBudget: { bytes: 9_000_000 },
      sentAt: new Date(NOW + 60_000).toISOString(),
    });

    await send(h, { records: set([service(WEBAPP)]), sentAt: NOW + 61_000 });
    expect(await entryOf(h)).toMatchObject({ records: [service(WEBAPP)] });
  });

  test('strips unknown fields, tracks Collector and Hub unreadable records, and sanitizes NUL bytes', async () => {
    await using h = await startHub();
    await send(h, {
      records: set(
        [
          { ...service(WEBAPP), record: { ...WEBAPP, newerField: 'x' } },
          { kind: 'se\0cret', name: 'vault', record: { name: 'vault' } },
        ],
        [{ kind: 'job', name: 'backup' }],
      ),
    });

    expect(await entryOf(h)).toMatchObject({
      records: [service(WEBAPP)],
      unreadable: [
        { kind: 'job', name: 'backup' },
        { kind: 'se\uFFFDcret', name: 'vault' },
      ],
    });
  });
});

describe('runs and timeZone mirroring', () => {
  test('stores runs with latestSuccess, sorts by code unit, isolates Systems, and keeps prior runs on omission', async () => {
    await using h = await startHub();
    h.clock.now = NOW + 2500;
    await send(h, {
      runs: runs([
        { job: 'b', latestRun: FAILED, latestSuccess: SUCCEEDED },
        failing('a-c'),
        failing('B'),
        passing('a_b'),
      ]),
      sentAt: NOW + 1000,
    });
    await send(h, { runs: runs([]), system: 'server-1' });
    await send(h, { sentAt: NOW + 60_000 });

    const entry = await entryOf(h);
    expect(entry?.runs).toMatchObject({
      receivedAt: new Date(NOW + 2500).toISOString(),
      sentAt: new Date(NOW + 1000).toISOString(),
      unreadable: [],
    });
    expect(jobsOf(entry)?.map((j) => j.job)).toEqual(['B', 'a-c', 'a_b', 'b']);
    expect(jobsOf(entry)?.find((j) => j.job === 'b')).toEqual({
      job: 'b',
      latestRun: FAILED,
      latestSuccess: SUCCEEDED,
    });
    expect(await entryOf(h, 'server-1')).toMatchObject({ runs: { jobs: [], unreadable: [] } });
  });

  test('enforces run sentAt ordering, handles overBudget independently of records, and marks unreadable jobs', async () => {
    await using h = await startHub();
    h.clock.now = NOW + 2000;
    await send(h, { records: set([service(WEBAPP)]), sentAt: NOW + 1000 });
    await send(h, {
      runs: runs(
        [
          {
            job: 'backup',
            latestRun: { ...SUCCEEDED, newerField: 'x' },
            latestSuccess: { ...SUCCEEDED, newerField: 'x' },
          },
          { job: 'bad', latestRun: { exitStatus: 'unknown' }, latestSuccess: null },
        ],
        ['collector-bad'],
      ),
      sentAt: NOW,
    });

    expect(await entryOf(h)).toMatchObject({
      records: [service(WEBAPP)],
      runs: { jobs: [passing('backup')], unreadable: ['collector-bad', 'bad'] },
    });

    await send(h, { runs: runs([failing('prune')]), sentAt: NOW - 1000 });
    expect(jobsOf(await entryOf(h))?.map((j) => j.job)).toEqual(['backup']);

    await send(h, { runs: runs([passing('backup')]), sentAt: NOW + 10 * YEAR });
    h.clock.now = NOW + 60_000;
    await send(h, { runs: { overBudget: { bytes: 3_000_000 } }, sentAt: NOW + 60_000 });
    expect((await entryOf(h))?.runs).toMatchObject({ overBudget: { bytes: 3_000_000 } });

    await send(h, { runs: runs([failing('prune')]), sentAt: NOW + 61_000 });
    expect(jobsOf(await entryOf(h))).toEqual([failing('prune')]);
  });

  test('sets, preserves on omission/invalid input, and updates System timeZone', async () => {
    await using h = await startHub();
    await send(h, { timeZone: 'America/New_York' });
    await send(h, { sentAt: NOW + 60_000 });
    await send(h, { sentAt: NOW + 120_000, timeZone: 'America/New York' });
    expect(await entryOf(h)).toMatchObject({ timeZone: 'America/New_York' });

    await send(h, { sentAt: NOW + 180_000, timeZone: 'Europe/Berlin' });
    expect(await entryOf(h)).toMatchObject({ timeZone: 'Europe/Berlin' });
  });
});

describe('checks mirroring', () => {
  test('sorts file checks and fileRecords by code unit and distinguishes absent vs empty files part', async () => {
    await using h = await startHub();
    await send(h, { checks: { fileRecords: [{ digest: 'a'.repeat(64), record: 'a' }] } });
    expect((await entryOf(h))?.checks).toEqual({
      receivedAt: new Date(NOW).toISOString(),
      sentAt: new Date(NOW).toISOString(),
    });

    await send(h, {
      checks: {
        fileRecords: [
          { digest: 'b'.repeat(64), record: 'b' },
          { digest: 'c'.repeat(64), record: 'B' },
        ],
        files: [
          sentCheck({ ...CONF, path: '/a', record: 'b' }),
          sentCheck({ ...CONF, path: '/b', record: 'B' }),
          sentCheck({ ...CONF, path: '/a', record: 'B' }),
        ],
      },
      sentAt: NOW + 1000,
    });
    const checks = (await entryOf(h))?.checks;
    expect(checks?.fileRecords?.map((r) => r.record)).toEqual(['B', 'b']);
    expect(checks?.files?.map((f) => [f.record, f.path])).toEqual([
      ['B', '/a'],
      ['B', '/b'],
      ['b', '/a'],
    ]);
  });

  test('enforces checks sentAt ordering and preserves checks on omission', async () => {
    await using h = await startHub();
    h.clock.now = NOW + 5000;
    await send(h, { checks: { files: [sentCheck(CONF), sentCheck(DIR)] }, sentAt: NOW + 1000 });
    await send(h, { checks: { files: [] }, sentAt: NOW });
    await send(h, { records: set([service(WEBAPP)]), sentAt: NOW + 1500 });
    expect((await entryOf(h))?.checks?.files).toHaveLength(2);

    await send(h, { checks: { files: [] }, sentAt: NOW + 2000 });
    expect((await entryOf(h))?.checks).toMatchObject({ fileRecords: [], files: [] });

    await send(h, { checks: { files: [sentCheck(CONF)] }, sentAt: NOW + 10 * YEAR });
    await send(h, { checks: { files: [] }, sentAt: NOW + 60_000 });
    expect((await entryOf(h))?.checks).toMatchObject({
      files: [],
      sentAt: new Date(NOW + 60_000).toISOString(),
    });
  });

  test('reads Service supervisor, health, and Docker image checks sorted by service, and handles empty services', async () => {
    await using h = await startHub();
    const dockerCheck = { ...WEB, detail: 'status running', image: 'registry.example/web:1.2.3' };
    await send(h, {
      checks: {
        services: [
          sentService(dockerCheck),
          sentService({ check: 'health', detail: 'HTTP 503', service: 'web', state: 'unhealthy' }),
          sentService({ ...WEB, detail: 'ActiveState=failed', service: 'Db', state: 'stopped' }),
        ],
      },
    });
    expect((await entryOf(h))?.checks).toMatchObject({
      services: [
        { check: 'supervisor', service: 'Db', state: 'stopped' },
        { check: 'health', detail: 'HTTP 503', service: 'web', state: 'unhealthy' },
        { check: 'supervisor', image: 'registry.example/web:1.2.3', service: 'web', state: 'up' },
      ],
    });

    await send(h, { checks: { services: [] }, sentAt: NOW + 1000 });
    expect((await entryOf(h))?.checks).toMatchObject({ services: [] });
  });

  test('handles files and services overBudget independently', async () => {
    await using h = await startHub();
    await send(h, {
      checks: { overBudget: { files: { bytes: 2_000_000 } }, services: [sentService(WEB)] },
    });
    expect((await entryOf(h))?.checks).toEqual({
      overBudget: { files: { bytes: 2_000_000 } },
      receivedAt: new Date(NOW).toISOString(),
      sentAt: new Date(NOW).toISOString(),
      services: [{ ...WEB, since: new Date(NOW - 60_000).toISOString() }],
    });

    await send(h, {
      checks: { files: [], overBudget: { services: { bytes: 2_000_000 } } },
      sentAt: NOW + 1000,
    });
    expect((await entryOf(h))?.checks).toEqual({
      fileRecords: [],
      files: [],
      overBudget: { services: { bytes: 2_000_000 } },
      receivedAt: new Date(NOW).toISOString(),
      sentAt: new Date(NOW + 1000).toISOString(),
    });
  });
});

describe('fleet ordering, unpaired filtering, and HTTP boundaries', () => {
  test('returns empty list when no Systems reported, null sections before any arrive, and matches fleet overview order', async () => {
    await using h = await startHub();
    expect(await read(h)).toEqual([]);

    await send(h, {});
    expect(await read(h)).toEqual([
      { checks: null, paired: true, records: null, runs: null, system: 'laptop-1', timeZone: null },
    ]);

    await send(h, { system: 'server-1' });
    await Promise.all(
      ['a-c', 'ab', 'a-b', 'B', 'a_b'].map(async (system) => {
        await storeReport(h.db.sql, {
          onWarn: (message) => h.warnings.push(message),
          receivedAt: NOW,
          report: report(system, [NOW]),
          token: `${system}-token`,
        });
        await storeToken(h.db.sql, { pairedAt: NOW, system, token: `${system}-token` });
      }),
    );

    const { lanes } = await readFleetGlance(h.db.sql, { now: NOW });
    expect((await read(h)).map((entry) => entry.system)).toEqual(lanes.map((lane) => lane.name));
  });

  test('omits unpaired Systems by default and includes them on ?unpaired=include', async () => {
    await using h = await startHub();
    await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
    await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });
    await unpair(h.db.sql, 'laptop-1');

    expect((await read(h)).map((s) => [s.system, s.paired])).toEqual([['server-1', true]]);
    expect((await read(h, '?unpaired=include')).map((s) => [s.system, s.paired])).toEqual([
      ['laptop-1', false],
      ['server-1', true],
    ]);
    expect((await read(h, '?unpaired=include&unpaired=include')).map((s) => s.system)).toEqual([
      'laptop-1',
      'server-1',
    ]);
  });

  test('route handler rejects invalid query with 400 without opening the database', async () => {
    const get = Route.options.server?.handlers;
    const handler = typeof get === 'object' ? get.GET : undefined;
    const response = await (handler as (ctx: { request: Request }) => Promise<Response>)({
      request: new Request('http://dashboard.test/api/v1/records?unpaired=INCLUDE'),
    });
    expect(response.status).toBe(400);
  });

  test('answers 503 with plain text and invokes onError when database opening or querying fails', async () => {
    const openErrors: unknown[] = [];
    const openFailed = await recordsAnswer({
      database: () => Promise.reject(new Error('No database URL')),
      onError: (error) => openErrors.push(error),
      url: new URL('http://dashboard.test/api/v1/records'),
    });
    expect(openFailed.status).toBe(503);
    expect(openFailed.headers.get('content-type')).toContain('text/plain');
    expect(await openFailed.text()).toBe('The dashboard cannot answer right now; try again later.');
    expect(openErrors).toEqual([new Error('No database URL')]);

    const h = await startHub();
    await h.db.sql.close();
    const queryErrors: unknown[] = [];
    const queryFailed = await ask(h, '', (error) => queryErrors.push(error));
    expect(queryFailed.status).toBe(503);
    expect(queryErrors).toHaveLength(1);
    await h.db[Symbol.asyncDispose]().catch(() => undefined);
  });
});
