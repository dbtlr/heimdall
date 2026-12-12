import { describe, expect, test } from 'bun:test';

import { NOW, push, report, startHub, storeToken, timeline, unpair } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import type { SQL } from 'bun';

import { changeWords } from '../lib/home-changes.ts';
import { maintenanceCard } from '../lib/home-maintenance.ts';
import { maintenanceSummary } from '../lib/maintenance.ts';
import { readHome } from './home.ts';
import { readMaintenance } from './maintenance.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const { addCondition, addSession } = timeline(NOW);
const at = (ms: number) => new Date(ms);
const tokenOf = (system: string) => `${system.split('-')[0] ?? system}-token`;
const pair = (h: Hub, system: string) =>
  storeToken(h.db.sql, { pairedAt: NOW, system, token: tokenOf(system) });
const home = (h: Hub) => readHome(h.db.sql, { now: NOW, unpaired: false });

const check = (service: string, state: string) => ({
  check: 'supervisor',
  detail: 'Observed supervisor or health state',
  service,
  since: NOW - HOUR,
  state,
});

const hear = async (
  h: Hub,
  system: string,
  { down = [], times = [NOW], up = [] }: { down?: string[]; times?: number[]; up?: string[] } = {},
) => {
  h.clock.now = NOW;
  const names = [...up, ...down];
  const response = await push(
    h.hub,
    {
      ...report(system, times),
      checks: {
        services: [
          ...up.map((name) => check(name, 'up')),
          ...down.map((name) => check(name, 'stopped')),
        ],
      },
      records: {
        records: names.map((name) => ({
          kind: 'service',
          name,
          record: { name, supervisor: 'systemd', unit: `${name}.service` },
        })),
        unreadable: [],
      },
    },
    { token: tokenOf(system) },
  );
  expect(response.status).toBe(200);
};

const holdPackage = async (h: Hub, system: string, name: string, security: boolean | null) => {
  const update = JSON.stringify({ available: '2', installed: '1', name, security });
  await h.db.sql`
    INSERT INTO update_subjects (system, subject, manager, installation, name, first_seen_at,
      security_since, observed_at, pending_update)
    VALUES (${system}, ${JSON.stringify(['apt', 'system', name])}, 'apt', 'system', ${name},
      ${at(NOW - DAY)}, ${security === true ? at(NOW - DAY) : null}, ${at(NOW)}, ${update}::text::jsonb)
  `;
};

const openPendingUpdate = (h: Hub, system: string, level: 'note' | 'warning' = 'note') =>
  addCondition(h.db.sql, {
    kind: 'pending_update',
    level,
    raisedAt: -86_400,
    subject: JSON.stringify(['apt', 'system']),
    system,
  });

const recordJob = async (h: Hub, system: string, name: string, exitStatus?: number) => {
  const record = JSON.stringify({ name, schedule: [{ hour: 3, minute: 0 }], scheduler: 'cron' });
  await h.db.sql`
    INSERT INTO mirrored_records (system, kind, name, record)
    VALUES (${system}, 'job', ${name}, ${record}::text::jsonb)
  `;
  if (exitStatus !== undefined) {
    const run = JSON.stringify({
      exitStatus,
      finished: new Date(NOW - HOUR).toISOString(),
      started: new Date(NOW - 2 * HOUR).toISOString(),
    });
    await h.db.sql`
      INSERT INTO mirrored_runs (system, job, latest_run)
      VALUES (${system}, ${name}, ${run}::text::jsonb)
    `;
  }
};

const counting = (sql: SQL) => {
  let statements = 0;
  const wrap = (target: SQL): SQL =>
    new Proxy(target, {
      apply: (fn, _this, args: unknown[]) => {
        const [first] = args;
        if (Array.isArray(first) && 'raw' in first) {
          statements += 1;
        }
        return Reflect.apply(fn, target, args);
      },
      get: (held, property) => {
        const value: unknown = Reflect.get(held, property, held);
        if (property === 'begin' && typeof value === 'function') {
          return (...args: unknown[]) => {
            const work = args.at(-1) as (tx: SQL) => unknown;
            return Reflect.apply(value, held, [...args.slice(0, -1), (tx: SQL) => work(wrap(tx))]);
          };
        }
        return typeof value === 'function' ? value.bind(held) : value;
      },
    });
  return { sql: wrap(sql), statements: () => statements };
};

