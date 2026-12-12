import { expect, test } from 'bun:test';
import { join } from 'node:path';

import type { ServiceRecord } from '@heimdall/schema';

import { openRecords } from '../records.ts';
import type { CommandResult } from '../subprocess.ts';
import { tempStateDir } from '../testing/fixtures.ts';
import { createServiceChecks } from './services-loop.ts';
import { openStopLog } from './stop-log.ts';

const T = Date.parse('2026-10-24T02:00:00Z');
const S = 1000;
const MIN = 60 * S;
const PROXY: ServiceRecord = { name: 'proxy', supervisor: 'systemd', unit: 'proxy.service' };

const shownTime = (ms: number | null) => {
  if (ms === null) {
    return '';
  }
  const weekday = new Date(ms).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' });
  const [date, time] = new Date(ms).toISOString().replace('Z', '').split('T');
  return `${weekday} ${date ?? ''} ${time ?? ''}123 UTC`;
};

type Unit = {
  active?: string;
  enter: number | null;
  exit: number | null;
  restarts?: number;
  result?: string;
  status?: number;
};

const shown = ({
  active = 'active',
  enter,
  exit,
  restarts = 0,
  result = 'success',
  status = 0,
}: Unit): CommandResult => ({
  exitCode: 0,
  kind: 'exited',
  stderr: '',
  stdout: [
    `Result=${result}`,
    `NRestarts=${String(restarts)}`,
    `ExecMainStatus=${String(status)}`,
    'LoadState=loaded',
    `ActiveState=${active}`,
    `SubState=${active === 'active' ? 'running' : 'auto-restart'}`,
    `ActiveEnterTimestamp=${shownTime(enter)}`,
    `ActiveExitTimestamp=${shownTime(exit)}`,
    '',
  ].join('\n'),
});

const BUS_DOWN: CommandResult = {
  exitCode: 1,
  kind: 'exited',
  stderr: 'Failed to connect to bus: No such file or directory',
  stdout: '',
};

const setup = async (dir: { path: string }) => {
  const stateDir = join(dir.path, 'state');
  const records = await openRecords({ stateDir });
  records.put('service', PROXY);
  records.close();
  let now = T;
  const system: { answer: CommandResult; boot: string | undefined } = {
    answer: shown({ enter: T - 60 * MIN, exit: null }),
    boot: 'boot-1',
  };
  const open = async () => {
    const stops = await openStopLog({ now: () => now, stateDir });
    const checks = createServiceChecks({
      bootId: () => Promise.resolve(system.boot),
      findSystemctl: () => Promise.resolve('/usr/bin/systemctl'),
      log: { info: () => 0, warn: () => 0 },
      now: () => now,
      open: () => openRecords({ stateDir }),
      run: () => Promise.resolve(system.answer),
      stops,
    });
    return { checks, stops };
  };
  let held = await open();
  return {
    check: async (answer: CommandResult) => {
      now += MIN;
      system.answer = answer;
      await held.checks.tick();
    },
    close: () => {
      held.checks.close();
      held.stops.close();
    },
    first: () => held.checks.tick(),
    forget: async () => {
      const store = await openRecords({ stateDir });
      store.forget('service', 'proxy');
      store.close();
    },
    logged: () => held.stops.pending().stops,
    reboot: (boot: string | undefined) => {
      system.boot = boot;
    },
    restart: async () => {
      held.checks.close();
      held.stops.close();
      held = await open();
    },
  };
};

test('logs ongoing/ended stops, brief between-check stops, restart storms, and capped restart counts', async () => {
  await using dir1 = await tempStateDir();
  const c1 = await setup(dir1);
  await c1.first();
  await c1.check(
    shown({
      active: 'activating',
      enter: T - 60 * MIN,
      exit: T + 10 * S,
      result: 'exit-code',
      status: 3,
    }),
  );
  expect(c1.logged()).toEqual([
    {
      exitStatus: 3,
      ongoing: true,
      restarts: 0,
      result: 'exit-code',
      service: 'proxy',
      startedAt: null,
      stoppedAt: T + 10 * S,
    },
  ]);
  await c1.check(shown({ enter: T + 97 * S, exit: T + 10 * S, restarts: 1 }));
  expect(c1.logged()).toEqual([
    {
      exitStatus: 3,
      ongoing: false,
      restarts: 1,
      result: 'exit-code',
      service: 'proxy',
      startedAt: T + 97 * S,
      stoppedAt: T + 10 * S,
    },
  ]);
  c1.close();

  // Between-check stop with no result + restart count clamped to int32 max.
  await using dir2 = await tempStateDir();
  const c2 = await setup(dir2);
  await c2.first();
  await c2.check(shown({ enter: T + 40 * S, exit: T + 20 * S }));
  expect(c2.logged()).toEqual([
    {
      exitStatus: null,
      ongoing: false,
      restarts: 0,
      result: null,
      service: 'proxy',
      startedAt: T + 40 * S,
      stoppedAt: T + 20 * S,
    },
  ]);
  await c2.check(shown({ enter: T + 100 * S, exit: T + 80 * S, restarts: 4_000_000_000 }));
  expect(c2.logged().at(-1)).toMatchObject({ restarts: 2_147_483_647 });
  c2.close();

  // Restart storm while stopped vs while running at each check.
  await using dir3 = await tempStateDir();
  const c3 = await setup(dir3);
  await c3.first();
  const failing = (exit: number, restarts: number) =>
    shown({
      active: 'activating',
      enter: exit - 2 * S,
      exit,
      restarts,
      result: 'exit-code',
      status: 1,
    });
  await c3.check(failing(T + 50 * S, 4));
  await c3.check(failing(T + 110 * S, 9));
  await c3.check(shown({ enter: T + 150 * S, exit: T + 148 * S, restarts: 12 }));
  expect(c3.logged()).toEqual([
    {
      exitStatus: 1,
      ongoing: false,
      restarts: 12,
      result: 'exit-code',
      service: 'proxy',
      startedAt: T + 150 * S,
      stoppedAt: T + 50 * S,
    },
  ]);
  await c3.check(shown({ enter: T + 259 * S, exit: T + 258 * S, restarts: 32 }));
  await c3.check(shown({ enter: T + 319 * S, exit: T + 318 * S, restarts: 53 }));
  expect(c3.logged().slice(1)).toMatchObject([
    { restarts: 20, result: null, startedAt: T + 259 * S, stoppedAt: T + 258 * S },
    { restarts: 21, result: null, startedAt: T + 319 * S, stoppedAt: T + 318 * S },
  ]);
  c3.close();
});

