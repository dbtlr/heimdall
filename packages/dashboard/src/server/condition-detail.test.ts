import { describe, expect, test } from 'bun:test';

import {
  deliverAlerts,
  NOW,
  parseConditionLimits,
  push,
  report,
  startHub,
  storeConditionLimits,
  timeline,
} from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import { processSubject, updateSourceSubject } from '@heimdall/schema';
import type { PendingUpdate, UpdateManager } from '@heimdall/schema';
import { sample } from '@heimdall/schema/testing';

import {
  parseConditionDetailInput,
  readConditionDetail,
  readPackages,
} from './condition-detail.ts';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const BUCKET_MS = 5 * MINUTE * 1000;
const BOOT = 'boot-1';

const { addCondition, addVitals } = timeline(NOW);
const at = (seconds: number) => NOW + seconds * 1000;
const bucketOf = (seconds: number) => Math.floor(at(seconds) / BUCKET_MS) * BUCKET_MS;

type Sample = ReturnType<typeof sample>;

const hear = async (h: Hub, system: string, samples: Sample[] = [sample(NOW)]) => {
  h.clock.now = NOW;
  const response = await push(
    h.hub,
    { ...report(system, []), samples },
    { token: `${system.split('-')[0]}-token` },
  );
  expect(response.status).toBe(200);
};

const diskSample = (seconds: number, ...disks: { mount: string; usedBytes: number }[]): Sample => ({
  ...sample(at(seconds)),
  disks: disks.map(({ mount, usedBytes }) => ({ mount, totalBytes: 1000, usedBytes })),
});

const processSample = (
  seconds: number,
  top: { cpuCores: number; name?: string; pid: number; start: string }[],
  bootId = BOOT,
): Sample => ({
  ...sample(at(seconds)),
  processes: {
    bootId,
    census: { kind: 'partial' },
    intervalMs: 15_000,
    top: top.map(({ name = 'node', ...rest }) => ({ ...rest, name, rssBytes: 1 })),
  },
});

const holdingSample = (seconds: number, rssBytes?: number): Sample => ({
  ...sample(at(seconds)),
  ...(rssBytes !== undefined && {
    processes: {
      bootId: BOOT,
      census: { kind: 'partial' },
      intervalMs: 15_000,
      top: [],
      topByMemory: [{ name: 'postgres', pid: 7, rssBytes, start: '1' }],
    },
  }),
});

const read = (h: Hub, input: { id: string; name: string; now?: number }) =>
  readConditionDetail(h.db.sql, { now: NOW, ...input });

const addPackage = (
  h: Hub,
  {
    installation = '/usr/bin/apt',
    name,
    securitySince,
    ...update
  }: PendingUpdate & { installation?: string; securitySince?: number },
) =>
  h.db.sql`
    INSERT INTO update_subjects (
      system, subject, manager, installation, name, first_seen_at, security_since, observed_at,
      pending_update
    ) VALUES ('server-1', ${JSON.stringify(['apt', installation, name])}, 'apt', ${installation},
              ${name}, ${new Date(NOW)}, ${securitySince === undefined ? null : new Date(securitySince)},
              ${new Date(NOW)}, ${JSON.stringify({ ...update, name })}::text::jsonb)
  `;

describe('parseConditionDetailInput', () => {
  test('accepts valid System and numeric id, and rejects malformed ids or missing System', () => {
    expect(parseConditionDetailInput({ id: '12', name: 'server-1' })).toEqual({
      id: '12',
      name: 'server-1',
    });
    for (const id of ['', '-1', '1.5', '1e3', '12 ', 12]) {
      expect(() => parseConditionDetailInput({ id, name: 'server-1' })).toThrow();
    }
    expect(() => parseConditionDetailInput({ id: '12' })).toThrow();
    expect(() => parseConditionDetailInput({ id: '12', name: '' })).toThrow();
  });
});

