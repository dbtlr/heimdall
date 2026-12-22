import { expect, test } from 'bun:test';
import { rm } from 'node:fs/promises';

import {
  appliedSettings,
  applyDocument,
  changeSettings,
  deliveryEdits,
  documentLimits,
  hubStatusRecorder,
  LIMITS_AREA,
  NOW,
  secretKeyPath,
  startHub,
  testDelivery,
} from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import { HubSettingsReadSchema } from '@heimdall/schema';
import type { SQL } from 'bun';

import { MINUTE, SECRET_URL, started, STARTED, startOf } from './hub-settings-testing.ts';
import { readHubSettings } from './hub-settings.ts';

const read = async (h: Hub, system?: string) => {
  const answer = await readHubSettings(h.db.sql, {
    now: NOW,
    query: system === undefined ? {} : { system },
  });
  expect(answer).toBeDefined();
  return HubSettingsReadSchema.parse(answer);
};

test('a Hub on built-in defaults reads every value as Built-in, and every System inherits', async () => {
  await using h = await startHub();
  await started(h);
  const settings = await read(h);
  expect(settings.hub).toEqual({
    lastHeardAt: new Date(NOW).toISOString(),
    settingsRecorded: true,
    silent: false,
    startedAt: new Date(STARTED).toISOString(),
    status: 'recorded',
    version: '1.2.3',
  });
  expect(settings.startup).toEqual({
    configFile: { valuesRead: false },
    database: { source: 'environment' },
    host: { source: 'builtin', value: '127.0.0.1' },
    insightReader: { source: 'builtin', value: null },
    listening: '127.0.0.1:8080',
    port: { source: 'builtin', value: '8080' },
  });
  expect(settings.delivery).toMatchObject({
    on: false,
    server: null,
    source: 'stored',
    state: 'not_set_up',
    stored: [],
    token: 'not_set',
    topic: 'not_set',
  });
  expect(settings.conditionLimits).toMatchObject({
    fleet: { set: [], source: 'builtin' },
    omitted: { systems: 0 },
    pairedSystems: 2,
    systems: [],
    systemsSettingOwn: 0,
  });
  expect(settings.conditionLimits.builtin?.disk).toEqual(
    settings.conditionLimits.fleet.limits?.disk,
  );
  expect(settings.retention.rawVitalsDays).toEqual({ source: 'builtin', value: 14 });
  expect(settings.prices.source).toEqual({ source: 'builtin', value: { kind: 'off' } });
  expect(settings.passes.find((p) => p.pass === 'prices')).toMatchObject({
    off: true,
    state: 'ok',
  });
});

test('file-managed values, a flag over the file and a variable read with their own sources', async () => {
  await using h = await startHub();
  await started(h, {
    start: startOf({
      argv: ['serve', '--port', '9000'],
      config: { host: '0.0.0.0', port: 8081, prices: { overrides: '/srv/prices.json' } },
      env: {
        HEIMDALL_DATABASE_URL: SECRET_URL,
        HEIMDALL_PRICE_SOURCE: 'https://prices.example/l.json',
      },
      options: {
        host: '0.0.0.0',
        'insight-reader': undefined,
        port: '9000',
        'price-source': { kind: 'list', url: new URL('https://prices.example/l.json?key=k1') },
      },
      priceOverrideModels: 3,
    }),
  });
  const settings = await read(h);
  expect(settings.startup.host).toEqual({ source: 'file', value: '0.0.0.0' });
  expect(settings.startup.port).toEqual({ source: 'flag', value: '9000' });
  expect(settings.startup.configFile).toEqual({ valuesRead: true });
  expect(settings.prices.source).toEqual({
    source: 'environment',
    value: { kind: 'list', url: 'https://prices.example/l.json' },
  });
  expect(settings.prices.overrides).toEqual({ models: 3, source: 'file' });
});

