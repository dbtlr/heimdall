import { expect, test } from 'bun:test';

import { NOW, push, report, startHub, timeline } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import { filesRecordDigest } from '@heimdall/schema';

import { readActivity } from './activity.ts';
import type { Attention, AttentionKind } from './attention-types.ts';
import { readAttention } from './attention.ts';
import { readFleetGlance } from './fleet-overview.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const { addCondition } = timeline(NOW);

const hear = async (
  h: Hub,
  system: string,
  { receivedAt = NOW, ...sections }: { receivedAt?: number; [section: string]: unknown } = {},
) => {
  h.clock.now = receivedAt;
  const response = await push(
    h.hub,
    { ...report(system, [receivedAt]), ...sections },
    { token: `${system.split('-')[0]}-token` },
  );
  expect(response.status).toBe(200);
};

const WEB = {
  health: 'http://127.0.0.1:8080/health',
  name: 'web',
  supervisor: 'systemd',
  unit: 'web.service',
};
const BACKUP = {
  name: 'backup',
  schedule: [{ hour: 3, minute: 30 }],
  scheduler: 'systemd-timer',
  unit: 'backup.timer',
};
const DOTFILES = {
  files: [
    { path: '/home/someone/.gitconfig', sha256: 'a'.repeat(64) },
    { path: '/home/someone/.zshrc', sha256: 'b'.repeat(64) },
    { path: '/home/someone/.vimrc', sha256: 'c'.repeat(64) },
  ],
  name: 'dotfiles',
};
const ZSHRC = '/home/someone/.zshrc';

const records = {
  records: [
    { kind: 'service', name: 'web', record: WEB },
    { kind: 'job', name: 'backup', record: BACKUP },
    { kind: 'files', name: 'dotfiles', record: DOTFILES },
  ],
  unreadable: [],
};

const filesChecks = async (
  files: { path: string; state: 'drifted' | 'missing' | 'unreadable' }[],
) => ({
  fileRecords: [{ digest: await filesRecordDigest(DOTFILES), record: 'dotfiles' }],
  files: files.map(({ path, state }) => ({ path, record: 'dotfiles', since: NOW - HOUR, state })),
});

const serviceCheck = (check: string, state: string, detail = state) => ({
  check,
  detail,
  service: 'web',
  since: NOW - HOUR,
  state,
});

const RUN = { exitStatus: 2, finished: '2026-10-06T03:31:00Z', started: '2026-10-06T03:30:00Z' };
const SUCCESS = {
  exitStatus: 0,
  finished: '2026-10-04T03:31:00Z',
  started: '2026-10-04T03:30:00Z',
};
const runs = (latestSuccess: typeof SUCCESS | null) => ({
  jobs: [{ job: 'backup', latestRun: RUN, latestSuccess }],
  unreadable: [],
});

const PAIRED = [{ name: 'server-1', paired: true }];
const attention = (h: Hub, systems = PAIRED) => readAttention(h.db.sql, { now: NOW, systems });

const only = async (h: Hub, kind: AttentionKind): Promise<Attention> => {
  const found = (await attention(h)).filter((item) => item.kind === kind);
  expect(found).toHaveLength(1);
  const [item] = found;
  if (item === undefined) {
    throw new Error(`no ${kind} item`);
  }
  return item;
};

const drift = (h: Hub, path = ZSHRC) =>
  addCondition(h.db.sql, {
    kind: 'drift',
    raisedAt: -3600,
    reason: 'The file differs from its record.',
    subject: path,
    system: 'server-1',
  });

test('readAttention filters by requested Systems, excludes cleared Conditions, and orders newest first with unpaired last', async () => {
  await using h = await startHub();
  expect(await attention(h, [])).toEqual([]);

  await hear(h, 'server-1', { records });
  await hear(h, 'laptop-1');
  expect(await attention(h)).toEqual([]);

  await addCondition(h.db.sql, {
    clearedAt: -60,
    kind: 'system_stale',
    raisedAt: -3600,
    system: 'server-1',
  });
  await addCondition(h.db.sql, { kind: 'low_disk', raisedAt: -7200, system: 'server-1' });
  await addCondition(h.db.sql, { kind: 'system_stale', raisedAt: -60, system: 'server-1' });
  await addCondition(h.db.sql, { kind: 'system_stale', raisedAt: -30, system: 'laptop-1' });

  expect((await attention(h)).map(({ kind, system }) => [kind, system])).toEqual([
    ['system_stale', 'server-1'],
    ['low_disk', 'server-1'],
  ]);
  const both = await attention(h, [
    { name: 'laptop-1', paired: false },
    { name: 'server-1', paired: true },
  ]);
  expect(both.map(({ kind, system, unpaired }) => [kind, system, unpaired])).toEqual([
    ['system_stale', 'server-1', false],
    ['low_disk', 'server-1', false],
    ['system_stale', 'laptop-1', true],
  ]);
});