test('persists baseline across Collector restart, reset-failed, bus outages, and ignores initially stopped services', async () => {
  await using dir1 = await tempStateDir();
  const c1 = await setup(dir1);
  await c1.first();
  await c1.restart();
  await c1.check(BUS_DOWN);
  expect(c1.logged()).toEqual([]);
  await c1.check(shown({ enter: T + 70 * S, exit: T + 65 * S, restarts: 4 }));
  expect(c1.logged()).toMatchObject([
    { restarts: 4, startedAt: T + 70 * S, stoppedAt: T + 65 * S },
  ]);

  // reset-failed lowers restart count without logging a stop; later restarts count from 0.
  await c1.check(shown({ enter: T + 70 * S, exit: T + 65 * S, restarts: 0 }));
  expect(c1.logged()).toHaveLength(1);
  await c1.check(shown({ enter: T + 3 * MIN, exit: T + 2.5 * MIN, restarts: 1 }));
  expect(c1.logged().at(-1)).toMatchObject({ restarts: 1, stoppedAt: T + 2.5 * MIN });
  c1.close();

  // First seen stopped logs nothing.
  await using dir2 = await tempStateDir();
  const c2 = await setup(dir2);
  await c2.check(
    shown({ active: 'failed', enter: T - 5 * MIN, exit: T - MIN, result: 'exit-code', status: 1 }),
  );
  expect(c2.logged()).toEqual([]);
  c2.close();
});

const boom = () => {
  throw new Error('database or disk is full');
};

test('ends ongoing stops with unknown end on reboot or forget, and isolates stop-log or bootId failures', async () => {
  await using dir1 = await tempStateDir();
  const c1 = await setup(dir1);
  await c1.first();
  await c1.check(
    shown({ active: 'failed', enter: T - 60 * MIN, exit: T + 30 * S, result: 'signal', status: 9 }),
  );
  c1.reboot('boot-2');
  await c1.check(shown({ enter: T + 3 * MIN, exit: null }));
  expect(c1.logged()).toEqual([
    {
      exitStatus: 9,
      ongoing: false,
      restarts: 0,
      result: 'signal',
      service: 'proxy',
      startedAt: null,
      stoppedAt: T + 30 * S,
    },
  ]);
  c1.close();

  await using dir2 = await tempStateDir();
  const c2 = await setup(dir2);
  await c2.first();
  await c2.check(
    shown({
      active: 'failed',
      enter: T - 60 * MIN,
      exit: T + 30 * S,
      result: 'exit-code',
      status: 1,
    }),
  );
  await c2.forget();
  await c2.check(
    shown({
      active: 'failed',
      enter: T - 60 * MIN,
      exit: T + 30 * S,
      result: 'exit-code',
      status: 1,
    }),
  );
  expect(c2.logged()).toMatchObject([{ ongoing: false, startedAt: null, stoppedAt: T + 30 * S }]);
  c2.close();

  // Stop log failure warns once and never breaks service checks; unreadable bootId logs no stops.
  await using dir3 = await tempStateDir();
  const stateDir = join(dir3.path, 'state');
  const records = await openRecords({ stateDir });
  records.put('service', PROXY);
  records.close();
  const warnings: string[] = [];
  const cFailLog = createServiceChecks({
    bootId: () => Promise.resolve('boot-1'),
    findSystemctl: () => Promise.resolve('/usr/bin/systemctl'),
    log: { info: () => 0, warn: (m) => warnings.push(m) },
    now: () => T,
    open: () => openRecords({ stateDir }),
    run: () => Promise.resolve(shown({ enter: T - MIN, exit: null })),
    stops: { close: () => {}, observe: boom, pending: boom, retain: boom },
  });
  await cFailLog.tick();
  await cFailLog.tick();
  expect(cFailLog.latest()?.services).toMatchObject([{ service: 'proxy', state: 'up' }]);
  expect(warnings).toEqual([
    expect.stringContaining('Could not log Service stops: database or disk is full'),
  ]);
  cFailLog.close();

  const stops = await openStopLog({ stateDir });
  let answer = shown({ enter: T - MIN, exit: null });
  const cNoBoot = createServiceChecks({
    bootId: () => Promise.reject(new Error('sysctl exited 1')),
    findSystemctl: () => Promise.resolve('/usr/bin/systemctl'),
    log: { info: () => 0, warn: () => 0 },
    now: () => T,
    open: () => openRecords({ stateDir }),
    run: () => Promise.resolve(answer),
    stops,
  });
  await cNoBoot.tick();
  answer = shown({ enter: T + 30 * S, exit: T + 20 * S, restarts: 1 });
  await cNoBoot.tick();
  expect(stops.pending().stops).toEqual([]);
  expect(cNoBoot.latest()?.services).toMatchObject([{ service: 'proxy', state: 'up' }]);
  cNoBoot.close();
  stops.close();
});