test('a fleet default and a System that sets its own read apart from what is inherited', async () => {
  await using h = await startHub();
  await started(h, {
    section: { disk: { alert: 92 }, systems: { 'laptop-1': { clock: { warning: 150 } } } },
  });
  const settings = await read(h);
  const limits = settings.conditionLimits;
  expect(limits.builtin?.disk.alert).toBe(90);
  const imported = { manager: null, origin: 'imported', setBy: null };
  expect(limits.fleet).toMatchObject({
    set: ['disk.alert'],
    source: 'stored',
    stored: [{ ...imported, field: 'disk.alert', value: 92 }],
  });
  expect(limits.fleet.limits?.disk.alert).toBe(92);
  expect(limits.systems).toHaveLength(1);
  expect(limits.systems[0]).toMatchObject({
    paired: true,
    set: ['clock.warning'],
    source: 'stored',
    stored: [{ ...imported, field: 'clock.warning', value: 150 }],
    system: 'laptop-1',
  });
  expect(limits.systems[0]?.limits.clock.warning).toBe(150);
  // laptop-1 inherits the fleet's disk alert.
  expect(limits.systems[0]?.limits.disk.alert).toBe(92);
  expect(limits.systemsSettingOwn).toBe(1);

  const server = await read(h, 'server-1');
  expect(server.system).toBe('server-1');
  expect(server.conditionLimits.systems).toEqual([]);
  const laptop = await read(h, 'laptop-1');
  expect(laptop.conditionLimits.systems.map((s) => s.system)).toEqual(['laptop-1']);
  expect(
    await readHubSettings(h.db.sql, { now: NOW, query: { system: 'nowhere-1' } }),
  ).toBeUndefined();
});

test('a managed limit reads with its manager, and an initial one with the manager it came from', async () => {
  await using h = await startHub();
  await started(h);
  const document = {
    initial: { conditions: { disk: { note: 60 } } },
    managed: { conditions: { disk: { alert: 92 } } },
  };
  await h.db.sql.begin((tx) =>
    applyDocument(
      tx,
      [{ area: LIMITS_AREA, document: documentLimits(document), section: undefined }],
      { actor: { id: null, kind: 'cli', name: null }, manager: 'fleet-1', now: NOW },
    ),
  );
  const setBy = { id: null, kind: 'cli', name: 'fleet-1' };
  expect((await read(h)).conditionLimits.fleet.stored).toMatchObject([
    { field: 'disk.alert', manager: 'fleet-1', origin: 'set', setBy },
    { field: 'disk.note', manager: null, origin: 'initial', setBy },
  ]);
});

test('an older Hub that recorded nothing it applied reads every source as Unknown', async () => {
  await using h = await startHub();
  await started(h, {
    section: { systems: { 'laptop-1': { clock: { warning: 150 } } } },
    start: null,
  });
  await h.db.sql`UPDATE condition_limits SET overrides = NULL`;
  const settings = await read(h);
  expect(settings.hub.settingsRecorded).toBe(false);
  expect(settings.startup).toEqual({
    configFile: { valuesRead: null },
    database: { source: 'unknown' },
    host: { source: 'unknown', value: null },
    insightReader: { source: 'unknown', value: null },
    listening: null,
    port: { source: 'unknown', value: null },
  });
  expect(settings.delivery).toMatchObject({
    server: null,
    source: 'unknown',
    state: 'not_set_up',
    token: null,
    topic: null,
  });
  expect(settings.conditionLimits.builtin).toBeNull();
  expect(settings.conditionLimits.fleet).toMatchObject({ set: null, source: 'unknown' });
  expect(settings.conditionLimits.systems[0]).toMatchObject({ set: null, source: 'unknown' });
  expect(settings.retention.rawVitalsDays).toEqual({ source: 'unknown', value: null });
  expect(settings.prices.source).toEqual({ source: 'unknown', value: null });
});

test('a Hub older than the applied column, or with no status row, still reads', async () => {
  await using h = await startHub({ fresh: true });
  await started(h, { start: null });
  await h.db.sql`ALTER TABLE hub_status DROP COLUMN applied`;
  await h.db.sql`ALTER TABLE condition_limits DROP COLUMN overrides`;
  const settings = await read(h);
  expect(settings.hub.settingsRecorded).toBe(false);
  expect(settings.conditionLimits.fleet.source).toBe('unknown');
  await h.db.sql`DELETE FROM hub_status`;
  const empty = await read(h);
  expect(empty.hub).toMatchObject({ settingsRecorded: false, status: 'empty', version: null });
  expect(empty.delivery.state).toBe('unknown');
});

test('a stopped Hub keeps the last settings it applied and reads as silent', async () => {
  await using h = await startHub();
  await started(h, { heardAt: NOW - 30 * MINUTE });
  const settings = await read(h);
  expect(settings.hub).toMatchObject({
    lastHeardAt: new Date(NOW - 30 * MINUTE).toISOString(),
    settingsRecorded: true,
    silent: true,
  });
  expect(settings.startup.host).toEqual({ source: 'builtin', value: '127.0.0.1' });
  expect(settings.passes.every((p) => p.state !== 'warning')).toBe(true);
});

