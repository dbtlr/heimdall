import { expect, test } from 'bun:test';
import { join } from 'node:path';

import type { ServiceRecord } from '@heimdall/schema';
import type { HttpGetResult } from '@heimdall/service';

import { openRecords } from '../records.ts';
import { tempStateDir } from '../testing/fixtures.ts';
import { createServiceChecks } from './services-loop.ts';
import { openStopLog } from './stop-log.ts';

const T = Date.parse('2026-10-24T02:00:00Z');
const S = 1000;
const MIN = 60 * S;
const WEB: ServiceRecord = { container: 'web', name: 'web', supervisor: 'docker' };

const engineTime = (ms: number | null) =>
  ms === null ? '0001-01-01T00:00:00Z' : new Date(ms).toISOString().replace('Z', '123456Z');

type Container = {
  created?: number;
  exit?: number;
  finished: number | null;
  id?: string;
  oom?: boolean;
  restarts?: number;
  started: number | null;
  status?: string;
};

const inspectedJson = ({
  created = T - 61 * MIN,
  exit = 0,
  finished,
  id = 'a'.repeat(64),
  oom = false,
  restarts = 0,
  started,
  status = 'running',
}: Container) =>
  JSON.stringify({
    Created: engineTime(created),
    Id: id,
    Name: '/web',
    RestartCount: restarts,
    State: {
      Error: '',
      ExitCode: exit,
      FinishedAt: engineTime(finished),
      OOMKilled: oom,
      Paused: status === 'paused',
      Restarting: status === 'restarting',
      Running: ['paused', 'restarting', 'running'].includes(status),
      StartedAt: engineTime(started),
      Status: status,
    },
  });

const answered = (body: string): HttpGetResult => ({
  body,
  kind: 'response',
  status: 200,
  truncated: false,
});
const inspected = (container: Container) => answered(inspectedJson(container));