test('hot_process keeps stored level, integrates with Fleet/Activity, and judges evidence from evaluation coverage', async () => {
  await using h = await startHub();
  await hear(h, 'server-1');
  const subject = JSON.stringify(['boot-1', 42, '123', 'compiler']);
  await addCondition(h.db.sql, {
    kind: 'hot_process',
    level: 'warning',
    raisedAt: -3600,
    reason: 'compiler (PID 42) above 0.5 cores.',
    subject,
    system: 'server-1',
  });

  expect(await only(h, 'hot_process')).toMatchObject({
    checkedAt: NOW,
    evidence: 'unknown',
    level: 'warning',
  });
  expect(
    (await readFleetGlance(h.db.sql, { now: NOW })).lanes.find(({ name }) => name === 'server-1'),
  ).toMatchObject({ status: 'needs_you' });
  expect(
    (await readActivity(h.db.sql, { now: NOW, range: '24h', system: 'server-1' })).events,
  ).toMatchObject([{ action: 'raised', condition: 'hot_process', level: 'warning' }]);

  const coverage = JSON.stringify({ [subject]: true });
  await h.db.sql`
    INSERT INTO hot_process_evaluations (system, through, coverage)
    VALUES ('server-1', ${new Date(NOW - 15_000)}, ${coverage}::text::jsonb)
  `;
  expect((await only(h, 'hot_process')).evidence).toBe('unknown');

  await h.db.sql`
    UPDATE hot_process_evaluations SET through = ${new Date(NOW)} WHERE system = 'server-1'
  `;
  expect((await only(h, 'hot_process')).evidence).toBe('current');
});

test('Drift enriches current checks with record, hash, and matching file count, including cleared-in-check files', async () => {
  await using h = await startHub();
  await hear(h, 'server-1', {
    checks: await filesChecks([{ path: ZSHRC, state: 'drifted' }]),
    records,
  });
  await drift(h);

  expect(await only(h, 'drift')).toEqual({
    checkedAt: NOW,
    conditionId: '1',
    evidence: 'current',
    firstDetected: NOW - HOUR,
    kind: 'drift',
    level: 'warning',
    othersMatching: 2,
    reason: 'The file differs from its record.',
    record: 'dotfiles',
    sha256: 'b'.repeat(64),
    state: 'drifted',
    subject: ZSHRC,
    system: 'server-1',
    unpaired: false,
  });

  await hear(h, 'server-1', {
    checks: await filesChecks([]),
    receivedAt: NOW + 1000,
    records,
  });
  expect(await only(h, 'drift')).toMatchObject({
    evidence: 'current',
    othersMatching: 2,
    record: 'dotfiles',
    state: undefined,
  });
});

test('Drift marks evidence unknown on unjudged digest/missing files part/unreadable file, and old on stale or missing checks', async () => {
  await using h = await startHub();
  await hear(h, 'server-1');
  await drift(h);
  expect(await only(h, 'drift')).toMatchObject({ checkedAt: undefined, evidence: 'old' });

  await hear(h, 'server-1', {
    checks: await filesChecks([{ path: ZSHRC, state: 'drifted' }]),
    receivedAt: NOW - 3 * HOUR,
    records,
  });
  expect(await only(h, 'drift')).toMatchObject({ checkedAt: NOW - 3 * HOUR, evidence: 'old' });

  await hear(h, 'server-1', {
    checks: {
      fileRecords: [{ digest: 'f'.repeat(64), record: 'dotfiles' }],
      files: [{ path: ZSHRC, record: 'dotfiles', since: NOW - HOUR, state: 'drifted' }],
    },
    receivedAt: NOW - 2000,
    records,
  });
  expect(await only(h, 'drift')).toMatchObject({ evidence: 'unknown', othersMatching: 0 });

  await hear(h, 'server-1', {
    checks: { services: [serviceCheck('supervisor', 'up')] },
    receivedAt: NOW - 1000,
    records,
  });
  expect(await only(h, 'drift')).toMatchObject({ evidence: 'unknown', state: undefined });

  await hear(h, 'server-1', {
    checks: await filesChecks([{ path: ZSHRC, state: 'unreadable' }]),
    receivedAt: NOW,
    records,
  });
  expect(await only(h, 'drift')).toMatchObject({ evidence: 'unknown', state: 'unreadable' });
});

