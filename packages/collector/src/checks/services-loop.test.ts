import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { join } from 'node:path';

import type { ServiceRecord } from '@heimdall/schema';
import type { HttpGet } from '@heimdall/service';

import { openRecords } from '../records.ts';
import type { RecordStore } from '../records.ts';
import type { CommandResult } from '../subprocess.ts';
import { tempStateDir } from '../testing/fixtures.ts';
import { createServiceChecks, startServiceChecks } from './services-loop.ts';

const START = Date.parse('2026-10-10T08:00:00Z');
const WEB: ServiceRecord = { name: 'web', supervisor: 'systemd', unit: 'web.service' };
const DB: ServiceRecord = { name: 'db', supervisor: 'systemd', unit: 'db.service' };

const shown = (active: string): CommandResult => ({
  exitCode: 0,
  kind: 'exited',
  stderr: '',
  stdout: `LoadState=loaded\nActiveState=${active}\nSubState=x\n`,
});

const setup = async (
  dir: { path: string },
  {
    docker,
    httpGet,
    open,
    run,
  }: {
    docker?: 'real';
    httpGet?: HttpGet;
    open?: () => Promise<RecordStore>;
    run?: (cmd: readonly string[]) => Promise<CommandResult>;
  } = {},
) => {
  const warnings: string[] = [];
  const states = new Map<string, string>();
  let now = START;
  const checks = createServiceChecks({
    ...(docker === 'real'
      ? {}
      : { docker: { endpoint: { host: 'tcp://127.0.0.1:1', kind: 'unsupported' } as const } }),
    findSystemctl: () => Promise.resolve('/usr/bin/systemctl'),
    ...(httpGet === undefined ? {} : { httpGet }),
    log: { info: () => 0, warn: (m) => warnings.push(m) },
    now: () => now,
    open: open ?? (() => openRecords({ stateDir: join(dir.path, 'state') })),
    run:
      run ??
      ((cmd) => {
        const active = states.get(cmd.at(-1) ?? '');
        return Promise.resolve(active === undefined ? shown('inactive') : shown(active));
      }),
  });
  const elsewhere = async (change: (store: RecordStore) => void) => {
    const other = await openRecords({ stateDir: join(dir.path, 'state') });
    change(other);
    other.close();
  };
  return {
    advance: (ms: number) => {
      now += ms;
    },
    checks,
    elsewhere,
    states,
    warnings,
  };
};

const sent = (service: string, state: string, detail: string, since: number) => ({
  check: 'supervisor',
  detail,
  service,
  since,
  state,
});

test('checks all service records, holds reference identity when unchanged, drops forgotten services, and checks none/docker/launchd', async () => {
  await using dir = await tempStateDir();
  const c = await setup(dir);
  expect(c.checks.latest()).toBeUndefined();
  await c.checks.tick();
  expect(c.checks.latest()).toEqual({ services: [] });

  c.states.set('web.service', 'active');
  c.states.set('db.service', 'failed');
  await c.elsewhere((store) => {
    store.put('service', WEB);
    store.put('service', DB);
    store.put('service', { name: 'manual', supervisor: 'none' });
    store.put('application', { name: 'web', version: '1' });
  });
  await c.checks.tick();
  const first = c.checks.latest();
  expect(first).toEqual({
    services: [
      sent('db', 'stopped', 'ActiveState=failed', START),
      sent('manual', 'unchecked', 'none is not checked', START),
      sent('web', 'up', 'ActiveState=active', START),
    ],
  });

  // Same object reference while nothing changes; forgetting removes it.
  c.advance(60_000);
  await c.checks.tick();
  expect(c.checks.latest()).toBe(first);

  await c.elsewhere((store) => {
    store.forget('service', 'db');
    store.forget('service', 'manual');
    store.forget('service', 'web');
  });
  await c.checks.tick();
  expect(c.checks.latest()).toEqual({ services: [] });
  c.checks.close();

  // Real env DOCKER_HOST and launchd gui/<uid> wiring.
  const kept = process.env.DOCKER_HOST;
  process.env.DOCKER_HOST = 'ssh://elsewhere.example';
  try {
    await using dir2 = await tempStateDir();
    const asked: string[][] = [];
    const c2 = await setup(dir2, {
      docker: 'real',
      run: (cmd) => {
        asked.push([...cmd]);
        return Promise.resolve<CommandResult>({
          exitCode: 113,
          kind: 'exited',
          stderr: 'Could not find service "com.example.web" in domain for user gui',
          stdout: '',
        });
      },
    });
    await c2.elsewhere((store) => {
      store.put('service', { container: 'web', name: 'dk', supervisor: 'docker' });
      if (process.getuid !== undefined) {
        store.put('service', { label: 'com.example.web', name: 'ld', supervisor: 'launchd' });
      }
    });
    await c2.checks.tick();
    c2.checks.close();
    expect(c2.checks.latest()?.services?.find((s) => s.service === 'dk')).toEqual(
      sent('dk', 'unknown', 'DOCKER_HOST is not a unix socket', START),
    );
    if (process.getuid !== undefined) {
      expect(asked).toEqual([
        ['/bin/launchctl', 'print', `gui/${String(process.getuid())}/com.example.web`],
        ['/bin/launchctl', 'print', 'system/com.example.web'],
      ]);
    }
  } finally {
    if (kept === undefined) {
      delete process.env.DOCKER_HOST;
    } else {
      process.env.DOCKER_HOST = kept;
    }
  }
});