describe('open, cleared, and missing Conditions', () => {
  test('open low_disk carries transitions, attention (including leading-zero id), 7d disk series excluding partial first bucket, and System/fleet limits', async () => {
    await using h = await startHub();
    await hear(h, 'server-1', [
      diskSample(-7 * DAY + 10, { mount: '/data', usedBytes: 100 }),
      diskSample(-6 * DAY, { mount: '/data', usedBytes: 300 }),
      diskSample(-HOUR, { mount: '/data', usedBytes: 600 }, { mount: '/other', usedBytes: 999 }),
      diskSample(0, { mount: '/data', usedBytes: 700 }),
    ]);
    await hear(h, 'laptop-1');
    const id = await addCondition(h.db.sql, {
      kind: 'low_disk',
      level: 'alert',
      raisedAt: -3 * DAY,
      reason: 'raised',
      subject: '/data',
      system: 'server-1',
      transitions: [{ at: -DAY, level: 'warning', reason: 'eased' }],
    });
    const laptopId = await addCondition(h.db.sql, {
      kind: 'reboot_required',
      raisedAt: -HOUR,
      system: 'laptop-1',
    });

    const detail = await read(h, { id: `00${id}`, name: 'server-1', now: NOW + 60_000 });
    expect(detail).toMatchObject({
      attention: { conditionId: id, kind: 'low_disk' },
      clearedAt: undefined,
      id,
      kind: 'low_disk',
      level: 'warning',
      limits: undefined,
      platform: 'darwin',
      subject: '/data',
      system: 'server-1',
    });
    expect(detail?.transitions.map(({ kind }) => kind)).toEqual(['raised', 'level_changed']);
    expect(detail?.series).toEqual({
      kind: 'disk',
      points: [
        { t: bucketOf(-6 * DAY), totalBytes: 1000, usedBytes: 300 },
        { t: bucketOf(-HOUR), totalBytes: 1000, usedBytes: 600 },
        { t: bucketOf(0), totalBytes: 1000, usedBytes: 700 },
      ],
    });

    await h.db.sql.begin((tx) =>
      storeConditionLimits(
        tx,
        parseConditionLimits({
          disk: { alert: 92 },
          systems: { 'server-1': { disk: { alert: 97 } } },
        }),
      ),
    );
    expect((await read(h, { id, name: 'server-1' }))?.limits?.disk.alert).toBe(97);
    expect((await read(h, { id: laptopId, name: 'laptop-1' }))?.limits?.disk.alert).toBe(92);
  });

  test('cleared Condition ends window at clearedAt excluding clearing bucket, and missing or cross-System ids return undefined', async () => {
    await using h = await startHub();
    const cleared = (bucketOf(-HOUR) - NOW) / 1000 + 2 * MINUTE;
    await hear(h, 'server-1', [
      diskSample(-2 * HOUR, { mount: '/data', usedBytes: 500 }),
      diskSample(cleared + MINUTE, { mount: '/data', usedBytes: 900 }),
    ]);
    await hear(h, 'laptop-1');
    const id = await addCondition(h.db.sql, {
      clearedAt: cleared,
      kind: 'low_disk',
      raisedAt: -3 * HOUR,
      subject: '/data',
      system: 'server-1',
    });

    const detail = await read(h, { id, name: 'server-1' });
    expect(detail).toMatchObject({
      attention: undefined,
      clearedAt: at(cleared),
      to: at(cleared),
    });
    expect(detail?.transitions.map(({ kind }) => kind)).toEqual(['raised', 'cleared']);
    expect(detail?.series).toEqual({
      kind: 'disk',
      points: [{ t: bucketOf(-2 * HOUR), totalBytes: 1000, usedBytes: 500 }],
    });
    expect(await read(h, { id, name: 'laptop-1' })).toBeUndefined();
    expect(await read(h, { id: '99999', name: 'server-1' })).toBeUndefined();
  });
});

