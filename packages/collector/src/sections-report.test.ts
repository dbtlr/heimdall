import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  ChecksSectionSchema,
  filesRecordDigest,
  JobRunsSectionSchema,
  RecordsSectionSchema,
  RunsSectionSchema,
} from '@heimdall/schema';
import type {
  ApplicationRecord,
  HarnessesSection,
  HarnessProcessesSection,
  JobRecord,
  Report,
  RunRecord,
  SentJobRun,
} from '@heimdall/schema';
import { sample } from '@heimdall/schema/testing';

import { createChecks } from './checks/loop.ts';
import type { CheckParts } from './checks/parts.ts';
import { openStopLog } from './checks/stop-log.ts';
import type { StopFacts, StopLog } from './checks/stop-log.ts';
import { flushQueue } from './delivery.ts';
import type { Delivery } from './delivery.ts';
import type { HarnessesSource } from './harness-scan.ts';
import type { HarnessProcessesSource } from './processes/loop.ts';
import { openQueue } from './queue.ts';
import { openRecords } from './records.ts';
import type { RecordStore } from './records.ts';
import { createSectionsReporter, SECTIONS_REFRESH_MS } from './sections-report.ts';
import type { ChecksSource } from './sections-report.ts';
import { NO_TIME_ZONE, tempStateDir } from './testing/fixtures.ts';

const identity = {
  collector: { arch: 'x64', platform: 'linux', version: '0.0.0' },
  sleeps: false,
  system: 'server-1',
} as const;

const NO_TRANSCRIPTS = { sources: [], spool: { bytes: 0, oldestAt: null } };

const webapp: ApplicationRecord = { name: 'webapp', version: '1.4.2' };
const cron: JobRecord = {
  name: 'backup',
  schedule: [{ hour: 3 }],
  scheduler: 'systemd-timer',
  unit: 'backup.timer',
};

const setup = async (
  dir: { path: string },
  {
    batchSize,
    checks,
    harnesses,
    harnessProcesses,
    maxChecksBytes,
    maxRecordsBytes,
    maxRunsBytes,
    open = () => openRecords({ stateDir: dir.path }),
    paired,
    respond,
    stops,
  }: {
    batchSize?: number;
    checks?: ChecksSource;
    harnesses?: HarnessesSource;
    harnessProcesses?: HarnessProcessesSource;
    maxChecksBytes?: number;
    maxRecordsBytes?: number;
    maxRunsBytes?: number;
    open?: () => Promise<RecordStore>;
    paired?: () => Promise<boolean>;
    respond?: (report: Report) => Delivery;
    stops?: StopLog;
  } = {},
) => {
  const queue = await openQueue({ capacity: 100, stateDir: dir.path });
  const warnings: string[] = [];
  let now = 1_000_000;
  const outcomes: Delivery[] = [];
  const reports: Report[] = [];
  const checked: { latest: CheckParts | undefined } = { latest: undefined };
  const reporter = createSectionsReporter({
    checks: checks ?? { latest: () => checked.latest },
    ...(harnesses === undefined ? {} : { harnesses }),
    ...(harnessProcesses === undefined ? {} : { harnessProcesses }),
    log: { info: () => 0, warn: (m) => warnings.push(m) },
    ...(maxChecksBytes === undefined ? {} : { maxChecksBytes }),
    ...(maxRecordsBytes === undefined ? {} : { maxRecordsBytes }),
    ...(maxRunsBytes === undefined ? {} : { maxRunsBytes }),
    now: () => now,
    open,
    paired: paired ?? (() => Promise.resolve(true)),
    ...(stops === undefined ? {} : { stops }),
  });
  let t = 0;
  const push = async (samples = 1) => {
    const before = reports.length;
    for (let i = 0; i < samples; i += 1) {
      t += 1;
      queue.append(sample(t));
    }
    await flushQueue({
      ...(batchSize === undefined ? {} : { batchSize }),
      identity,
      now: () => now,
      queue,
      sections: reporter,
      send: (report) => {
        reports.push(report);
        return Promise.resolve(respond?.(report) ?? outcomes.shift() ?? { kind: 'delivered' });
      },
      timeZone: NO_TIME_ZONE,
      transcripts: () => NO_TRANSCRIPTS,
    });
    return reports.slice(before);
  };
  return {
    advance: (ms: number) => {
      now += ms;
    },
    checked,
    close: () => {
      queue.close();
      reporter.close();
    },
    outcomes,
    push,
    queue,
    reporter,
    warnings,
  };
};

const isoSecond = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
const minutesAgo = (minutes: number, exitStatus = 0): RunRecord => {
  const started = Date.now() - minutes * 60_000;
  return { exitStatus, finished: isoSecond(started + 5000), started: isoSecond(started) };
};
const sentRuns = (sent: Report | undefined): SentJobRun[] =>
  sent?.jobRuns === undefined ? [] : JobRunsSectionSchema.parse(sent.jobRuns).runs;