test('tracks since timestamps across detail/state transitions, unit/supervisor/health-URL re-records, and Docker image updates', async () => {
  await using dir = await tempStateDir();
  const c = await setup(dir);
  c.states.set('web.service', 'failed');
  await c.elsewhere((store) => store.put('service', WEB));
  await c.checks.tick();

  // Detail change keeps since; state change advances since.
  c.advance(60_000);
  c.states.set('web.service', 'inactive');
  await c.checks.tick();
  expect(c.checks.latest()).toEqual({
    services: [sent('web', 'stopped', 'ActiveState=inactive', START)],
  });

  c.advance(60_000);
  c.states.set('web.service', 'active');
  await c.checks.tick();
  expect(c.checks.latest()).toEqual({
    services: [sent('web', 'up', 'ActiveState=active', START + 120_000)],
  });

  // Changing unit or supervisor resets since even when state stays stopped.
  c.states.set('web.service', 'inactive');
  await c.checks.tick();
  c.advance(60_000);
  await c.elsewhere((store) =>
    store.put('service', { name: 'web', supervisor: 'systemd', unit: 'b.service' }),
  );
  await c.checks.tick();
  expect(c.checks.latest()?.services?.[0]?.since).toBe(START + 180_000);

  c.advance(60_000);
  await c.elsewhere((store) =>
    store.put('service', { name: 'web', supervisor: 'systemd-user', unit: 'b.service' }),
  );
  await c.checks.tick();
  expect(c.checks.latest()?.services?.[0]?.since).toBe(START + 240_000);
  c.checks.close();

  // Docker image update replaces latest object while keeping since.
  await using dir2 = await tempStateDir();
  let image: string | undefined = 'web:1';
  let now = START;
  const dkChecks = createServiceChecks({
    docker: { endpoint: { kind: 'unix', path: join(dir2.path, 'docker.sock') } },
    findSystemctl: () => Promise.resolve(undefined),
    httpGet: () =>
      Promise.resolve({
        body: JSON.stringify({
          Config: { Image: image },
          Name: '/web',
          State: { Running: true, Status: 'running' },
        }),
        kind: 'response',
        status: 200,
        truncated: false,
      }),
    log: { info: () => 0, warn: () => 0 },
    now: () => now,
    open: () => openRecords({ stateDir: dir2.path }),
  });
  const store = await openRecords({ stateDir: dir2.path });
  store.put('service', {
    container: 'web',
    health: 'http://127.0.0.1:8080',
    name: 'web',
    supervisor: 'docker',
  });
  store.close();
  try {
    await dkChecks.tick();
    const first = dkChecks.latest();
    expect(first?.services).toEqual([
      { ...sent('web', 'up', 'status running', START), image: 'web:1' },
      { check: 'health', detail: 'HTTP 200', service: 'web', since: START, state: 'up' },
    ]);
    await dkChecks.tick();
    expect(dkChecks.latest()).toBe(first);

    image = 'web:2';
    now += 60_000;
    await dkChecks.tick();
    expect(dkChecks.latest()).not.toBe(first);
    expect(dkChecks.latest()?.services?.[0]).toEqual({
      ...sent('web', 'up', 'status running', START),
      image: 'web:2',
    });

    image = undefined;
    await dkChecks.tick();
    expect(dkChecks.latest()?.services?.[0]).toEqual(sent('web', 'up', 'status running', START));
  } finally {
    dkChecks.close();
  }
});

