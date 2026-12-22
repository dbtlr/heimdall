import { describe, expect, test } from 'bun:test';

import {
  NOW,
  parseConditionLimits,
  push,
  report,
  startHub,
  storeConditionLimits,
  timeline,
  unpair,
} from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import type { SentServiceStop } from '@heimdall/schema';

import { parseServiceDetailInput, readServiceDetail } from './service-detail.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const { addCondition, addVitals } = timeline(NOW);
const secondsAgo = (ms: number) => -ms / 1000;

const WEB = { name: 'web', supervisor: 'systemd', unit: 'web.service' };
const records = { records: [{ kind: 'service', name: 'web', record: WEB }], unreadable: [] };
const checks = {
  services: [
    {
      check: 'supervisor',
      detail: 'ActiveState=active',
      service: 'web',
      since: NOW - DAY,
      state: 'up',
    },
  ],
};

const stop = (over: Partial<SentServiceStop> = {}): SentServiceStop => ({
  exitStatus: 1,
  ongoing: false,
  restarts: 2,
  result: 'exit-code',
  service: 'web',
  startedAt: NOW - HOUR + MINUTE,
  stoppedAt: NOW - HOUR,
  ...over,
});

const hear = async (h: Hub, system: string, sections: Record<string, unknown> = {}) => {
  h.clock.now = NOW;
  const response = await push(
    h.hub,
    { ...report(system, [NOW]), ...sections },
    { token: `${system.split('-')[0]}-token` },
  );
  expect(response.status).toBe(200);
};

const read = (h: Hub, system = 'server-1', service = 'web') =>
  readServiceDetail(h.db.sql, { now: NOW, service, system });

describe('parseServiceDetailInput', () => {
  test('parses System, Service, and integer stop, and rejects missing or empty names', () => {
    expect(parseServiceDetailInput({ name: 'server-1', service: 'web', stop: 5 })).toEqual({
      name: 'server-1',
      service: 'web',
      stop: 5,
    });
    expect(
      parseServiceDetailInput({ name: 'server-1', service: 'web', stop: 'x' }).stop,
    ).toBeUndefined();
    expect(() => parseServiceDetailInput({ service: 'web' })).toThrow('names no System');
    expect(() => parseServiceDetailInput({ name: 'server-1', service: '' })).toThrow(
      'names no Service',
    );
  });
});

test('reads recorded Service, checks, open note, stops newest first, empty defaults, unknown undefined, and unpaired state', async () => {
  await using h = await startHub();
  await hear(h, 'server-1', { records });
  expect(await read(h, 'nobody-1')).toBeUndefined();
  expect(await read(h, 'server-1', 'ghost')).toBeUndefined();

  const empty = await read(h);
  expect(empty).toMatchObject({
    installed: { missingApplication: undefined, upstream: null, version: null },
    installs: [],
    note: undefined,
    stops: [],
  });

  await hear(h, 'server-1', {
    checks,
    records,
    serviceStops: {
      stops: [
        stop({ startedAt: NOW - 5 * HOUR + MINUTE, stoppedAt: NOW - 5 * HOUR }),
        stop(),
        stop({ service: 'other' }),
        stop({ startedAt: NOW - 100 * DAY + MINUTE, stoppedAt: NOW - 100 * DAY }),
      ],
    },
  });
  await addCondition(h.db.sql, {
    kind: 'service_restarted',
    level: 'note',
    raisedAt: -3600,
    reason: 'The Service stopped twice.',
    subject: 'web',
    system: 'server-1',
  });
  await addCondition(h.db.sql, {
    clearedAt: -60,
    kind: 'service_restarted',
    level: 'note',
    raisedAt: -7200,
    subject: 'web',
    system: 'server-1',
  });

  const found = await read(h);
  expect(found?.recorded).toEqual({
    checks: [{ check: 'supervisor', detail: 'ActiveState=active', since: NOW - DAY, state: 'up' }],
    name: 'web',
    supervisor: 'systemd',
  });
  expect(found?.unit).toBe('web.service');
  expect(found?.note).toMatchObject({ raisedAt: NOW - HOUR, reason: 'The Service stopped twice.' });
  expect(found?.stops.map(({ service, stoppedAt }) => [service, Date.parse(stoppedAt)])).toEqual([
    ['web', NOW - HOUR],
    ['web', NOW - 5 * HOUR],
    ['web', NOW - 100 * DAY],
  ]);

  await unpair(h.db.sql, 'server-1');
  expect((await read(h))?.recorded?.name).toBe('web');
});