const elsewhere = async (
  stateDir: string,
  change: (store: Awaited<ReturnType<typeof openRecords>>) => void,
) => {
  const other = await openRecords({ stateDir });
  change(other);
  other.close();
};

test('sends empty records/runs once, tracks cross-process puts/forgets, and ignores identical rewrites', async () => {
  await using dir = await tempStateDir();
  const collector = await setup(dir);

  const first = await collector.push();
  const second = await collector.push();
  expect(first[0]?.records).toEqual({ records: [], unreadable: [] });
  expect(second[0]?.records).toBeUndefined();
  expect(first[0]?.runs).toEqual({ jobs: [], unreadable: [] });
  expect(second[0]?.runs).toBeUndefined();

  await elsewhere(dir.path, (other) => other.put('application', webapp));
  expect((await collector.push())[0]?.records).toEqual({
    records: [{ kind: 'application', name: 'webapp', record: webapp }],
    unreadable: [],
  });
  expect((await collector.push())[0]?.records).toBeUndefined();

  const ran = minutesAgo(10);
  await elsewhere(dir.path, (other) => {
    other.put('job', cron);
    other.putRun('backup', ran);
  });
  const afterJob = await collector.push();
  expect(afterJob[0]?.records).toEqual({
    records: [
      { kind: 'application', name: 'webapp', record: webapp },
      { kind: 'job', name: 'backup', record: cron },
    ],
    unreadable: [],
  });

  // Identical rewrites send nothing new.
  await elsewhere(dir.path, (other) => {
    other.put('job', cron);
    other.putRun('backup', ran);
  });
  const afterSame = await collector.push();
  expect(afterSame[0]?.records).toBeUndefined();
  expect(afterSame[0]?.runs).toBeUndefined();

  // Forgetting a job takes its runs with it; forgetting an app leaves runs alone.
  await elsewhere(dir.path, (other) => other.forget('application', 'webapp'));
  const afterForgetApp = await collector.push();
  expect(afterForgetApp[0]?.records).toEqual({
    records: [{ kind: 'job', name: 'backup', record: cron }],
    unreadable: [],
  });
  expect(afterForgetApp[0]?.runs).toBeUndefined();

  await elsewhere(dir.path, (other) => other.forget('job', 'backup'));
  const afterForgetJob = await collector.push();
  expect(afterForgetJob[0]?.records).toEqual({ records: [], unreadable: [] });
  expect(afterForgetJob[0]?.runs).toEqual({ jobs: [], unreadable: [] });
  collector.close();
});

test('refreshes sections hourly, retries failed deliveries with fresh state, and warns once on rejection', async () => {
  await using dir = await tempStateDir();
  const collector = await setup(dir);

  // Failed delivery keeps set pending and retries with latest state.
  collector.outcomes.push({ kind: 'failed', reason: 'Hub answered 503' });
  const failed = await collector.push();
  await elsewhere(dir.path, (other) => other.put('application', webapp));
  const retried = await collector.push();
  const quiet = await collector.push();
  expect(failed[0]?.records).toEqual({ records: [], unreadable: [] });
  expect(retried[0]?.records).toEqual({
    records: [{ kind: 'application', name: 'webapp', record: webapp }],
    unreadable: [],
  });
  expect(quiet[0]?.records).toBeUndefined();

  // Hourly refresh boundary.
  collector.advance(SECTIONS_REFRESH_MS - 1);
  expect((await collector.push())[0]?.records).toBeUndefined();
  collector.advance(1);
  expect((await collector.push())[0]?.records).toMatchObject({ records: [{ name: 'webapp' }] });
  expect((await collector.push())[0]?.records).toBeUndefined();

  // Rejection settles until hourly refresh and warns once per section.
  collector.advance(SECTIONS_REFRESH_MS);
  collector.outcomes.push({ detail: 'bad records', kind: 'rejected' });
  const rejected = await collector.push();
  const afterReject = await collector.push();
  collector.advance(SECTIONS_REFRESH_MS);
  const hourly = await collector.push();
  collector.close();

  expect(rejected[0]).toMatchObject({ records: expect.anything(), runs: expect.anything() });
  expect(afterReject[0]?.records).toBeUndefined();
  expect(afterReject[0]?.runs).toBeUndefined();
  expect(hourly[0]).toMatchObject({ records: expect.anything(), runs: expect.anything() });
  expect(collector.warnings).toHaveLength(2);
  expect(collector.warnings[0]).toContain('carrying the records (bad records)');
  expect(collector.warnings[1]).toContain('carrying the runs (bad records)');
});