describe('series and memoryHolders', () => {
  test('hot_process charts only the matching process lifetime as max cores per bucket', async () => {
    await using h = await startHub();
    await hear(h, 'server-1', [
      processSample(-2 * HOUR, [
        { cpuCores: 2, pid: 100, start: '1000' },
        { cpuCores: 8, pid: 200, start: '1000' },
      ]),
      processSample(-2 * HOUR + 15, [{ cpuCores: 3, pid: 100, start: '1000' }]),
      processSample(-HOUR, [{ cpuCores: 9, pid: 100, start: '2000' }]),
      processSample(-30 * MINUTE, [{ cpuCores: 4, pid: 100, start: '1000' }]),
      processSample(-25 * MINUTE, [{ cpuCores: 5, name: 'other', pid: 100, start: '1000' }]),
      processSample(-20 * MINUTE, []),
    ]);
    await hear(h, 'server-1', [
      processSample(-2 * HOUR + 30, [{ cpuCores: 7, pid: 100, start: '1000' }], 'boot-2'),
    ]);
    const id = await addCondition(h.db.sql, {
      kind: 'hot_process',
      level: 'warning',
      raisedAt: -HOUR,
      subject: processSubject({ bootId: BOOT, name: 'node', pid: 100, start: '1000' }),
      system: 'server-1',
    });

    const detail = await read(h, { id, name: 'server-1' });
    expect(detail?.from).toBe(NOW - DAY * 1000);
    expect(detail?.series).toEqual({
      kind: 'cores',
      points: [
        { cores: 3, t: bucketOf(-2 * HOUR) },
        { cores: 4, t: bucketOf(-30 * MINUTE) },
      ],
    });
  });

  test('high_cpu and high_memory chart 24h average percent per bucket', async () => {
    await using h = await startHub();
    await hear(h, 'server-1', [sample(at(-2 * DAY))]);
    await addVitals(h.db.sql, 'server-1', -10 * MINUTE, 40);
    await addVitals(h.db.sql, 'server-1', -10 * MINUTE + 30, 60);
    await addVitals(h.db.sql, 'server-1', -5 * MINUTE, 20);
    const cpuId = await addCondition(h.db.sql, {
      kind: 'high_cpu',
      raisedAt: -HOUR,
      system: 'server-1',
    });
    const memId = await addCondition(h.db.sql, {
      kind: 'high_memory',
      raisedAt: -HOUR,
      system: 'server-1',
    });

    expect((await read(h, { id: cpuId, name: 'server-1' }))?.series).toEqual({
      kind: 'percent',
      points: [
        { percent: 50, t: bucketOf(-10 * MINUTE) },
        { percent: 20, t: bucketOf(-5 * MINUTE) },
      ],
    });
    expect((await read(h, { id: memId, name: 'server-1' }))?.series).toEqual({
      kind: 'percent',
      points: [
        { percent: 25, t: bucketOf(-10 * MINUTE) },
        { percent: 50, t: bucketOf(-5 * MINUTE) },
      ],
    });
  });

  test('memoryHolders attaches newest sample for open high_memory, clearing sample (inclusive) for cleared, and none for high_cpu', async () => {
    await using h = await startHub();
    await hear(h, 'server-1', [
      holdingSample(-20 * MINUTE, 1000),
      holdingSample(-20 * MINUTE + 15),
      holdingSample(-2 * MINUTE, 2000),
      holdingSample(-MINUTE),
    ]);
    const open = await addCondition(h.db.sql, {
      kind: 'high_memory',
      raisedAt: -HOUR,
      system: 'server-1',
    });
    const clearedExact = await addCondition(h.db.sql, {
      clearedAt: -2 * MINUTE,
      kind: 'high_memory',
      raisedAt: -HOUR,
      system: 'server-1',
    });
    const clearedAfter = await addCondition(h.db.sql, {
      clearedAt: -20 * MINUTE + 20,
      kind: 'high_memory',
      raisedAt: -HOUR,
      system: 'server-1',
    });
    const cpu = await addCondition(h.db.sql, {
      kind: 'high_cpu',
      raisedAt: -HOUR,
      system: 'server-1',
    });

    expect((await read(h, { id: open, name: 'server-1' }))?.memoryHolders).toEqual({
      processes: [{ name: 'postgres', pid: 7, rssBytes: 2000 }],
      t: at(-2 * MINUTE),
    });
    expect((await read(h, { id: clearedExact, name: 'server-1' }))?.memoryHolders?.t).toBe(
      at(-2 * MINUTE),
    );
    expect((await read(h, { id: clearedAfter, name: 'server-1' }))?.memoryHolders).toEqual({
      processes: [{ name: 'postgres', pid: 7, rssBytes: 1000 }],
      t: at(-20 * MINUTE),
    });
    expect((await read(h, { id: cpu, name: 'server-1' }))?.memoryHolders).toBeUndefined();
  });
});