test('reads raises and clears of Service down Conditions open within 90 days, including straddling and older still-open ones', async () => {
  await using h = await startHub();
  await hear(h, 'server-1', { records });
  const down = (over: { clearedAt?: number; raisedAt: number; subject?: string }) =>
    addCondition(h.db.sql, {
      kind: 'service_down',
      reason: 'Stopped: ActiveState=failed',
      subject: 'web',
      system: 'server-1',
      ...over,
    });
  const recent = await down({ clearedAt: -3600, raisedAt: -7200 });
  await down({ clearedAt: -99 * 86_400, raisedAt: -100 * 86_400 });
  const straddling = await down({ clearedAt: -89 * 86_400, raisedAt: -91 * 86_400 });
  const open = await down({ raisedAt: -120 * 86_400 });
  await down({ raisedAt: -60, subject: 'other' });
  await addCondition(h.db.sql, {
    clearedAt: -60,
    kind: 'service_restarted',
    level: 'note',
    raisedAt: -120,
    subject: 'web',
    system: 'server-1',
  });

  const found = await read(h);
  expect(found?.downs.map(({ condition, kind }) => [condition, kind])).toEqual([
    [recent, 'raised'],
    [recent, 'cleared'],
    [straddling, 'raised'],
    [straddling, 'cleared'],
    [open, 'raised'],
  ]);
});

test('forgotten Services open when they have stops, open Conditions, or recent cleared service_down, and stay undefined otherwise', async () => {
  await using h = await startHub();
  const since = NOW - 100 * DAY;
  await hear(h, 'server-1', {
    serviceStops: { stops: [stop({ ongoing: true, startedAt: null, stoppedAt: since })] },
  });
  expect(await read(h, 'server-1', 'web')).toMatchObject({
    recorded: undefined,
    stops: [{ ongoing: true, stoppedAt: new Date(since).toISOString() }],
  });

  await addCondition(h.db.sql, {
    kind: 'service_restarted',
    level: 'note',
    raisedAt: -60,
    subject: 'restarted',
    system: 'server-1',
  });
  await addCondition(h.db.sql, {
    clearedAt: -30,
    kind: 'service_restarted',
    level: 'note',
    raisedAt: -60,
    subject: 'cleared-note',
    system: 'server-1',
  });
  await addCondition(h.db.sql, {
    clearedAt: -89 * 86_400,
    kind: 'service_down',
    raisedAt: -89 * 86_400 - 60,
    subject: 'recent-down',
    system: 'server-1',
  });
  await addCondition(h.db.sql, {
    clearedAt: -100 * 86_400,
    kind: 'service_down',
    raisedAt: -100 * 86_400 - 60,
    subject: 'old-down',
    system: 'server-1',
  });

  expect(await read(h, 'server-1', 'restarted')).toMatchObject({ recorded: undefined, stops: [] });
  expect(await read(h, 'server-1', 'cleared-note')).toBeUndefined();
  expect((await read(h, 'server-1', 'recent-down'))?.downs.map(({ kind }) => kind)).toEqual([
    'raised',
    'cleared',
  ]);
  expect(await read(h, 'server-1', 'old-down')).toBeUndefined();
});