test('carries records on first batch only, skips re-reading unchanged stores, re-reads after close, and catches mid-read writes', async () => {
  await using dir1 = await tempStateDir();
  const multi = await setup(dir1, { batchSize: 2 });
  const reports = await multi.push(5);
  multi.close();
  expect(reports).toHaveLength(3);
  expect(reports.map((report) => report.records !== undefined)).toEqual([true, false, false]);

  await using dir2 = await tempStateDir();
  const reads = { latestRuns: 0, readRecords: 0 };
  const cached = await setup(dir2, {
    open: async () => {
      const store = await openRecords({ stateDir: dir2.path });
      return {
        ...store,
        latestRuns: () => {
          reads.latestRuns += 1;
          return store.latestRuns();
        },
        readRecords: () => {
          reads.readRecords += 1;
          return store.readRecords();
        },
      };
    },
  });
  await cached.push();
  await cached.push();
  await cached.push();
  expect(reads).toEqual({ latestRuns: 1, readRecords: 1 });
  // Closing and reopening forces a fresh read even if version() returns a constant.
  cached.reporter.close();
  await elsewhere(dir2.path, (other) => other.put('application', webapp));
  expect((await cached.push())[0]?.records).toMatchObject({ records: [{ name: 'webapp' }] });
  cached.close();

  // Write landing between version read and set read is not missed.
  await using dir3 = await tempStateDir();
  const other = await openRecords({ stateDir: dir3.path });
  const racing = await setup(dir3, {
    open: async () => {
      const store = await openRecords({ stateDir: dir3.path });
      let landed = false;
      return {
        ...store,
        readRecords: () => {
          const read = store.readRecords();
          if (!landed) {
            landed = true;
            other.put('application', webapp);
          }
          return read;
        },
      };
    },
  });
  expect((await racing.push())[0]?.records).toEqual({ records: [], unreadable: [] });
  expect((await racing.push())[0]?.records).toEqual({
    records: [{ kind: 'application', name: 'webapp', record: webapp }],
    unreadable: [],
  });
  racing.close();
  other.close();
});

test('marks unreadable rows, drops invalid names with warnings, and enforces exact/over-budget limits for records and runs', async () => {
  await using dir1 = await tempStateDir();
  const seed = await openRecords({ stateDir: dir1.path });
  seed.put('application', webapp);
  seed.close();
  const db = new Database(join(dir1.path, 'records.sqlite'));
  const insert = db.query('INSERT INTO records (kind, name, body) VALUES ($kind, $name, $body)');
  const body = JSON.stringify(webapp);
  insert.run({ $body: '{}', $kind: 'gadget', $name: 'g1' });
  insert.run({ $body: '{"name":1}', $kind: 'job', $name: 'broken' });
  insert.run({ $body: body, $kind: 'application', $name: '../escape' });
  insert.run({ $body: body, $kind: 'application', $name: 'alias' });
  insert.run({ $body: '{}', $kind: 'job', $name: 'x'.repeat(129) });
  insert.run({ $body: '{}', $kind: '', $name: 'empty-kind' });
  insert.run({ $body: '{}', $kind: 'k'.repeat(65), $name: 'long-kind' });
  insert.run({ $body: '{}', $kind: 'gadget', $name: 'has space' });
  db.close();
  const collector = await setup(dir1);
  const [report] = await collector.push();
  collector.close();

  expect(RecordsSectionSchema.safeParse(report?.records).success).toBe(true);
  expect(report?.records).toEqual({
    records: [{ kind: 'application', name: 'webapp', record: webapp }],
    unreadable: [
      { kind: 'gadget', name: 'g1' },
      { kind: 'job', name: 'broken' },
      { kind: 'application', name: 'alias' },
    ],
  });
  expect(collector.warnings).toHaveLength(1);
  expect(collector.warnings[0]).toContain('../escape');
  expect(collector.warnings[0]).toContain('has space');

  // Over-budget records & runs suppress unchanged-size resends; exact budget sends whole.
  await using dir2 = await tempStateDir();
  const ran = minutesAgo(10);
  const seed2 = await openRecords({ stateDir: dir2.path });
  seed2.put('application', webapp);
  seed2.put('job', cron);
  seed2.putRun('backup', ran);
  seed2.close();
  const recordsBytes = Buffer.byteLength(
    JSON.stringify({
      records: [
        { kind: 'application', name: 'webapp', record: webapp },
        { kind: 'job', name: 'backup', record: cron },
      ],
      unreadable: [],
    }),
  );
  const runsBytes = Buffer.byteLength(
    JSON.stringify({
      jobs: [{ job: 'backup', latestRun: ran, latestSuccess: ran }],
      unreadable: [],
    }),
  );
  const over = await setup(dir2, {
    maxRecordsBytes: recordsBytes - 1,
    maxRunsBytes: runsBytes - 1,
  });
  const [firstOver] = await over.push();
  await elsewhere(dir2.path, (other) => {
    other.put('application', { ...webapp, version: '1.4.3' });
    other.putRun('backup', minutesAgo(5));
  });
  const [secondOver] = await over.push();
  over.close();
  expect(firstOver?.records).toEqual({ overBudget: { bytes: recordsBytes } });
  expect(secondOver?.records).toBeUndefined();
  expect(firstOver?.runs).toEqual({ overBudget: { bytes: runsBytes } });
  expect(secondOver?.runs).toBeUndefined();

  await using dir3 = await tempStateDir();
  const exact = await setup(dir3, {
    maxRecordsBytes: Buffer.byteLength('{"records":[],"unreadable":[]}'),
  });
  expect((await exact.push())[0]?.records).toEqual({ records: [], unreadable: [] });
  exact.close();
});