test('delivery reads its server, never its topic or token, and fails as Hub status says', async () => {
  await using h = await startHub();
  await started(h, {
    delivery: {
      dashboard: 'https://dashboard.example/',
      token: 'tk_s3cret',
      topic: 'heimdall-x7Qp',
      url: 'https://ntfy.example.net/',
    },
    start: startOf({
      config: { database: { url: SECRET_URL }, delivery: {} },
      env: {},
    }),
  });
  await h.db.sql`UPDATE delivery_status SET failing_since = ${new Date(NOW - 20 * MINUTE)}`;
  const settings = await read(h);
  expect(settings.delivery).toMatchObject({
    dashboard: 'https://dashboard.example',
    failingSince: new Date(NOW - 20 * MINUTE).toISOString(),
    on: true,
    server: 'https://ntfy.example.net',
    source: 'stored',
    state: 'failing',
    token: 'set',
    topic: 'set',
    version: { state: 'active', storedVersion: 1 },
  });
  expect(settings.startup.database).toEqual({ source: 'file' });
  const text = JSON.stringify(settings);
  for (const secret of ['db-s3cret', 'db.example', 'tk_s3cret', 'x7Qp', '/srv/', 'hub.toml']) {
    expect(text).not.toContain(secret);
  }
});

test('a Hub that restarts as the settings are read shows one Hub, never two mixed', async () => {
  await using h = await startHub();
  await started(h, {
    start: startOf({
      argv: ['serve', '--port', '9000'],
      options: { ...startOf().options, port: '9000' },
    }),
  });
  const restarted = hubStatusRecorder({
    now: () => STARTED + MINUTE,
    sql: h.db.sql,
    warn: () => {},
  });
  const restart = () =>
    restarted.start({
      applied: appliedSettings(startOf({ config: { delivery: {} } })),
      deliveryConfigured: true,
      passes: {},
      version: '2.0.0',
    });
  // The second Hub's start lands just before the snapshot begins.
  const sql = new Proxy(h.db.sql, {
    get: (target, key, receiver) =>
      key === 'begin'
        ? async (...args: Parameters<SQL['begin']>) => {
            await restart();
            return target.begin(...args);
          }
        : Reflect.get(target, key, receiver),
  });
  const answer = HubSettingsReadSchema.parse(await readHubSettings(sql, { now: NOW, query: {} }));
  expect(answer.hub.version).toBe('2.0.0');
  expect(answer.startup.port).toEqual({ source: 'builtin', value: '8080' });
  expect(answer.delivery.state).not.toBe('off');
});

test('an older Hub started after a newer one reads as one that recorded nothing', async () => {
  await using h = await startHub();
  await started(h, {
    start: startOf({
      argv: ['serve', '--port', '9000'],
      options: { ...startOf().options, port: '9000' },
    }),
  });
  // An older release's start statement, which leaves `applied` as it was.
  await h.db.sql`
    INSERT INTO hub_status (version, started_at, delivery_configured, last_runs)
    VALUES ('0.17.0', ${new Date(NOW)}, false, ${h.db.sql.json({ listening: { budget_ms: 30_000, interval_ms: 30_000 } })}::jsonb)
    ON CONFLICT (only_row) DO UPDATE SET version = EXCLUDED.version,
      started_at = EXCLUDED.started_at, delivery_configured = EXCLUDED.delivery_configured,
      last_runs = EXCLUDED.last_runs`;
  const settings = await read(h);
  expect(settings.hub).toMatchObject({ settingsRecorded: false, version: '0.17.0' });
  expect(settings.startup.port).toEqual({ source: 'unknown', value: null });
});

const changeLimits = (h: Hub, edits: { field: string; system: string | null; value: number }[]) =>
  h.db.sql.begin((tx) =>
    changeSettings(tx, LIMITS_AREA, {
      actor: { id: null, kind: 'cli', name: null },
      edits,
      now: NOW,
      operation: 'change_condition_limits',
      section: undefined,
    }),
  );

test('a stored change reads as pending beside the limits still in force, then as active', async () => {
  await using h = await startHub();
  const limits = await started(h, { section: { disk: { alert: 92 } } });
  await changeLimits(h, [
    { field: 'disk.alert', system: null, value: 94 },
    { field: 'disk.alert', system: 'server-1', value: 97 },
  ]);

  const pending = (await read(h)).conditionLimits;
  expect(pending.version).toMatchObject({ activeVersion: 1, state: 'pending', storedVersion: 2 });
  expect(pending.fleet.limits?.disk.alert).toBe(92);
  expect(pending.fleet.stored).toMatchObject([
    { origin: 'set', setBy: { id: null, kind: 'cli', name: null }, value: 94 },
  ]);
  expect(pending.systems).toMatchObject([
    { paired: true, set: [], stored: [{ value: 97 }], system: 'server-1' },
  ]);
  expect(pending.systems[0]?.limits.disk.alert).toBe(92);

  await limits.refresh();
  const active = (await read(h)).conditionLimits;
  expect(active.version).toMatchObject({ activeVersion: 2, state: 'active', storedVersion: 2 });
  expect(active.fleet.limits?.disk.alert).toBe(94);
  expect(active.systems[0]?.limits.disk.alert).toBe(97);
});