test('reads installed version, upstream, install history, and missingApplication', async () => {
  await using h = await startHub();
  const withApplication = (version: string) => ({
    records: [
      {
        kind: 'application',
        name: 'web-software',
        record: { name: 'web-software', source: 'apt:web', version },
      },
      { kind: 'service', name: 'web', record: { ...WEB, application: 'web-software' } },
    ],
    unreadable: [],
  });
  await hear(h, 'server-1', { records: withApplication('1.0') });
  h.clock.now = NOW + HOUR;
  expect(
    (
      await push(
        h.hub,
        { ...report('server-1', [NOW + HOUR]), records: withApplication('1.1') },
        { token: 'server-token' },
      )
    ).status,
  ).toBe(200);

  const upgraded = await readServiceDetail(h.db.sql, {
    now: NOW + 2 * HOUR,
    service: 'web',
    system: 'server-1',
  });
  expect(upgraded?.installed).toEqual({
    missingApplication: undefined,
    upstream: 'apt:web',
    version: '1.1',
  });
  expect(upgraded?.installs.map(({ version, was }) => [version, was])).toEqual([['1.1', '1.0']]);

  await hear(h, 'laptop-1', {
    records: {
      records: [{ kind: 'service', name: 'web', record: { ...WEB, application: 'web-software' } }],
      unreadable: [],
    },
  });
  expect((await read(h, 'laptop-1'))?.installed).toEqual({
    missingApplication: 'web-software',
    upstream: null,
    version: null,
  });
});

test('reads latest upstream check, failure, and retained releases for the current upstream only', async () => {
  await using h = await startHub();
  await hear(h, 'server-1', { records });
  await h.db.sql`DELETE FROM service_versions`;
  await h.db.sql`
    INSERT INTO service_versions (system, service, version, upstream, first_seen_at) VALUES
      ('server-1', 'web', '1.0', 'npm:old', ${new Date(NOW - 120 * DAY)}),
      ('server-1', 'web', '1.0', 'github:owner/web', ${new Date(NOW - 100 * DAY)}),
      ('server-1', 'web', '2.0', 'github:owner/web', ${new Date(NOW - DAY)})
  `;
  await h.db.sql`
    INSERT INTO upstream_checks (upstream, releases, checked_at, succeeded_at, failure, next_check_at) VALUES
      ('github:owner/web', '{"":"3.0"}', ${new Date(NOW)}, ${new Date(NOW - HOUR)}, 'Rate limited', ${new Date(NOW)}),
      ('npm:old', '{"":"9.0"}', ${new Date(NOW)}, ${new Date(NOW)}, null, ${new Date(NOW)})
  `;
  await h.db.sql`
    INSERT INTO upstream_releases (upstream, version, first_found_at) VALUES
      ('github:owner/web', '1.1', ${new Date(NOW - 95 * DAY)}),
      ('github:owner/web', '2.0', ${new Date(NOW - 2 * DAY)}),
      ('github:owner/web', '3.0', ${new Date(NOW - HOUR)}),
      ('npm:old', '9.0', ${new Date(NOW - HOUR)})
  `;

  const found = await read(h);
  expect(found?.update).toEqual({
    failure: { at: NOW, reason: 'Rate limited', succeededAt: NOW - HOUR },
    status: { kind: 'update', since: NOW - HOUR, source: 'upstream', version: '3.0' },
  });
  expect(found?.updates).toEqual([
    { at: NOW - HOUR, version: '3.0' },
    { at: NOW - 2 * DAY, version: '2.0' },
  ]);
});

test('reads same-System package manager updates while skipping withdrawn, malformed, and other-System rows', async () => {
  await using h = await startHub();
  await hear(h, 'server-1', { records });
  await hear(h, 'laptop-1', { records });
  await h.db
    .sql`UPDATE service_versions SET version = '1.0', upstream = 'apt:web' WHERE service = 'web'`;
  const observation = JSON.stringify({
    installation: '/',
    manager: 'apt',
    observedAt: NOW,
    result: {
      kind: 'available',
      metadataAt: NOW,
      updates: [{ available: '2.0', installed: '1.0', name: 'web:amd64', security: null }],
    },
  });
  await h.db.sql`
    INSERT INTO update_managers (system, manager, installation, observed_at, observation, withdrawn) VALUES
      ('server-1', 'apt', '/', ${new Date(NOW)}, ${observation}::text::jsonb, true),
      ('server-1', 'apt', '/invalid', ${new Date(NOW)}, '{"bad":"observation"}', false)
  `;
  expect((await read(h))?.update.status).toBeUndefined();

  await h.db.sql`UPDATE update_managers SET withdrawn = false WHERE installation = '/'`;
  expect((await read(h))?.update).toEqual({
    failure: undefined,
    status: { kind: 'update', source: 'APT', version: '2.0' },
  });
  expect((await read(h, 'laptop-1'))?.update.status).toBeUndefined();
});