test('unopenable or failing records stores cost only records/runs, recover cleanly, and warn again on repeat failure', async () => {
  await using dir1 = await tempStateDir();
  await writeFile(join(dir1.path, 'records.sqlite'), 'this is not a database');
  const scan = { latest: () => ({ installs: [CLAUDE_INSTALL] }) };
  const watch = watched({ processes: [RUNNING] });
  const c1 = await setup(dir1, { harnessProcesses: watch.source, harnesses: scan });

  const first = await c1.push();
  const second = await c1.push();
  expect(first[0]?.samples).toHaveLength(1);
  expect(first[0]?.records).toBeUndefined();
  expect(second[0]?.records).toBeUndefined();
  expect(first[0]?.harnesses).toEqual({ installs: [CLAUDE_INSTALL] });
  expect(second[0]?.harnesses).toBeUndefined();
  expect(first[0]?.harnessProcesses).toEqual({ processes: [RUNNING] });
  expect(watch.acknowledged).toEqual([{ processes: [RUNNING] }]);
  expect(c1.warnings).toHaveLength(1);

  await rm(join(dir1.path, 'records.sqlite'), { force: true });
  await elsewhere(dir1.path, (other) => other.put('application', webapp));
  expect((await c1.push())[0]?.records).toEqual({
    records: [{ kind: 'application', name: 'webapp', record: webapp }],
    unreadable: [],
  });
  c1.close();

  await using dir2 = await tempStateDir();
  let broken = true;
  const c2 = await setup(dir2, {
    open: async () => {
      const store = await openRecords({ stateDir: dir2.path });
      return {
        ...store,
        version: () => {
          if (broken) {
            throw new Error('disk gone');
          }
          return store.version();
        },
      };
    },
  });
  await c2.push();
  await c2.push();
  broken = false;
  expect((await c2.push())[0]?.records).toEqual({ records: [], unreadable: [] });
  broken = true;
  await c2.push();
  c2.close();
  expect(c2.warnings).toHaveLength(2);
  expect(c2.warnings[0]).toContain('disk gone');
});

test('runs section reports latest run/success, never calls read(), marks unreadable bodies, and drops invalid job names', async () => {
  await using dir = await tempStateDir();
  const seed = await openRecords({ stateDir: dir.path });
  const succeeded = minutesAgo(20);
  const failed = minutesAgo(10, 1);
  seed.put('job', cron);
  seed.put('job', { ...cron, name: 'idle' });
  seed.putRun('backup', succeeded);
  seed.putRun('backup', failed);
  seed.close();

  const collector = await setup(dir, {
    open: async () => ({
      ...(await openRecords({ stateDir: dir.path })),
      read: () => {
        throw new Error('every run was read');
      },
    }),
  });
  const first = await collector.push();
  const quiet = await collector.push();
  expect(first[0]?.runs).toEqual({
    jobs: [{ job: 'backup', latestRun: failed, latestSuccess: succeeded }],
    unreadable: [],
  });
  expect(RunsSectionSchema.safeParse(first[0]?.runs).success).toBe(true);
  expect(quiet[0]?.runs).toBeUndefined();

  // Recording a run sends runs and not records.
  const newer = minutesAgo(5, 1);
  await elsewhere(dir.path, (other) => other.putRun('backup', newer));
  const afterRun = await collector.push();
  expect(afterRun[0]?.records).toBeUndefined();
  expect(afterRun[0]?.runs).toEqual({
    jobs: [{ job: 'backup', latestRun: newer, latestSuccess: succeeded }],
    unreadable: [],
  });
  collector.close();

  // Unreadable body & invalid job names (both valid and unreadable rows).
  await using dir2 = await tempStateDir();
  const ran = minutesAgo(10);
  await seededRuns(dir2, ran);
  const db = new Database(join(dir2.path, 'records.sqlite'));
  const insert = db.query(
    'INSERT INTO runs (job, started, startedMs, exitStatus, body) VALUES ($job, $started, $startedMs, 0, $body)',
  );
  const base = { $started: ran.started, $startedMs: Date.parse(ran.started) };
  insert.run({ ...base, $body: JSON.stringify(ran), $job: '../escape' });
  insert.run({ ...base, $body: '{not json', $job: 'has space' });
  insert.run({ ...base, $body: '{"surprise":true}', $job: 'corrupt-job' });
  db.close();
  const c2 = await setup(dir2);
  const [r2] = await c2.push();
  c2.close();

  expect(RunsSectionSchema.safeParse(r2?.runs).success).toBe(true);
  expect(r2?.runs).toEqual({
    jobs: [{ job: 'backup', latestRun: ran, latestSuccess: ran }],
    unreadable: ['corrupt-job'],
  });
  const warned = c2.warnings.filter((m) => m.startsWith('Left out of the runs report'));
  expect(warned).toHaveLength(1);
  expect(warned[0]).toContain('../escape');
  expect(warned[0]).toContain('has space');
  expect(sentRuns(r2).map(({ job }) => job)).toEqual(['backup']);
});