describe('pending_update packages and Vitals window', () => {
  const source = JSON.stringify(['apt', '/usr/bin/apt']);

  test('lists open pending_update packages security-first, scoped by System/manager/installation, tolerating unreadable rows', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await hear(h, 'laptop-1');
    await addPackage(h, { available: '2.0', installed: '1.0', name: 'wget', security: false });
    await addPackage(h, {
      available: '3.0',
      installed: null,
      name: 'openssl',
      security: true,
      securitySince: NOW - 2 * DAY * 1000,
    });
    await addPackage(h, {
      available: '9',
      installation: '/other/apt',
      installed: '8',
      name: 'other-inst',
      security: null,
    });
    await h.db.sql`
      INSERT INTO update_subjects (
        system, subject, manager, installation, name, first_seen_at, observed_at, pending_update
      ) VALUES
        ('server-1', ${JSON.stringify(['apt', '/usr/bin/apt', 'curl'])}, 'apt', '/usr/bin/apt', 'curl',
         ${new Date(NOW)}, ${new Date(NOW)}, '{"name":"curl"}'::jsonb),
        ('laptop-1', ${JSON.stringify(['apt', '/usr/bin/apt', 'theirs'])}, 'apt', '/usr/bin/apt', 'theirs',
         ${new Date(NOW)}, ${new Date(NOW)}, '{"available":"2","installed":"1","name":"theirs","security":false}'::jsonb),
        ('server-1', ${JSON.stringify(['homebrew', '/usr/bin/apt', 'brewed'])}, 'homebrew', '/usr/bin/apt', 'brewed',
         ${new Date(NOW)}, ${new Date(NOW)}, '{"available":"2","installed":"1","name":"brewed","security":false}'::jsonb)
    `;

    const open = await addCondition(h.db.sql, {
      kind: 'pending_update',
      level: 'note',
      raisedAt: -HOUR,
      subject: source,
      system: 'server-1',
    });
    const cleared = await addCondition(h.db.sql, {
      clearedAt: -60,
      kind: 'pending_update',
      level: 'note',
      raisedAt: -HOUR,
      subject: source,
      system: 'server-1',
    });
    const reboot = await addCondition(h.db.sql, {
      kind: 'reboot_required',
      raisedAt: -HOUR,
      system: 'server-1',
    });

    expect((await read(h, { id: open, name: 'server-1' }))?.packages).toEqual([
      {
        available: '3.0',
        cask: false,
        installed: null,
        label: 'openssl',
        name: 'openssl',
        security: true,
        securitySince: NOW - 2 * DAY * 1000,
      },
      {
        available: null,
        cask: false,
        installed: null,
        label: 'curl',
        name: 'curl',
        security: null,
        securitySince: null,
      },
      {
        available: '2.0',
        cask: false,
        installed: '1.0',
        label: 'wget',
        name: 'wget',
        security: false,
        securitySince: null,
      },
    ]);
    expect((await read(h, { id: cleared, name: 'server-1' }))?.packages).toBeUndefined();
    expect((await read(h, { id: reboot, name: 'server-1' }))?.packages).toBeUndefined();
  });

  test('labels package architecture from active census in a single SQL statement and ignores retired sources', async () => {
    await using h = await startHub();
    const passAt = NOW - 20 * 60_000;
    const earlierAt = NOW - 30 * 60_000;
    const aptManager = (
      installation: string,
      pending: string[],
      installed: string[],
      atMs = passAt,
    ) =>
      ({
        installation,
        installed: { names: installed, observedAt: atMs },
        manager: 'apt',
        observedAt: atMs,
        result: {
          kind: 'available',
          metadataAt: NOW - 2 * HOUR * 1000,
          updates: pending.map((name) => ({
            available: '2',
            installed: '1',
            name,
            security: false,
          })),
        },
      }) as UpdateManager;

    const sendManagers = async (managers: UpdateManager[], atMs = passAt) => {
      h.clock.now = NOW;
      const response = await push(
        h.hub,
        {
          ...report('server-1', [NOW]),
          collector: { arch: 'x64', platform: 'linux', version: '0.1.0' },
          updates: { managers, reboot: { kind: 'available', observedAt: atMs, required: false } },
        },
        { token: 'server-token' },
      );
      expect(response.status).toBe(200);
    };

    await sendManagers(
      [
        aptManager(
          'system',
          ['libfoo:arm64', 'libfoo:amd64', 'tzdata:all'],
          ['a:arm64'],
          earlierAt,
        ),
        aptManager('/old', [], ['x:i386', 'y:i386', 'z:i386'], earlierAt),
      ],
      earlierAt,
    );
    await sendManagers([
      aptManager('system', ['libfoo:arm64', 'libfoo:amd64', 'tzdata:all'], ['a:arm64']),
    ]);

    let statements = 0;
    const counting = new Proxy(h.db.sql, {
      apply: (target, thisArg, args) => {
        statements += 1;
        return Reflect.apply(target, thisArg, args);
      },
    });
    const packages = await readPackages(counting, {
      subject: updateSourceSubject({ installation: 'system', manager: 'apt' }),
      system: 'server-1',
    });

    expect(statements).toBe(1);
    expect(packages.map(({ label, name }) => [name, label])).toEqual([
      ['libfoo:amd64', 'libfoo:amd64'],
      ['libfoo:arm64', 'libfoo'],
      ['tzdata:all', 'tzdata'],
    ]);
  });

  test('kinds with no own series get Vitals ±30m around the Condition window', async () => {
    await using h = await startHub();
    await hear(h, 'server-1', [sample(at(-2 * DAY))]);
    await addVitals(h.db.sql, 'server-1', -4 * HOUR, 10);
    await addVitals(h.db.sql, 'server-1', -3 * HOUR - 10 * MINUTE, 20);
    await addVitals(h.db.sql, 'server-1', -HOUR - 40 * MINUTE, 30);
    await addVitals(h.db.sql, 'server-1', -HOUR - 20 * MINUTE, 40);
    const serviceDown = await addCondition(h.db.sql, {
      clearedAt: -2 * HOUR,
      kind: 'service_down',
      raisedAt: -3 * HOUR,
      subject: 'web',
      system: 'server-1',
    });
    const reboot = await addCondition(h.db.sql, {
      kind: 'reboot_required',
      raisedAt: -HOUR,
      system: 'server-1',
    });

    const downDetail = await read(h, { id: serviceDown, name: 'server-1' });
    expect(downDetail?.series).toBeUndefined();
    expect(downDetail?.vitals?.points.map(({ cpu }) => cpu)).toEqual([20, 30]);

    const rebootDetail = await read(h, { id: reboot, name: 'server-1' });
    expect(rebootDetail?.series).toBeUndefined();
    expect(rebootDetail).toMatchObject({ from: NOW - DAY * 1000, to: NOW });
  });

  test('kinds that chart their own series read no Vitals window', async () => {
    await using h = await startHub();
    await hear(h, 'server-1', [sample(at(-2 * DAY))]);
    for (const kind of ['high_cpu', 'high_memory', 'hot_process', 'low_disk'] as const) {
      // oxlint-disable-next-line no-await-in-loop -- four fixture Conditions.
      const id = await addCondition(h.db.sql, {
        kind,
        raisedAt: -HOUR,
        subject: kind === 'low_disk' ? '/' : '',
        system: 'server-1',
      });
      // oxlint-disable-next-line no-await-in-loop -- read each Condition.
      expect((await read(h, { id, name: 'server-1' }))?.vitals).toBeUndefined();
    }
  });
});