test('health checks maintain independent since times and reset when health URL changes', async () => {
  await using dir = await tempStateDir();
  let status = 200;
  const server = Bun.serve({
    fetch: () => new Response('', { status }),
    hostname: '127.0.0.1',
    port: 0,
  });
  try {
    const c = await setup(dir);
    const health = `http://127.0.0.1:${String(server.port)}/healthz`;
    c.states.set('web.service', 'active');
    await c.elsewhere((store) => store.put('service', { ...WEB, health }));
    await c.checks.tick();

    c.advance(60_000);
    status = 503;
    await c.checks.tick();
    expect(c.checks.latest()).toEqual({
      services: [
        sent('web', 'up', 'ActiveState=active', START),
        { ...sent('web', 'unhealthy', 'HTTP 503', START + 60_000), check: 'health' },
      ],
    });

    c.advance(60_000);
    await c.elsewhere((store) => store.put('service', { ...WEB, health: `${health}?v=2` }));
    await c.checks.tick();
    expect(c.checks.latest()).toEqual({
      services: [
        sent('web', 'up', 'ActiveState=active', START),
        { ...sent('web', 'unhealthy', 'HTTP 503', START + 120_000), check: 'health' },
      ],
    });
    c.checks.close();
  } finally {
    await server.stop(true);
  }
});

test('recovers from store open/read failures with fresh since, warns once, skips mismatched row names, and ticks on interval', async () => {
  // Store read failure clears latest and resets since on recovery.
  await using dir1 = await tempStateDir();
  let failing = false;
  const c1 = await setup(dir1, {
    open: async () => {
      const store = await openRecords({ stateDir: join(dir1.path, 'state') });
      return {
        ...store,
        readRecords: () => {
          if (failing) {
            throw new Error('database is locked');
          }
          return store.readRecords();
        },
      };
    },
  });
  await c1.elsewhere((store) => store.put('service', WEB));
  await c1.checks.tick();
  expect(c1.checks.latest()).toEqual({
    services: [sent('web', 'stopped', 'ActiveState=inactive', START)],
  });
  c1.advance(60_000);
  failing = true;
  await c1.checks.tick();
  expect(c1.checks.latest()).toBeUndefined();
  c1.advance(60_000);
  failing = false;
  await c1.checks.tick();
  expect(c1.checks.latest()).toEqual({
    services: [sent('web', 'stopped', 'ActiveState=inactive', START + 120_000)],
  });
  c1.checks.close();

  // Open failure warns once then recovers; renamed row warns once and is skipped.
  await using dir2 = await tempStateDir();
  let attempts = 0;
  const c2 = await setup(dir2, {
    open: () => {
      attempts += 1;
      return attempts < 3
        ? Promise.reject(new Error('disk I/O error'))
        : openRecords({ stateDir: join(dir2.path, 'state') });
    },
  });
  await c2.checks.tick();
  await c2.checks.tick();
  expect(c2.checks.latest()).toBeUndefined();
  expect(c2.warnings).toHaveLength(1);
  expect(c2.warnings[0]).toContain('disk I/O error');
  await c2.checks.tick();
  expect(c2.checks.latest()).toEqual({ services: [] });

  await c2.elsewhere((store) => store.put('service', WEB));
  const db = new Database(join(dir2.path, 'state', 'records.sqlite'));
  db.run('INSERT INTO records (kind, name, body) VALUES (?, ?, ?)', [
    'service',
    'renamed',
    JSON.stringify(DB),
  ]);
  db.close();
  await c2.checks.tick();
  await c2.checks.tick();
  expect(c2.checks.latest()).toEqual({
    services: [sent('web', 'stopped', 'ActiveState=inactive', START)],
  });
  expect(c2.warnings.filter((w) => w.includes('"renamed"'))).toHaveLength(1);
  c2.checks.close();

  // Live interval loop ticks repeatedly and stops cleanly.
  await using dir3 = await tempStateDir();
  let ticks = 0;
  const loop = startServiceChecks({
    intervalMs: 10,
    log: { info: () => 0, warn: () => 0 },
    now: () => {
      ticks += 1;
      return START;
    },
    open: () => openRecords({ stateDir: join(dir3.path, 'state') }),
  });
  const deadline = Date.now() + 1000;
  // oxlint-disable-next-line no-unmodified-loop-condition -- loop increments ticks.
  while (ticks <= 1 && Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- wait for loop tick.
    await Bun.sleep(2);
  }
  await loop.stop();
  const count = ticks;
  await Bun.sleep(10);
  expect(count).toBeGreaterThan(1);
  expect(ticks).toBe(count);
  expect(loop.latest()).toEqual({ services: [] });
});