const DRIFTED = {
  path: '/etc/webapp/webapp.conf',
  record: 'webapp-config',
  since: 1_000,
  state: 'drifted',
};
const WEB = {
  check: 'supervisor',
  detail: 'ActiveState=active',
  service: 'web',
  since: 1_000,
  state: 'up',
};

test('checks section sends on change only, enforces per-part budgets, and integrates live file hashing', async () => {
  await using dir1 = await tempStateDir();
  const c1 = await setup(dir1);
  expect((await c1.push())[0]?.checks).toBeUndefined();

  c1.checked.latest = { files: [] };
  expect((await c1.push())[0]?.checks).toEqual({ files: [] });
  c1.checked.latest = { files: [] };
  expect((await c1.push())[0]?.checks).toBeUndefined();
  c1.checked.latest = { files: [DRIFTED] };
  const [changed] = await c1.push();
  expect(changed?.checks).toEqual({ files: [DRIFTED] });
  expect(changed?.records).toBeUndefined();
  expect(changed?.runs).toBeUndefined();
  expect(ChecksSectionSchema.safeParse(changed?.checks).success).toBe(true);
  c1.close();

  // Over-budget files part does not block services part and suppresses same-size resends.
  await using dir2 = await tempStateDir();
  const files = [DRIFTED, { ...DRIFTED, path: '/etc/b' }];
  const c2 = await setup(dir2, {
    maxChecksBytes: Buffer.byteLength(JSON.stringify({ services: [WEB] })),
  });
  c2.checked.latest = { files, services: [WEB] };
  const [over] = await c2.push();
  c2.checked.latest = {
    files: [
      { ...DRIFTED, since: 2_000 },
      { ...DRIFTED, path: '/etc/b' },
    ],
    services: [WEB],
  };
  const [sameSize] = await c2.push();
  c2.close();
  expect(over?.checks).toEqual({
    overBudget: { files: { bytes: Buffer.byteLength(JSON.stringify({ files })) } },
    services: [WEB],
  });
  expect(sameSize?.checks).toBeUndefined();

  // Exact budget sends whole, and live createChecks hashes a cross-process files record.
  await using dir3 = await tempStateDir();
  const file = join(dir3.path, 'webapp.conf');
  await writeFile(file, 'changed');
  const checks = createChecks({
    log: { info: () => 0, warn: () => 0 },
    now: () => 1_000_000,
    open: () => openRecords({ stateDir: dir3.path }),
  });
  const c3 = await setup(dir3, { checks });
  await checks.tick();
  await c3.push();

  const webappConfig = {
    files: [{ path: file, sha256: new Bun.CryptoHasher('sha256').update('one').digest('hex') }],
    name: 'webapp-config',
  };
  await elsewhere(dir3.path, (other) => other.put('files', webappConfig));
  await checks.tick();
  const [liveReport] = await c3.push();
  const [liveQuiet] = await c3.push();
  checks.close();
  c3.close();
  expect(liveReport?.checks).toEqual({
    fileRecords: [{ digest: await filesRecordDigest(webappConfig), record: 'webapp-config' }],
    files: [{ path: file, record: 'webapp-config', since: 1_000_000, state: 'drifted' }],
  });
  expect(liveReport?.records).toBeDefined();
  expect(liveQuiet?.checks).toBeUndefined();
});