test('availability strip merges 5m rollups since 91d ago, and existedSince takes earliest Service evidence', async () => {
  await using h = await startHub();
  await hear(h, 'server-1', { records });
  await hear(h, 'laptop-1', { records });
  await h.db.sql`DELETE FROM service_versions`;
  await h.db.sql`DELETE FROM records_first_mirrored`;

  expect((await read(h))?.existedSince).toBeUndefined();

  await addVitals(h.db.sql, 'server-1', secondsAgo(2 * HOUR));
  await addVitals(h.db.sql, 'server-1', secondsAgo(2 * HOUR - 5 * MINUTE));
  await addVitals(h.db.sql, 'server-1', secondsAgo(90 * DAY + HOUR));
  await addVitals(h.db.sql, 'server-1', secondsAgo(92 * DAY));
  await addVitals(h.db.sql, 'laptop-1', secondsAgo(10 * DAY));

  expect((await read(h))?.reported).toEqual([
    { from: NOW - 90 * DAY - HOUR, to: NOW - 90 * DAY - HOUR + 5 * MINUTE },
    { from: NOW - 2 * HOUR, to: NOW - 2 * HOUR + 10 * MINUTE },
  ]);

  await h.db.sql`
    INSERT INTO records_first_mirrored (system, kind, name, first_mirrored_at) VALUES
      ('server-1', 'service', 'web', ${new Date(NOW - 30 * DAY)}),
      ('server-1', 'job', 'web', ${new Date(NOW - 80 * DAY)}),
      ('laptop-1', 'service', 'web', ${new Date(NOW - 80 * DAY)})
  `;
  expect((await read(h))?.existedSince).toBe(NOW - 30 * DAY);

  await h.db.sql`
    INSERT INTO service_versions (system, service, version, upstream, first_seen_at)
    VALUES ('server-1', 'web', '1.0', null, ${new Date(NOW - 40 * DAY)})
  `;
  expect((await read(h))?.existedSince).toBe(NOW - 40 * DAY);

  await addCondition(h.db.sql, {
    clearedAt: -99 * 86_400,
    kind: 'service_down',
    raisedAt: -100 * 86_400,
    subject: 'web',
    system: 'server-1',
  });
  expect((await read(h))?.existedSince).toBe(NOW - 100 * DAY);
});

test('selects the newest or requested stop with surrounding Vitals and limits, falling back when missing', async () => {
  await using h = await startHub();
  await h.db.sql.begin((tx) =>
    storeConditionLimits(tx, parseConditionLimits({ cpu: { percent: 77 }, systems: {} })),
  );
  await hear(h, 'server-1', { records });
  expect((await read(h))?.selection).toBeUndefined();

  await hear(h, 'server-1', {
    records,
    serviceStops: {
      stops: [stop({ startedAt: NOW - 5 * HOUR + MINUTE, stoppedAt: NOW - 5 * HOUR }), stop()],
    },
  });
  await addVitals(h.db.sql, 'server-1', secondsAgo(5 * HOUR), 30);
  await addVitals(h.db.sql, 'server-1', secondsAgo(HOUR - 10 * MINUTE), 70);

  const newest = await read(h);
  const older = await readServiceDetail(h.db.sql, {
    now: NOW,
    service: 'web',
    stop: NOW - 5 * HOUR,
    system: 'server-1',
  });
  const missing = await readServiceDetail(h.db.sql, {
    now: NOW,
    service: 'web',
    stop: 1,
    system: 'server-1',
  });

  expect(newest?.selection?.span).toEqual({ from: NOW - HOUR, to: NOW - HOUR + MINUTE });
  expect(newest?.selection?.vitals.points.map(({ cpu }) => cpu)).toEqual([70]);
  expect(newest?.selection?.vitals.limits.cpuPercent).toBe(77);
  expect(older?.selection?.vitals.points.map(({ cpu }) => cpu)).toEqual([30]);
  expect(missing?.selection?.span.from).toBe(NOW - HOUR);
});