describe('delivery context', () => {
  test('the recovery link after a second Service failure shows the shared push and recovery', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    const service = { kind: 'service_down', subject: 'api', system: 'server-1' } as const;
    const { sql } = h.db;
    await addCondition(sql, { ...service, clearedAt: -16 * MINUTE, raisedAt: -18 * MINUTE });
    const pushedAt = at(-17 * MINUTE);
    await sql`
      INSERT INTO deliveries (system, kind, subject, alert_since, pushed_at)
      VALUES ('server-1', 'service_down', 'api', ${new Date(at(-18 * MINUTE))}, ${new Date(pushedAt)})
    `;
    // The Service fails again before the Hub can send a recovery for the first failure.
    const id = await addCondition(sql, {
      ...service,
      clearedAt: -11 * MINUTE,
      raisedAt: -13 * MINUTE,
    });
    const links: string[] = [];
    await deliverAlerts(sql, () =>
      Promise.resolve({
        dashboard: new URL('https://dashboard.example/'),
        now: NOW,
        send: async ({ click }) => {
          links.push(new URL(click).pathname);
        },
      }),
    );
    expect(links).toEqual([`/systems/server-1/conditions/${id}`]);
    const detail = await read(h, { id, name: service.system });
    expect(detail?.delivery.alerts).toEqual([{ pushedAt, recoveredAt: NOW }]);
  });

  test('a cleared Condition keeps the alert pushed for it and its recovery, the System silence in force, and the Hub delivery failure', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    const id = await addCondition(h.db.sql, {
      clearedAt: -HOUR,
      kind: 'service_down',
      level: 'alert',
      raisedAt: -3 * HOUR,
      subject: 'api',
      system: 'server-1',
    });
    // The push for this occurrence, one for an earlier one, and one for another Service.
    await h.db.sql`
      INSERT INTO deliveries (system, kind, subject, alert_since, pushed_at, closed_at, recovered_at)
      VALUES ('server-1', 'service_down', 'api', ${new Date(at(-3 * HOUR))}, ${new Date(at(-3 * HOUR + MINUTE))},
              ${new Date(at(-HOUR))}, ${new Date(at(-HOUR))}),
             ('server-1', 'service_down', 'api', ${new Date(at(-9 * HOUR))}, ${new Date(at(-9 * HOUR))},
              ${new Date(at(-8 * HOUR))}, ${new Date(at(-8 * HOUR))}),
             ('server-1', 'service_down', 'web', ${new Date(at(-3 * HOUR))}, ${new Date(at(-3 * HOUR))}, NULL, NULL)
    `;
    await h.db.sql`
      INSERT INTO silences (system, until, created_at)
      VALUES ('server-1', ${new Date(at(2 * HOUR))}, ${new Date(at(-2 * HOUR))})
    `;
    await h.db.sql`UPDATE delivery_status SET failing_since = ${new Date(at(-30 * MINUTE))}`;

    const detail = await read(h, { id, name: 'server-1' });

    expect(detail?.delivery).toEqual({
      alerts: [{ pushedAt: at(-3 * HOUR + MINUTE), recoveredAt: at(-HOUR) }],
      failingSince: at(-30 * MINUTE),
      silence: {
        id: expect.any(String),
        setAt: at(-2 * HOUR),
        setBy: { id: null, kind: 'unknown', name: null },
        until: at(2 * HOUR),
      },
    });
  });
});