const CLAUDE_INSTALL = { harness: 'claude-code', location: 'mise', version: '2.1.296' };
const RUNNING = {
  cpuMicros: 5000,
  cwd: '/work/project',
  harness: 'claude-code',
  lastSeenAt: 1_000_000,
  peakRssBytes: 10,
  pid: 10,
  rssBytes: 10,
  startedAt: 900_000,
};

const installed = (section?: HarnessesSection) => {
  const held: { latest: HarnessesSection | undefined } = { latest: section };
  return { held, source: { latest: () => held.latest } };
};
const watched = (section?: HarnessProcessesSection) => {
  const held: { latest: HarnessProcessesSection | undefined } = { latest: section };
  const acknowledged: HarnessProcessesSection[] = [];
  return {
    acknowledged,
    held,
    source: {
      latest: () => held.latest,
      settled: (s) => acknowledged.push(s),
    } as HarnessProcessesSource,
  };
};

test('harnesses, harnessProcesses, and updates sections send on change, acknowledge only delivered, and refresh hourly', async () => {
  await using dir = await tempStateDir();
  const scan = installed();
  const watch = watched({ processes: [RUNNING] });
  const collector = await setup(dir, { harnessProcesses: watch.source, harnesses: scan.source });

  collector.outcomes.push({ kind: 'failed', reason: 'down' });
  const before = await collector.push();
  expect(before[0]?.harnesses).toBeUndefined();
  expect(watch.acknowledged).toEqual([]);

  scan.held.latest = { installs: [CLAUDE_INSTALL] };
  const first = await collector.push();
  expect(first[0]?.harnesses).toEqual({ installs: [CLAUDE_INSTALL] });
  expect(first[0]?.harnessProcesses).toEqual({ processes: [RUNNING] });
  expect(watch.acknowledged).toEqual([{ processes: [RUNNING] }]);

  scan.held.latest = { installs: [CLAUDE_INSTALL] };
  const same = await collector.push();
  expect(same[0]?.harnesses).toBeUndefined();
  expect(same[0]?.harnessProcesses).toBeUndefined();

  const upgraded = { ...CLAUDE_INSTALL, version: '2.2.0' };
  scan.held.latest = { installs: [upgraded] };
  watch.held.latest = { processes: [{ ...RUNNING, cpuMicros: 9000 }] };
  const changed = await collector.push();
  expect(changed[0]?.harnesses).toEqual({ installs: [upgraded] });
  expect(changed[0]?.harnessProcesses?.processes[0]?.cpuMicros).toBe(9000);
  collector.close();

  // Updates retry unchanged evidence and refresh hourly even when records cannot open.
  let now = 1000;
  const evidence = {
    managers: [],
    reboot: { kind: 'unavailable' as const, observedAt: 1000, reason: 'unsupported' },
  };
  const reporter = createSectionsReporter({
    checks: { latest: () => undefined },
    log: { info: () => 0, warn: () => 0 },
    now: () => now,
    open: async () => {
      throw new Error('records unavailable');
    },
    paired: () => Promise.resolve(true),
    updates: { latest: () => ({ ...evidence, managers: [] }) },
  });
  const pending1 = (await reporter.pending()).updates;
  expect(pending1?.section).toEqual(evidence);
  expect((await reporter.pending()).updates?.section).toEqual(evidence);
  pending1?.settle({ kind: 'delivered' });
  expect((await reporter.pending()).updates).toBeUndefined();
  now += SECTIONS_REFRESH_MS;
  expect((await reporter.pending()).updates?.section).toEqual(evidence);
});

const proxyFacts = (stoppedAt: number | null, startedAt: number | null): StopFacts => ({
  exitStatus: startedAt === null ? 1 : 0,
  restarts: 0,
  result: startedAt === null ? 'exit-code' : 'success',
  running: startedAt !== null,
  startedAt: startedAt ?? 1000,
  stoppedAt,
});

const loggedStop = async (dir: { path: string }, { ongoing = false } = {}) => {
  const stops = await openStopLog({ now: () => 1_000_000, stateDir: dir.path });
  const observe = (facts: StopFacts) =>
    stops.observe({ boot: 'b', checkedAt: 0, facts, key: 'proxy', service: 'proxy' });
  observe(proxyFacts(null, 1000));
  observe(proxyFacts(5000, ongoing ? null : 6000));
  return { observe, stops };
};

