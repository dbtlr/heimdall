import { expect, test } from 'bun:test';
import { join } from 'node:path';

import type { ServiceRecord } from '@heimdall/schema';
import { NOT_FOUND_IN_GUI, NOT_RUNNING_AGENT, RUNNING_AGENT } from '@heimdall/service/testing';

import { openRecords } from '../records.ts';
import type { CommandResult } from '../subprocess.ts';
import { tempStateDir } from '../testing/fixtures.ts';
import { createServiceChecks } from './services-loop.ts';
import { openStopLog } from './stop-log.ts';

const T = Date.parse('2026-10-24T02:00:00Z');
const S = 1000;
const MIN = 60 * S;
const PROXY: ServiceRecord = { label: 'com.example.proxy', name: 'proxy', supervisor: 'launchd' };

type Agent = { exit?: string; pid?: number; runs: number; signal?: string };

const printed = ({ exit = '(never exited)', pid, runs, signal }: Agent): CommandResult => {
  const capture =
    pid === undefined
      ? NOT_RUNNING_AGENT
      : RUNNING_AGENT.replace('\tpid = 59099', `\tpid = ${String(pid)}`);
  const lastExit = [
    `\tlast exit code = ${exit}`,
    ...(signal === undefined ? [] : [`\tlast terminating signal = ${signal}`]),
  ].join('\n');
  return {
    exitCode: 0,
    kind: 'exited',
    stderr: '',
    stdout: capture
      .replace(/\truns = \d+/u, `\truns = ${String(runs)}`)
      .replace(/\tlast exit code = .*/u, lastExit),
  };
};

const runningWithoutPid = (runs: number): CommandResult => ({
  exitCode: 0,
  kind: 'exited',
  stderr: '',
  stdout: RUNNING_AGENT.replace('\tpid = 59099\n', '').replace(
    /\truns = \d+/u,
    `\truns = ${String(runs)}`,
  ),
});

const NOT_LOADED: CommandResult = {
  exitCode: 113,
  kind: 'exited',
  stderr: NOT_FOUND_IN_GUI,
  stdout: '',
};
const TIMED_OUT: CommandResult = { kind: 'timed out' };

const setup = async (dir: { path: string }, { launchctlTakes = 0 } = {}) => {
  const stateDir = join(dir.path, 'state');
  const records = await openRecords({ stateDir });
  records.put('service', PROXY);
  records.close();
  let now = T;
  const system: { answer: CommandResult; boot: string } = {
    answer: printed({ pid: 500, runs: 1 }),
    boot: 'boot-1',
  };
  const stops = await openStopLog({ now: () => now, stateDir });
  const checks = createServiceChecks({
    bootId: () => Promise.resolve(system.boot),
    findSystemctl: () => Promise.resolve(undefined),
    log: { info: () => 0, warn: () => 0 },
    now: () => now,
    open: () => openRecords({ stateDir }),
    run: (cmd) => {
      now += launchctlTakes;
      return Promise.resolve((cmd.at(-1) ?? '').startsWith('gui/') ? system.answer : NOT_LOADED);
    },
    stops,
  });
  return {
    check: async (answer: CommandResult) => {
      now += MIN;
      system.answer = answer;
      await checks.tick();
    },
    close: () => {
      checks.close();
      stops.close();
    },
    first: () => checks.tick(),
    latest: () => checks.latest()?.services,
    logged: () => stops.pending().stops,
  };
};

test('logs between-check restarts, ongoing-then-ended stops with final exit status, and restart loops', async () => {
  await using dir1 = await tempStateDir();
  const c1 = await setup(dir1);
  await c1.first();
  await c1.check(printed({ exit: '1', pid: 600, runs: 2 }));
  expect(c1.logged()).toEqual([
    {
      exitStatus: 1,
      ongoing: false,
      restarts: 1,
      result: 'exit-code',
      service: 'proxy',
      startedAt: T + MIN,
      stoppedAt: T,
    },
  ]);
  c1.close();

  await using dir2 = await tempStateDir();
  const c2 = await setup(dir2);
  await c2.first();
  await c2.check(printed({ exit: '78', runs: 1 }));
  expect(c2.logged()).toEqual([
    {
      exitStatus: 78,
      ongoing: true,
      restarts: 0,
      result: 'exit-code',
      service: 'proxy',
      startedAt: null,
      stoppedAt: T,
    },
  ]);
  await c2.check(printed({ exit: '2', pid: 700, runs: 3 }));
  expect(c2.logged()).toEqual([
    {
      exitStatus: 2,
      ongoing: false,
      restarts: 2,
      result: 'exit-code',
      service: 'proxy',
      startedAt: T + 2 * MIN,
      stoppedAt: T,
    },
  ]);
  c2.close();

  await using dir3 = await tempStateDir();
  const c3 = await setup(dir3);
  await c3.first();
  await c3.check(printed({ exit: '1', runs: 4 }));
  await c3.check(printed({ exit: '1', runs: 9 }));
  await c3.check(printed({ exit: '1', pid: 800, runs: 10 }));
  expect(c3.logged()).toEqual([
    {
      exitStatus: 1,
      ongoing: false,
      restarts: 9,
      result: 'exit-code',
      service: 'proxy',
      startedAt: T + 3 * MIN,
      stoppedAt: T,
    },
  ]);
  c3.close();
});