test('an older Hub running on stored limits reads as using hub.toml, and the stored version as pending', async () => {
  await using h = await startHub();
  await started(h, { section: { disk: { alert: 92 } } });
  await h.db.sql`UPDATE hub_status SET version = '0.17.0', started_at = ${new Date(NOW)}`;
  const { conditionLimits } = await read(h);
  expect(conditionLimits.version).toMatchObject({ activeVersion: null, state: 'pending' });
  expect(conditionLimits.fleet.source).toBe('file');
});

test('100 Systems with limits of their own read in well under a second', async () => {
  await using h = await startHub();
  const limits = await started(h);
  const edits = Array.from({ length: 120 }, (_, i) =>
    ['disk.alert', 'clock.alert', 'cpu.percent'].map((field, n) => ({
      field,
      system: `server-${String(i)}`,
      value: [95, 400, 80][n] ?? 0,
    })),
  ).flat();
  await changeLimits(h, edits);
  await limits.refresh();
  const from = performance.now();
  const { conditionLimits } = await read(h);
  expect(performance.now() - from).toBeLessThan(1000);
  expect(conditionLimits.systems).toHaveLength(100);
  expect(conditionLimits.omitted.systems).toBe(20);
});

const SECTION = {
  dashboard: 'https://dashboard.example/',
  token: 'tk_s3cret',
  topic: 'heimdall-x7Qp',
  url: 'https://ntfy.example.net/',
};

test('stored delivery reads who set each part and what is pending, and a secret only as set or not', async () => {
  await using h = await startHub();
  await started(h, { delivery: SECTION });
  const { running } = testDelivery(h.db.sql, { home: h.home, startedAt: STARTED });
  await h.db.sql.begin((tx) =>
    changeSettings(tx, running.area, {
      actor: { id: null, kind: 'cli', name: null },
      edits: deliveryEdits({ channel: { token: null, topic: 'heimdall-new-Zq8' }, on: false }),
      now: NOW,
      operation: 'change_delivery_settings',
      section: undefined,
    }),
  );
  const { delivery } = await read(h);
  expect(delivery).toMatchObject({
    on: true,
    state: 'current',
    stored: [
      { field: 'channel.server', origin: 'imported', value: 'https://ntfy.example.net' },
      { field: 'channel.token', origin: 'set', value: 'not_set' },
      { field: 'channel.topic', origin: 'set', value: 'set' },
      { field: 'dashboard', value: 'https://dashboard.example' },
      { field: 'on', value: false },
    ],
    token: 'set',
    version: { activeVersion: 1, state: 'pending', storedVersion: 2 },
  });
  const text = JSON.stringify(delivery);
  for (const secret of ['x7Qp', 'Zq8', 'tk_s3cret', 'sealed', 'v1.']) {
    expect(text).not.toContain(secret);
  }
  await running.start();
  expect((await read(h)).delivery).toMatchObject({ on: false, state: 'off', token: 'not_set' });
});

test('delivery whose secret this System cannot read says which one', async () => {
  await using h = await startHub();
  await started(h, { delivery: SECTION });
  await rm(secretKeyPath(h.home));
  await testDelivery(h.db.sql, { home: h.home, startedAt: STARTED }).running.start();
  expect((await read(h)).delivery).toMatchObject({
    state: 'cannot_send',
    unreadable: ['topic', 'token'],
  });
});

test('an older Hub that delivers by hub.toml reads its server and whether a token is set', async () => {
  await using h = await startHub();
  await started(h, { delivery: SECTION });
  const older = { server: 'ntfy.example.net', source: 'file', tokenSet: true };
  await h.db.sql`UPDATE hub_status SET settings = NULL,
    applied = applied || ${h.db.sql.json({ delivery: older })}::jsonb`;
  expect((await read(h)).delivery).toMatchObject({
    server: 'ntfy.example.net',
    source: 'file',
    state: 'current',
    token: 'set',
    version: { activeVersion: null, state: 'pending' },
  });
});