test('Service down orders supervisor check first with target/health, handles unknown checks and unmirrored Services', async () => {
  await using h = await startHub();
  await hear(h, 'server-1', {
    checks: {
      services: [
        serviceCheck('health', 'unhealthy', 'HTTP 503'),
        serviceCheck('supervisor', 'stopped', 'ActiveState=failed'),
      ],
    },
    records,
  });
  await addCondition(h.db.sql, {
    kind: 'service_down',
    raisedAt: -3600,
    reason: 'web is stopped',
    subject: 'web',
    system: 'server-1',
  });

  expect(await only(h, 'service_down')).toMatchObject({
    checkedAt: NOW,
    checks: [
      { check: 'supervisor', detail: 'ActiveState=failed', state: 'stopped' },
      { check: 'health', detail: 'HTTP 503', state: 'unhealthy' },
    ],
    evidence: 'current',
    service: { health: WEB.health, supervisor: 'systemd', target: 'web.service' },
  });

  await hear(h, 'server-1', {
    checks: { services: [serviceCheck('supervisor', 'unknown')] },
    receivedAt: NOW + 1000,
    records: { records: [], unreadable: [] },
  });
  expect(await only(h, 'service_down')).toMatchObject({
    evidence: 'unknown',
    service: undefined,
  });
});

test('job Conditions attach scheduler target, latestRun/latestSuccess, schedule, and mark stale runs old', async () => {
  await using h = await startHub();
  await hear(h, 'server-1', { receivedAt: NOW - 3 * HOUR, records, runs: runs(SUCCESS) });
  await addCondition(h.db.sql, {
    kind: 'job_failing',
    raisedAt: -3600,
    reason: 'backup exited with status 2.',
    subject: 'backup',
    system: 'server-1',
  });
  await addCondition(h.db.sql, {
    kind: 'job_overdue',
    raisedAt: -3600,
    reason: 'backup is 2 days overdue',
    subject: 'backup',
    system: 'server-1',
  });

  expect(await only(h, 'job_failing')).toMatchObject({
    checkedAt: NOW - 3 * HOUR,
    evidence: 'old',
    job: { scheduler: 'systemd-timer', target: 'backup.timer' },
    latestRun: { exitStatus: 2 },
    reason: 'backup exited with status 2.',
  });
  expect(await only(h, 'job_overdue')).toMatchObject({
    latestSuccess: { exitStatus: 0 },
    schedule: [{ hour: 3, minute: 30 }],
  });

  await hear(h, 'server-1', {
    receivedAt: NOW,
    records: { records: [], unreadable: [] },
    runs: runs(null),
  });
  expect(await only(h, 'job_overdue')).toMatchObject({
    evidence: 'current',
    job: undefined,
    latestSuccess: undefined,
    schedule: [],
  });
});

test('System Conditions enrich low_disk (with mount freshness), system_stale, and reports_rejected', async () => {
  await using h = await startHub();
  await hear(h, 'server-1', { receivedAt: NOW - 3 * HOUR });
  await addCondition(h.db.sql, {
    kind: 'low_disk',
    raisedAt: -4 * 3600,
    subject: '/System/Volumes/Data',
    system: 'server-1',
  });
  await addCondition(h.db.sql, {
    kind: 'system_stale',
    raisedAt: -60,
    reason: 'no Report for 3 hours',
    system: 'server-1',
  });
  await addCondition(h.db.sql, {
    kind: 'reports_rejected',
    raisedAt: -3600,
    reason: 'schema version 9 is not supported',
    system: 'server-1',
  });
  await h.db
    .sql`UPDATE conditions SET latest_at = ${new Date(NOW - MINUTE)} WHERE kind = 'reports_rejected'`;

  expect(await only(h, 'low_disk')).toMatchObject({
    checkedAt: NOW - 3 * HOUR,
    disk: { mount: '/System/Volumes/Data' },
    evidence: 'old',
  });
  expect(await only(h, 'system_stale')).toMatchObject({
    checkedAt: NOW - 3 * HOUR,
    evidence: 'current',
    lastSeenAt: NOW - 3 * HOUR,
    sleeps: false,
  });
  expect(await only(h, 'reports_rejected')).toMatchObject({
    checkedAt: NOW - MINUTE,
    evidence: 'current',
  });

  // Fresh Vitals make low_disk current, and a missing mount leaves disk undefined.
  await hear(h, 'server-1');
  await h.db.sql`UPDATE conditions SET subject = '/gone' WHERE kind = 'low_disk'`;
  expect(await only(h, 'low_disk')).toMatchObject({
    checkedAt: NOW,
    disk: undefined,
    evidence: 'current',
  });
});