describe('every alert of an occurrence', () => {
  test('an occurrence that reached alert 21 times lists every push, oldest first, the newest included', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    const id = await addCondition(h.db.sql, {
      kind: 'service_down',
      level: 'alert',
      raisedAt: -25 * HOUR,
      subject: 'api',
      system: 'server-1',
    });
    // Pushed each hour, each recovered 20 minutes later but the newest, still open.
    await h.db.sql`
      INSERT INTO deliveries (system, kind, subject, alert_since, pushed_at, closed_at, recovered_at)
      SELECT 'server-1', 'service_down', 'api', t, t,
             CASE WHEN i > 1 THEN t + interval '20 minutes' END,
             CASE WHEN i > 1 THEN t + interval '20 minutes' END
      FROM (SELECT i, ${new Date(NOW)}::timestamptz - i * interval '1 hour' AS t
            FROM generate_series(1, 21) i) pushes
    `;

    const alerts = (await read(h, { id, name: 'server-1' }))?.delivery.alerts ?? [];

    expect(alerts).toHaveLength(21);
    expect(alerts.at(-1)).toEqual({ pushedAt: NOW - 3_600_000, recoveredAt: undefined });
    expect(alerts.map(({ pushedAt }) => pushedAt)).toEqual(
      alerts.map(({ pushedAt }) => pushedAt).toSorted((a, b) => a - b),
    );
  });
});

describe('one snapshot', () => {
  test('reads the occurrence and its delivery evidence in one snapshot while a push lands', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    const id = await addCondition(h.db.sql, {
      kind: 'service_down',
      level: 'alert',
      raisedAt: -2 * HOUR,
      subject: 'api',
      system: 'server-1',
    });
    const writer = await h.db.sql.reserve();
    await writer.unsafe('BEGIN');
    await writer.unsafe('LOCK TABLE deliveries IN ACCESS EXCLUSIVE MODE');
    let writing = true;
    const pending = readConditionDetail(h.db.sql, { id, name: 'server-1', now: NOW });
    try {
      let blocked = false;
      const deadline = Date.now() + 3000;
      while (!blocked && Date.now() < deadline) {
        // oxlint-disable-next-line no-await-in-loop -- observe the reader reaching the gate.
        const rows: { blocked: boolean }[] = await h.db.sql`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND query LIKE '%FROM deliveries%'
          ) AS blocked
        `;
        blocked = rows[0]?.blocked === true;
        if (!blocked) {
          // oxlint-disable-next-line no-await-in-loop -- bounded wait for another connection.
          await Bun.sleep(10);
        }
      }
      expect(blocked).toBe(true);
      await writer`
        INSERT INTO deliveries (system, kind, subject, alert_since, pushed_at)
        VALUES ('server-1', 'service_down', 'api', ${new Date(at(-HOUR))}, ${new Date(at(-HOUR))})
      `;
      await writer.unsafe('COMMIT');
      writing = false;

      expect((await pending)?.delivery.alerts).toEqual([]);
      expect((await read(h, { id, name: 'server-1' }))?.delivery.alerts).toEqual([
        { pushedAt: at(-HOUR), recoveredAt: undefined },
      ]);
    } finally {
      if (writing) {
        await writer.unsafe('ROLLBACK');
      }
      await writer.release();
      await pending;
    }
  });
});