describe('readHome', () => {
  test('builds tiles with 24h CPU, gaps, and Service counts across active, restarted, asleep, quiet, and never_seen Systems', async () => {
    await using h = await startHub();
    const times = [NOW - 2 * HOUR, NOW - 2 * HOUR + 15_000, NOW - 30 * MINUTE];
    await hear(h, 'server-1', { down: ['api'], times, up: ['web', 'db'] });
    await addCondition(h.db.sql, {
      kind: 'service_restarted',
      level: 'note',
      raisedAt: -60,
      subject: 'web',
      system: 'server-1',
    });

    const initial = await home(h);
    const [laptop, server] = initial.lanes;
    expect(initial.from).toBe(NOW - DAY);
    expect(server?.services).toEqual({ total: 3, up: 2 });
    expect(server?.cpu.map(({ t }) => t)).toEqual([NOW - 2 * HOUR, NOW - 30 * MINUTE]);
    expect(server?.gaps[0]).toEqual({ from: NOW - DAY, to: NOW - 2 * HOUR });
    expect(laptop).toMatchObject({
      cpu: [],
      services: { total: 0, up: 0 },
      status: 'never_seen',
    });

    // Asleep laptop keeps its last Service checks; quiet always-on server drops to 0 up.
    await hear(h, 'laptop-1', { up: ['web', 'db'] });
    await h.db
      .sql`UPDATE systems SET sleeps = true, last_seen_at = ${at(NOW - 3 * HOUR)} WHERE name = 'laptop-1'`;
    await h.db
      .sql`UPDATE systems SET sleeps = false, last_seen_at = ${at(NOW - 3 * HOUR)} WHERE name = 'server-1'`;
    const quiet = await home(h);
    expect(quiet.lanes.find((l) => l.name === 'laptop-1')).toMatchObject({
      services: { total: 2, up: 2 },
      status: 'asleep',
    });
    expect(quiet.lanes.find((l) => l.name === 'server-1')?.services).toEqual({ total: 3, up: 0 });
  });

  test('picks the lead Condition with chart or 7d stops, or names the latest cleared paired Condition when all clear', async () => {
    await using h = await startHub();
    await hear(h, 'server-1', { down: ['api'], times: [NOW - HOUR, NOW] });
    await hear(h, 'laptop-1');
    expect((await home(h)).lastCleared).toBeUndefined();

    // Cleared Conditions only (unpaired laptop cleared more recently is ignored).
    await addCondition(h.db.sql, {
      clearedAt: -3600,
      kind: 'low_disk',
      level: 'note',
      raisedAt: -4200,
      subject: '/',
      system: 'server-1',
    });
    await addCondition(h.db.sql, {
      clearedAt: -60,
      kind: 'low_disk',
      level: 'note',
      raisedAt: -600,
      subject: '/',
      system: 'laptop-1',
    });
    await unpair(h.db.sql, 'laptop-1');
    expect((await home(h)).lastCleared).toMatchObject({ kind: 'low_disk', system: 'server-1' });

    // Open High memory warning -> detail series attached.
    await addCondition(h.db.sql, {
      kind: 'high_memory',
      level: 'warning',
      raisedAt: -3600,
      system: 'server-1',
    });
    expect((await home(h)).lead?.detail?.series?.kind).toBe('percent');

    // Open Service down alert beats warning and counts stops in the last 7 days.
    await addCondition(h.db.sql, {
      kind: 'service_down',
      level: 'alert',
      raisedAt: -600,
      subject: 'api',
      system: 'server-1',
    });
    await h.db.sql`
      INSERT INTO service_stops (system, service, stopped_at, ongoing, restarts, sent_at, received_at)
      VALUES ('server-1', 'api', ${at(NOW - 8 * DAY)}, false, 0, ${at(NOW)}, ${at(NOW)}),
             ('server-1', 'api', ${at(NOW - 2 * DAY)}, false, 0, ${at(NOW)}, ${at(NOW)}),
             ('server-1', 'api', ${at(NOW - 600_000)}, true, 0, ${at(NOW)}, ${at(NOW)})
    `;
    expect((await home(h)).lead).toMatchObject({ detail: undefined, stops: 2 });
  });

  test('counts maintenance packages and Service updates without double-counting Service-owned packages, agreeing with Maintenance', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await hear(h, 'laptop-1', { up: ['web'] });
    await holdPackage(h, 'server-1', 'web:amd64', false);
    await holdPackage(h, 'laptop-1', 'web:arm64', true);
    await holdPackage(h, 'laptop-1', 'other-pkg', false);
    const serverCond = await openPendingUpdate(h, 'server-1', 'warning');
    const laptopCond = await openPendingUpdate(h, 'laptop-1', 'note');

    // Laptop's Service `web` owns `web:arm64` (security); server-1 has no Service `web`.
    const observed = JSON.stringify({
      installation: 'system',
      manager: 'apt',
      observedAt: NOW,
      result: {
        kind: 'available',
        metadataAt: NOW,
        updates: [{ available: '2', installed: '1', name: 'web:arm64', security: true }],
      },
    });
    await h.db.sql`
      INSERT INTO update_managers (system, manager, installation, observed_at, observation)
      VALUES ('laptop-1', 'apt', 'system', ${at(NOW)}, ${observed}::text::jsonb)
    `;
    await h.db.sql`DELETE FROM service_versions`;
    await h.db.sql`
      INSERT INTO service_versions (system, service, version, upstream, first_seen_at)
      VALUES ('laptop-1', 'web', '1', 'apt:web', ${at(NOW - 10 * DAY)})
    `;

    const { maintenance } = await home(h);
    const card = maintenanceCard({ attention: [], ...maintenance }, NOW);
    const { systems } = await readMaintenance(h.db.sql, NOW);

    expect(maintenance.packages).toEqual([
      { conditionId: laptopCond, packages: 1, security: 0, system: 'laptop-1' },
      { conditionId: serverCond, packages: 1, security: 0, system: 'server-1' },
    ]);
    expect(maintenance.updates.map(({ name, security }) => [name, security])).toEqual([
      ['web', true],
    ]);
    expect(card.packages?.text).toBe('2 packages on 2 Systems');
    expect(maintenanceSummary(systems)).toStartWith(
      '2 package updates on 2 Systems. 1 Service update available, 1 of them security.',
    );
  });

  test('groups 24h changes across paired Systems, skips transient null versions, and excludes notes and unpaired Systems', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await hear(h, 'laptop-1');
    await pair(h, 'gone-1');
    await hear(h, 'gone-1');
    await h.db.sql`DELETE FROM service_versions`;
    await h.db.sql`
      INSERT INTO service_versions (system, service, version, upstream, first_seen_at) VALUES
        ('server-1', 'collector', '0.10.0', null, ${at(NOW - 30 * HOUR)}),
        ('server-1', 'collector', '0.10.1', null, ${at(NOW - 2 * HOUR)}),
        ('laptop-1', 'collector', '0.10.0', null, ${at(NOW - 30 * HOUR)}),
        ('laptop-1', 'collector', null, null, ${at(NOW - 3 * HOUR)}),
        ('laptop-1', 'collector', '0.10.1', null, ${at(NOW - 2 * HOUR + 3 * MINUTE)}),
        ('server-1', 'cache', '2.0', null, ${at(NOW - 2 * DAY)}),
        ('server-1', 'cache', null, null, ${at(NOW - 3 * HOUR)}),
        ('server-1', 'cache', '2.0', null, ${at(NOW - 3 * HOUR + 2 * MINUTE)}),
        ('gone-1', 'api', '1.0', null, ${at(NOW - 30 * HOUR)}),
        ('gone-1', 'api', '1.1', null, ${at(NOW - HOUR)})
    `;
    await h.db.sql`
      INSERT INTO service_stops (system, service, stopped_at, ongoing, restarts, sent_at, received_at) VALUES
        ('server-1', 'collector', ${at(NOW - 2 * HOUR + MINUTE)}, false, 0, ${at(NOW)}, ${at(NOW)}),
        ('laptop-1', 'collector', ${at(NOW - 2 * HOUR + 4 * MINUTE)}, false, 0, ${at(NOW)}, ${at(NOW)}),
        ('server-1', 'dev-db', ${at(NOW - 20 * MINUTE)}, true, 0, ${at(NOW)}, ${at(NOW)})
    `;
    await addCondition(h.db.sql, {
      clearedAt: -1.5 * 3600,
      kind: 'drift',
      raisedAt: -3 * 3600,
      subject: '/etc/hosts',
      system: 'server-1',
    });
    await addCondition(h.db.sql, {
      kind: 'low_disk',
      level: 'note',
      raisedAt: -1800,
      subject: '/',
      system: 'server-1',
    });
    await unpair(h.db.sql, 'gone-1');

    const { changes } = await home(h);
    expect(changes.map((group) => changeWords(group).title)).toEqual([
      'dev-db stopped',
      'Drift cleared on server-1',
      'collector 0.10.0 → 0.10.1',
      'Drift raised on server-1',
    ]);
    expect(changes[2] && changeWords(changes[2]).detail).toBe(
      'laptop-1 and server-1, restarted once each',
    );
  });

  test('orders recorded jobs failing, then overdue, then ok, then due', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await h.db.sql`UPDATE systems SET time_zone = 'UTC' WHERE name = 'server-1'`;
    await recordJob(h, 'server-1', 'backup', 1);
    await recordJob(h, 'server-1', 'rotate', 0);
    await recordJob(h, 'server-1', 'sync', 0);
    await recordJob(h, 'server-1', 'prune');
    await addCondition(h.db.sql, {
      kind: 'job_overdue',
      raisedAt: -5 * 3600,
      subject: 'rotate',
      system: 'server-1',
    });

    expect((await home(h)).jobs.map(({ name, state }) => [name, state])).toEqual([
      ['backup', 'failing'],
      ['rotate', 'overdue'],
      ['sync', 'ok'],
      ['prune', 'due'],
    ]);
  });

  test('executes a constant number of SQL statements regardless of fleet size', async () => {
    await using h = await startHub();
    const statementsFor = async () => {
      const counted = counting(h.db.sql);
      await readHome(counted.sql, { now: NOW, timeZone: 'Europe/Berlin', unpaired: false });
      return counted.statements();
    };
    const populate = async (system: string) => {
      await addSession(h.db.sql, { id: `${system}-now`, requests: [-DAY / 1000, -30], system });
      await recordJob(h, system, 'backup', 0);
      await holdPackage(h, system, 'pkg', true);
      await openPendingUpdate(h, system);
      await h.db.sql`
        INSERT INTO service_versions (system, service, version, upstream, first_seen_at) VALUES
          (${system}, 'web', '0.9', null, ${at(NOW - 2 * DAY)}),
          (${system}, 'web', '1.0', null, ${at(NOW - HOUR)})
      `;
    };

    await hear(h, 'server-1', { down: ['api'], up: ['web'] });
    await hear(h, 'laptop-1', { up: ['web'] });
    await h.db.sql`DELETE FROM service_versions`;
    await populate('server-1');
    const two = await statementsFor();

    for (const system of ['edge-1', 'db-1', 'build-1', 'mini-1']) {
      // oxlint-disable-next-line no-await-in-loop -- sequential fixture setup.
      await pair(h, system);
      // oxlint-disable-next-line no-await-in-loop -- sequential fixture setup.
      await hear(h, system, { down: ['api'], up: ['web'] });
      // oxlint-disable-next-line no-await-in-loop -- sequential fixture setup.
      await populate(system);
    }
    const read = await readHome(h.db.sql, { now: NOW, timeZone: 'Europe/Berlin', unpaired: false });
    expect(read.lanes).toHaveLength(6);
    expect(await statementsFor()).toBe(two);
    expect(two).toBeGreaterThan(0);
  });
});