test('file_unreadable lists unreadable files of judged records unless covered by Drift, and skips drifted/unjudged files', async () => {
  await using h = await startHub();
  await hear(h, 'server-1', {
    checks: {
      fileRecords: [{ digest: 'f'.repeat(64), record: 'dotfiles' }],
      files: [{ path: ZSHRC, record: 'dotfiles', since: NOW - HOUR, state: 'unreadable' }],
    },
    receivedAt: NOW - 3000,
    records,
  });
  expect(await attention(h)).toEqual([]);

  await hear(h, 'server-1', {
    checks: await filesChecks([{ path: ZSHRC, state: 'drifted' }]),
    receivedAt: NOW - 2000,
    records,
  });
  expect(await attention(h)).toEqual([]);

  await hear(h, 'server-1', {
    checks: await filesChecks([{ path: ZSHRC, state: 'unreadable' }]),
    receivedAt: NOW - 1000,
    records,
  });
  expect(await attention(h)).toEqual([
    {
      checkedAt: NOW - 1000,
      evidence: 'unknown',
      firstDetected: NOW - HOUR,
      kind: 'file_unreadable',
      record: 'dotfiles',
      sha256: 'b'.repeat(64),
      subject: ZSHRC,
      system: 'server-1',
      unpaired: false,
    },
  ]);

  await drift(h);
  expect((await attention(h)).map(({ kind }) => kind)).toEqual(['drift']);
});

test('checks_missing flags stopped checks and runs while System keeps reporting, and stays quiet when fresh or empty', async () => {
  await using h = await startHub();
  // Never sent checks -> nothing flagged.
  await hear(h, 'server-1', { receivedAt: NOW - 4 * HOUR, records });
  expect(await attention(h)).toEqual([]);

  // Checks & runs over 2h old while System keeps reporting -> both flagged.
  await hear(h, 'server-1', {
    checks: { services: [serviceCheck('supervisor', 'up')] },
    receivedAt: NOW - 3 * HOUR,
    records,
    runs: runs(null),
  });
  await hear(h, 'server-1');
  expect(
    (await attention(h))
      .filter((item) => item.kind === 'checks_missing')
      .map((item) => item.set)
      .toSorted(),
  ).toEqual(['checks', 'runs']);

  // Fresh checks & runs within 2h -> cleared.
  await hear(h, 'server-1', {
    checks: { services: [serviceCheck('supervisor', 'up')] },
    receivedAt: NOW - HOUR,
    records,
    runs: runs(null),
  });
  await hear(h, 'server-1', { receivedAt: NOW + 1000 });
  expect(await attention(h)).toEqual([]);
});

const managerAt = (observedAt: number) => ({
  installation: 'system',
  manager: 'apt',
  observedAt,
  result: {
    kind: 'available',
    metadataAt: NOW,
    updates: [{ available: '2', installed: '1', name: 'openssl', security: true }],
  },
});

test('update and reboot attention judge actual observations independently of Vitals and respect the 24h boundary', async () => {
  await using h = await startHub();
  await hear(h, 'server-1');
  await addCondition(h.db.sql, {
    kind: 'pending_update',
    level: 'warning',
    raisedAt: -3600,
    reason: '1 APT package is out of date.',
    subject: '["apt","system"]',
    system: 'server-1',
  });
  await addCondition(h.db.sql, {
    kind: 'reboot_required',
    level: 'note',
    raisedAt: -3600,
    reason: 'A reboot is required.',
    subject: '',
    system: 'server-1',
  });

  await h.db
    .sql`INSERT INTO update_managers (system, manager, installation, observed_at, observation)
    VALUES ('server-1', 'apt', 'system', ${new Date(NOW - 25 * HOUR)}, ${JSON.stringify(managerAt(NOW - 25 * HOUR))}::text::jsonb)`;
  await h.db.sql`INSERT INTO reboot_observations (system, observed_at, observation)
    VALUES ('server-1', ${new Date(NOW - MINUTE)}, ${JSON.stringify({ kind: 'unavailable', observedAt: NOW - MINUTE, reason: 'Permission denied' })}::text::jsonb)`;

  expect(await only(h, 'pending_update')).toMatchObject({
    checkedAt: NOW - 25 * HOUR,
    evidence: 'old',
    level: 'warning',
  });
  expect(await only(h, 'reboot_required')).toMatchObject({
    checkedAt: NOW - MINUTE,
    evidence: 'unknown',
    level: 'note',
  });
  expect(
    (await readActivity(h.db.sql, { now: NOW, range: '24h', system: 'server-1' })).events.map(
      (e) => (e.kind === 'condition' ? [e.condition, e.level] : []),
    ),
  ).toEqual([['pending_update', 'warning']]);

  // Exactly at 24h boundary is current.
  await h.db.sql`UPDATE update_managers SET observed_at = ${new Date(NOW - 24 * HOUR)},
    observation = ${JSON.stringify(managerAt(NOW - 24 * HOUR))}::text::jsonb`;
  expect((await only(h, 'pending_update')).evidence).toBe('current');
});