test('handles reload (reset runs), unload/reload cycle, steady pid, and pid appearing after pid-less start', async () => {
  await using dir1 = await tempStateDir();
  const c1 = await setup(dir1);
  await c1.check(printed({ pid: 500, runs: 6 }));
  await c1.check(printed({ pid: 900, runs: 1 }));
  const reloaded = c1.logged();
  await c1.check(printed({ pid: 900, runs: 1 }));
  expect(reloaded).toEqual([
    {
      exitStatus: null,
      ongoing: false,
      restarts: 0,
      result: null,
      service: 'proxy',
      startedAt: T + 2 * MIN,
      stoppedAt: T + MIN,
    },
  ]);
  expect(c1.logged()).toEqual(reloaded);
  c1.close();

  await using dir2 = await tempStateDir();
  const c2 = await setup(dir2);
  await c2.first();
  await c2.check(NOT_LOADED);
  expect(c2.logged()).toMatchObject([{ ongoing: true, startedAt: null, stoppedAt: T }]);
  await c2.check(printed({ pid: 900, runs: 1 }));
  expect(c2.logged()).toMatchObject([{ ongoing: false, startedAt: T + 2 * MIN, stoppedAt: T }]);
  expect(c2.latest()).toMatchObject([{ state: 'up' }]);
  c2.close();

  // Steady pid or pid-less -> pid with same runs logs no stop.
  await using dir3 = await tempStateDir();
  const c3 = await setup(dir3);
  await c3.check(runningWithoutPid(1));
  await c3.check(printed({ pid: 500, runs: 1 }));
  await c3.check(printed({ pid: 500, runs: 1 }));
  expect(c3.logged()).toEqual([]);
  c3.close();
});

test('handles initially stopped agents, lowered runs with same pid, launchctl timeouts, and slow launchctl timing', async () => {
  // First seen stopped -> start is not a stop; first seen stopped -> runs increment while still stopped IS a stop.
  await using dir1 = await tempStateDir();
  const c1 = await setup(dir1);
  await c1.check(printed({ exit: '1', runs: 3 }));
  await c1.check(printed({ exit: '1', pid: 500, runs: 4 }));
  expect(c1.logged()).toEqual([]);
  c1.close();

  await using dir2 = await tempStateDir();
  const c2 = await setup(dir2);
  await c2.check(printed({ exit: '1', runs: 3 }));
  await c2.check(printed({ exit: '2', runs: 4 }));
  expect(c2.logged()).toMatchObject([
    { exitStatus: 2, ongoing: true, restarts: 1, result: 'exit-code', stoppedAt: T + MIN },
  ]);
  c2.close();

  // Lower runs with same pid resets baseline; timeout keeps baseline.
  await using dir3 = await tempStateDir();
  const c3 = await setup(dir3);
  await c3.check(printed({ pid: 500, runs: 6 }));
  await c3.check(printed({ pid: 500, runs: 2 }));
  await c3.check(TIMED_OUT);
  expect(c3.logged()).toEqual([]);
  await c3.check(printed({ exit: '1', pid: 600, runs: 3 }));
  expect(c3.logged()).toMatchObject([
    { restarts: 1, startedAt: T + 4 * MIN, stoppedAt: T + 2 * MIN },
  ]);
  c3.close();

  // Slow launchctl times stoppedAt from when prior check began.
  await using dir4 = await tempStateDir();
  const c4 = await setup(dir4, { launchctlTakes: 8 * S });
  await c4.first();
  await c4.check(printed({ exit: '1', pid: 600, runs: 2 }));
  expect(c4.logged()).toMatchObject([{ startedAt: T + 8 * S + MIN + 8 * S, stoppedAt: T }]);
  c4.close();
});