const setup = async (dir: { path: string }) => {
  const stateDir = join(dir.path, 'state');
  const records = await openRecords({ stateDir });
  records.put('service', WEB);
  records.close();
  let now = T;
  let answer = inspected({ finished: null, started: T - 60 * MIN });
  const stops = await openStopLog({ now: () => now, stateDir });
  const checks = createServiceChecks({
    bootId: () => Promise.resolve('boot-1'),
    docker: { endpoint: { kind: 'unix', path: '/run/user/1000/docker.sock' } },
    findSystemctl: () => Promise.resolve(undefined),
    httpGet: () => Promise.resolve(answer),
    log: { info: () => 0, warn: () => 0 },
    now: () => now,
    open: () => openRecords({ stateDir }),
    stops,
  });
  return {
    check: async (next: HttpGetResult) => {
      now += MIN;
      answer = next;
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

test('logs exited stops, restart loops, oom-kill, exit 0, dead, and out-of-range exit codes', async () => {
  await using dir1 = await tempStateDir();
  const c1 = await setup(dir1);
  await c1.first();
  await c1.check(
    inspected({ exit: 7, finished: T + 10 * S, started: T - 60 * MIN, status: 'exited' }),
  );
  expect(c1.logged()).toEqual([
    {
      exitStatus: 7,
      ongoing: true,
      restarts: 0,
      result: 'exit-code',
      service: 'web',
      startedAt: null,
      stoppedAt: T + 10 * S,
    },
  ]);
  await c1.check(inspected({ finished: T + 10 * S, started: T + 100 * S }));
  expect(c1.logged()).toEqual([
    {
      exitStatus: 7,
      ongoing: false,
      restarts: 0,
      result: 'exit-code',
      service: 'web',
      startedAt: T + 100 * S,
      stoppedAt: T + 10 * S,
    },
  ]);
  c1.close();

  await using dir2 = await tempStateDir();
  const c2 = await setup(dir2);
  await c2.first();
  const restarting = (finished: number, restarts: number) =>
    inspected({ exit: 1, finished, restarts, started: finished - 2 * S, status: 'restarting' });
  await c2.check(restarting(T + 50 * S, 4));
  await c2.check(restarting(T + 110 * S, 9));
  await c2.check(inspected({ finished: T + 148 * S, restarts: 12, started: T + 150 * S }));
  expect(c2.logged()).toEqual([
    {
      exitStatus: 1,
      ongoing: false,
      restarts: 12,
      result: 'exit-code',
      service: 'web',
      startedAt: T + 150 * S,
      stoppedAt: T + 50 * S,
    },
  ]);
  c2.close();

  await using dir3 = await tempStateDir();
  const c3 = await setup(dir3);
  await c3.first();
  await c3.check(
    inspected({
      exit: 137,
      finished: T + 10 * S,
      oom: true,
      started: T - 60 * MIN,
      status: 'exited',
    }),
  );
  await c3.check(inspected({ finished: T + 10 * S, started: T + 70 * S }));
  await c3.check(
    inspected({ exit: 0, finished: T + 130 * S, started: T + 70 * S, status: 'exited' }),
  );
  await c3.check(inspected({ finished: T + 130 * S, started: T + 190 * S }));
  await c3.check(
    inspected({ exit: 255, finished: T + 250 * S, started: T + 190 * S, status: 'dead' }),
  );
  await c3.check(inspected({ finished: T + 250 * S, started: T + 310 * S }));
  await c3.check(
    inspected({ exit: 2 ** 31, finished: T + 370 * S, started: T + 310 * S, status: 'exited' }),
  );
  expect(c3.logged()).toMatchObject([
    { exitStatus: 137, result: 'oom-kill', stoppedAt: T + 10 * S },
    { exitStatus: 0, ongoing: false, result: 'success', stoppedAt: T + 130 * S },
    { exitStatus: 255, result: 'exit-code', stoppedAt: T + 250 * S },
    { exitStatus: null, result: null, stoppedAt: T + 370 * S },
  ]);
  c3.close();
});

test('handles recreated containers (running, created-before-start, replacing stopped, and blue/green swaps)', async () => {
  await using dir1 = await tempStateDir();
  const c1 = await setup(dir1);
  await c1.first();
  await c1.check(
    inspected({ created: T + 30 * S, finished: null, id: 'b'.repeat(64), started: T + 31 * S }),
  );
  expect(c1.logged()).toEqual([
    {
      exitStatus: null,
      ongoing: false,
      restarts: 0,
      result: null,
      service: 'web',
      startedAt: T + 31 * S,
      stoppedAt: T + 30 * S,
    },
  ]);
  c1.close();

  await using dir2 = await tempStateDir();
  const c2 = await setup(dir2);
  await c2.first();
  const created = { created: T + 30 * S, finished: null, id: 'b'.repeat(64) };
  await c2.check(inspected({ ...created, started: null, status: 'created' }));
  expect(c2.logged()).toMatchObject([{ ongoing: true, result: null, stoppedAt: T + 30 * S }]);
  await c2.check(inspected({ ...created, started: T + 90 * S }));
  expect(c2.logged()).toMatchObject([
    { ongoing: false, startedAt: T + 90 * S, stoppedAt: T + 30 * S },
  ]);
  c2.close();

  // Exited then replaced (both directly running and via created state) keeps old exit cause.
  await using dir3 = await tempStateDir();
  const c3 = await setup(dir3);
  await c3.first();
  await c3.check(
    inspected({ exit: 143, finished: T + 10 * S, started: T - 60 * MIN, status: 'exited' }),
  );
  const replacement = { created: T + 70 * S, finished: null, id: 'b'.repeat(64) };
  await c3.check(inspected({ ...replacement, started: null, status: 'created' }));
  expect(c3.logged()).toMatchObject([{ exitStatus: 143, ongoing: true, result: 'exit-code' }]);
  await c3.check(inspected({ ...replacement, started: T + 130 * S }));
  expect(c3.logged()).toEqual([
    {
      exitStatus: 143,
      ongoing: false,
      restarts: 0,
      result: 'exit-code',
      service: 'web',
      startedAt: T + 130 * S,
      stoppedAt: T + 10 * S,
    },
  ]);
  c3.close();

  // Blue/green swap back never duplicates a stop time.
  await using dir4 = await tempStateDir();
  const c4 = await setup(dir4);
  const blue = { created: T - 61 * MIN, finished: null, started: T - 60 * MIN };
  const green = { created: T + 30 * S, finished: null, id: 'b'.repeat(64), started: T + 31 * S };
  await c4.first();
  await c4.check(inspected(green));
  await c4.check(inspected(blue));
  await c4.check(inspected(green));
  expect(c4.logged().map(({ stoppedAt }) => stoppedAt)).toEqual([T + 30 * S, T - 61 * MIN]);
  c4.close();
});

test('treats pause without prior stop as no stop, ends an ongoing stop on pause, and parses Podman offsets, pre-1970 zeros, and bad timestamps', async () => {
  await using dir1 = await tempStateDir();
  const c1 = await setup(dir1);
  await c1.first();
  await c1.check(inspected({ finished: null, started: T - 60 * MIN, status: 'paused' }));
  await c1.check(inspected({ finished: null, started: T - 60 * MIN }));
  expect(c1.logged()).toEqual([]);

  await c1.check(
    inspected({ exit: 1, finished: T + 10 * S, started: T - 60 * MIN, status: 'exited' }),
  );
  await c1.check(inspected({ finished: T + 10 * S, started: T + 70 * S, status: 'paused' }));
  expect(c1.logged()).toMatchObject([
    { ongoing: false, startedAt: T + 70 * S, stoppedAt: T + 10 * S },
  ]);
  c1.close();

  // Bad timestamp keeps baseline & check up; next valid check logs stop.
  await using dir2 = await tempStateDir();
  const c2 = await setup(dir2);
  await c2.first();
  await c2.check(
    answered(
      inspectedJson({ finished: T + 65 * S, started: T + 70 * S }).replace(
        /"FinishedAt":"[^"]*"/u,
        '"FinishedAt":"soon"',
      ),
    ),
  );
  expect(c2.logged()).toEqual([]);
  expect(c2.latest()).toMatchObject([{ detail: 'status running', service: 'web', state: 'up' }]);
  await c2.check(
    answered(
      inspectedJson({ finished: T + 65 * S, started: T + 70 * S })
        .replace(/"FinishedAt":"[^"]*"/u, '"FinishedAt":"2026-10-23T22:01:05.5-04:00"')
        .replace(/"StartedAt":"[^"]*"/u, '"StartedAt":"2026-10-24T04:01:10+02:00"'),
    ),
  );
  expect(c2.logged()).toMatchObject([{ startedAt: T + 70 * S, stoppedAt: T + 65.5 * S }]);
  c2.close();

  // Pre-1970 timestamp treated as absent (zero time).
  await using dir3 = await tempStateDir();
  const c3 = await setup(dir3);
  await c3.first();
  await c3.check(
    answered(
      inspectedJson({
        created: T + 30 * S,
        finished: null,
        id: 'b'.repeat(64),
        started: T + 31 * S,
      }).replace(/"FinishedAt":"[^"]*"/u, '"FinishedAt":"0000-12-31T19:03:58-04:56"'),
    ),
  );
  expect(c3.logged()).toMatchObject([{ startedAt: T + 31 * S, stoppedAt: T + 30 * S }]);
  c3.close();
});