test('malformed update or reboot observations mark only that item old+unreadable and leave other Systems untouched', async () => {
  await using h = await startHub();
  const valid = {
    installation: 'system',
    manager: 'apt',
    observedAt: NOW - MINUTE,
    result: {
      kind: 'available',
      metadataAt: NOW,
      updates: [{ available: '2', installed: '1', name: 'openssl:amd64', security: true }],
    },
  };
  await hear(h, 'server-1');
  await hear(h, 'laptop-1');
  for (const system of ['server-1', 'laptop-1']) {
    // oxlint-disable-next-line no-await-in-loop -- two fixture rows.
    await addCondition(h.db.sql, {
      kind: 'pending_update',
      level: 'warning',
      raisedAt: -3600,
      reason: '1 APT package is out of date.',
      subject: '["apt","system"]',
      system,
    });
  }
  await addCondition(h.db.sql, {
    kind: 'reboot_required',
    level: 'note',
    raisedAt: -3600,
    reason: 'A reboot is required.',
    subject: '',
    system: 'server-1',
  });
  await h.db
    .sql`INSERT INTO update_managers (system, manager, installation, observed_at, observation)
    VALUES ('server-1', 'apt', 'system', ${new Date(NOW)}, '{"manager":"apt"}'::jsonb),
           ('laptop-1', 'apt', 'system', ${new Date(valid.observedAt)}, ${JSON.stringify(valid)}::text::jsonb)`;
  await h.db.sql`INSERT INTO reboot_observations (system, observed_at, observation)
    VALUES ('server-1', ${new Date(NOW)}, '{"kind":"nonsense"}'::jsonb)`;

  const items = await attention(h, [
    { name: 'server-1', paired: true },
    { name: 'laptop-1', paired: true },
  ]);
  const of = (system: string, kind: AttentionKind) =>
    items.find((item) => item.system === system && item.kind === kind);

  expect(of('server-1', 'pending_update')).toMatchObject({ evidence: 'old', unreadable: true });
  expect(of('server-1', 'reboot_required')).toMatchObject({ evidence: 'old', unreadable: true });
  expect(of('laptop-1', 'pending_update')).toMatchObject({ evidence: 'current' });
  expect(of('laptop-1', 'pending_update')).not.toHaveProperty('unreadable');
});

test('clock_skew enforces the 10-minute Report boundary and service_restarted preserves reason with or without a Service record', async () => {
  await using h = await startHub();
  await hear(h, 'server-1', { receivedAt: NOW - 10 * MINUTE, records });
  await addCondition(h.db.sql, {
    kind: 'clock_skew',
    level: 'warning',
    raisedAt: -3600,
    reason: "Its clock is 2 min 10 s ahead of the Hub's.",
    subject: '',
    system: 'server-1',
  });
  await addCondition(h.db.sql, {
    kind: 'service_restarted',
    level: 'note',
    raisedAt: -3600,
    reason: 'The Service stopped once.',
    subject: 'web',
    system: 'server-1',
  });

  expect(await only(h, 'clock_skew')).toMatchObject({
    checkedAt: NOW - 10 * MINUTE,
    evidence: 'current',
  });
  expect(await only(h, 'service_restarted')).toMatchObject({
    evidence: 'current',
    level: 'note',
    service: { health: WEB.health, supervisor: 'systemd', target: 'web.service' },
  });

  await hear(h, 'laptop-1', { receivedAt: NOW - 10 * MINUTE - 1000 });
  await addCondition(h.db.sql, {
    kind: 'clock_skew',
    level: 'warning',
    raisedAt: -3600,
    reason: "Its clock is 2 min 10 s ahead of the Hub's.",
    subject: '',
    system: 'laptop-1',
  });
  const laptopSkew = (await attention(h, [{ name: 'laptop-1', paired: true }])).find(
    (item) => item.kind === 'clock_skew',
  );
  expect(laptopSkew).toMatchObject({ checkedAt: NOW - 10 * MINUTE - 1000, evidence: 'old' });

  await h.db.sql`DELETE FROM mirrored_records`;
  expect(await only(h, 'service_restarted')).toMatchObject({ service: undefined });
});