test('serviceStops section omits when empty, retries failures, resends when ongoing stop ends, and retries rejected hourly', async () => {
  await using dir1 = await tempStateDir();
  const emptyStops = await openStopLog({ stateDir: dir1.path });
  const cEmpty = await setup(dir1, { stops: emptyStops });
  expect((await cEmpty.push())[0]?.serviceStops).toBeUndefined();
  cEmpty.close();
  emptyStops.close();

  await using dir2 = await tempStateDir();
  const { observe, stops } = await loggedStop(dir2, { ongoing: true });
  const c = await setup(dir2, { stops });
  c.outcomes.push({ kind: 'failed', reason: 'Hub answered 503' });

  const failed = await c.push();
  const underWay = await c.push();
  const quiet = await c.push();
  expect(failed[0]?.serviceStops).toMatchObject({ stops: [{ ongoing: true, stoppedAt: 5000 }] });
  expect(underWay[0]?.serviceStops).toMatchObject({
    stops: [{ ongoing: true, result: 'exit-code', startedAt: null, stoppedAt: 5000 }],
  });
  expect(quiet[0]?.serviceStops).toBeUndefined();

  observe(proxyFacts(5000, 6000));
  c.outcomes.push({ detail: 'bad stops', kind: 'rejected' });
  const rejected = await c.push();
  const afterReject = await c.push();
  c.advance(SECTIONS_REFRESH_MS);
  const hourly = await c.push();
  const afterHourly = await c.push();
  c.close();
  stops.close();

  expect(rejected[0]?.serviceStops).toMatchObject({
    stops: [{ ongoing: false, result: 'exit-code', startedAt: 6000, stoppedAt: 5000 }],
  });
  expect(afterReject[0]?.serviceStops).toBeUndefined();
  expect(hourly[0]?.serviceStops).toMatchObject({ stops: [{ ongoing: false, stoppedAt: 5000 }] });
  expect(afterHourly[0]?.serviceStops).toBeUndefined();
  expect(c.warnings.filter((m) => m.includes('Service stops'))).toEqual([
    expect.stringContaining('carrying the Service stops (bad stops)'),
  ]);
});

const seededRuns = async (dir: { path: string }, ...runs: RunRecord[]) => {
  const seed = await openRecords({ stateDir: dir.path });
  seed.put('job', cron);
  for (const run of runs) {
    seed.putRun('backup', run);
  }
  seed.close();
};

test('jobRuns sends oldest first across failures, resends new/re-recorded/re-paired runs, and retries rejections hourly', async () => {
  await using dir = await tempStateDir();
  const [older, newer] = [minutesAgo(20), minutesAgo(5)] as const;
  await seededRuns(dir, newer, older);
  const collector = await setup(dir);

  collector.outcomes.push({ kind: 'failed', reason: 'Hub answered 503' });
  const failed = await collector.push();
  const delivered = await collector.push();
  const after = await collector.push();
  const expected = [
    { ...older, job: 'backup' },
    { ...newer, job: 'backup' },
  ];
  expect(failed[0]?.jobRuns).toEqual({ runs: expected });
  expect(delivered[0]?.jobRuns).toEqual({ runs: expected });
  expect(after[0]?.jobRuns).toBeUndefined();

  // Re-recorded run is sent again; rejection warns once and retries hourly.
  await elsewhere(dir.path, (other) => other.putRun('backup', newer));
  collector.outcomes.push({ detail: 'bad runs', kind: 'rejected' });
  const rejected = await collector.push();
  expect(sentRuns(rejected[0]).map(({ started }) => started)).toEqual([newer.started]);
  expect((await collector.push())[0]?.jobRuns).toBeUndefined();
  collector.advance(SECTIONS_REFRESH_MS);
  expect((await collector.push())[0]?.jobRuns?.runs).toHaveLength(1);
  expect((await collector.push())[0]?.jobRuns).toBeUndefined();
  expect(collector.warnings.filter((m) => m.includes('job runs'))).toEqual([
    expect.stringContaining('carrying the job runs (bad runs)'),
  ]);

  // holdAllRuns on re-pairing replays runs.
  await elsewhere(dir.path, (other) => other.holdAllRuns());
  expect((await collector.push())[0]?.jobRuns?.runs).toHaveLength(2);
  collector.close();
});

test('jobRuns recovers from failed heldRuns reads and handles in-flight re-record, forget, and holdAllRuns races', async () => {
  await using dir1 = await tempStateDir();
  await seededRuns(dir1);
  let reads = 0;
  const c1 = await setup(dir1, {
    open: async () => {
      const store = await openRecords({ stateDir: dir1.path });
      return {
        ...store,
        heldRuns: () => {
          reads += 1;
          if (reads === 2) {
            throw new Error('disk busy');
          }
          return store.heldRuns();
        },
      };
    },
  });
  expect((await c1.push())[0]?.jobRuns).toBeUndefined();
  await elsewhere(dir1.path, (other) => other.putRun('backup', minutesAgo(5)));
  expect((await c1.push())[0]?.jobRuns).toBeUndefined();
  expect((await c1.push())[0]?.jobRuns?.runs).toHaveLength(1);
  c1.close();

  // Re-record, forget+re-record, and holdAllRuns while a Report is in flight.
  await Promise.all(
    (['rerecord', 'forget', 'holdAll'] as const).map(async (mode) => {
      await using dir = await tempStateDir();
      const run = minutesAgo(5);
      const rerecorded = { ...run, exitStatus: 1 };
      await seededRuns(dir, run);
      const other = await openRecords({ stateDir: dir.path });
      let inFlight = true;
      const c = await setup(dir, {
        respond: () => {
          if (inFlight) {
            if (mode === 'rerecord') {
              other.putRun('backup', rerecorded);
            } else if (mode === 'forget') {
              other.forget('job', 'backup');
              other.put('job', cron);
              other.putRun('backup', rerecorded);
            } else {
              other.holdAllRuns();
            }
            inFlight = false;
          }
          return { kind: 'delivered' };
        },
      });

      await c.push();
      const next = await c.push();
      const after = await c.push();
      c.close();
      other.close();

      expect(next[0]?.jobRuns?.runs).toEqual([
        { ...(mode === 'holdAll' ? run : rerecorded), job: 'backup' },
      ]);
      expect(after[0]?.jobRuns).toBeUndefined();
    }),
  );
});

test('jobRuns protects held runs across replaced, unreadable, or racing identity checks and drops malformed rows', async () => {
  // Replaced identity stops sending and keeps runs held.
  await using dir1 = await tempStateDir();
  await seededRuns(dir1, minutesAgo(5));
  let current = true;
  const c1 = await setup(dir1, { paired: () => Promise.resolve(current) });
  await c1.push();
  await elsewhere(dir1.path, (other) => other.holdAllRuns());
  current = false;
  expect((await c1.push())[0]?.jobRuns).toBeUndefined();
  expect((await c1.push())[0]?.jobRuns).toBeUndefined();
  c1.close();
  const store1 = await openRecords({ stateDir: dir1.path });
  expect(store1.heldRuns().runs).toHaveLength(1);
  store1.close();
  expect(c1.warnings.filter((m) => m.includes('job runs'))).toEqual([
    expect.stringContaining('until it restarts'),
  ]);

  // Unreadable identity retries next report.
  await using dir2 = await tempStateDir();
  await seededRuns(dir2, minutesAgo(5));
  let looks2 = 0;
  const c2 = await setup(dir2, {
    paired: () => {
      looks2 += 1;
      return looks2 === 1
        ? Promise.reject(new Error('could not read identity.json: EIO'))
        : Promise.resolve(true);
    },
  });
  expect((await c2.push())[0]?.jobRuns).toBeUndefined();
  expect((await c2.push())[0]?.jobRuns?.runs).toHaveLength(1);
  expect(c2.warnings.filter((m) => m.includes('job runs'))).toEqual([
    expect.stringContaining('EIO'),
  ]);
  c2.close();

  // Pairing landing while daemon checks identity keeps runs held for new Hub.
  await using dir3 = await tempStateDir();
  await seededRuns(dir3, minutesAgo(5));
  let looks3 = 0;
  const c3 = await setup(dir3, {
    paired: async () => {
      looks3 += 1;
      if (looks3 > 1) {
        return false;
      }
      await elsewhere(dir3.path, (other) => other.holdAllRuns());
      return true;
    },
  });
  expect((await c3.push())[0]?.jobRuns?.runs).toHaveLength(1);
  expect((await c3.push())[0]?.jobRuns).toBeUndefined();
  c3.close();
  const store3 = await openRecords({ stateDir: dir3.path });
  expect(store3.heldRuns().runs).toHaveLength(1);
  store3.close();

  // Malformed rows are settled and warned while valid runs still go.
  await using dir4 = await tempStateDir();
  const [odd, good, wrongBody] = [minutesAgo(30), minutesAgo(20), minutesAgo(10)] as const;
  await seededRuns(dir4, good);
  const db = new Database(join(dir4.path, 'records.sqlite'));
  const insert = db.query(
    'INSERT INTO runs (job, started, startedMs, exitStatus, body) VALUES (?, ?, ?, ?, ?)',
  );
  insert.run('Not A Name', odd.started, Date.parse(odd.started), 0, JSON.stringify(odd));
  insert.run(
    'backup',
    wrongBody.started,
    Date.parse(wrongBody.started),
    0,
    JSON.stringify(minutesAgo(1)),
  );
  db.close();
  const c4 = await setup(dir4);
  expect((await c4.push())[0]?.jobRuns).toEqual({ runs: [{ ...good, job: 'backup' }] });
  expect((await c4.push())[0]?.jobRuns).toBeUndefined();
  c4.close();
  const warned = c4.warnings.filter((line) => line.includes('job runs report'));
  expect(warned).toHaveLength(1);
  expect(warned[0]).toContain('Not A Name');
  expect(warned[0]).toContain(wrongBody.started);
});
