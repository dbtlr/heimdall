import { afterEach, describe, expect, test } from 'bun:test';

import { MAX_CHECK_DETAIL_LENGTH } from '@heimdall/schema';
import type { ServiceRecord } from '@heimdall/schema';
import { httpGet } from '@heimdall/service';

import type { CommandResult } from '../subprocess.ts';
import { checkService, findSystemctl } from './services.ts';

const SYSTEMCTL = '/usr/bin/systemctl';
const UNREACHABLE_DOCKER = { host: 'tcp://127.0.0.1:1', kind: 'unsupported' } as const;
const WEB: ServiceRecord = { name: 'web', supervisor: 'systemd', unit: 'web.service' };
const WEB_USER: ServiceRecord = { name: 'web', supervisor: 'systemd-user', unit: 'web.service' };

const shown = (states: { active: string; load?: string; sub?: string }): CommandResult => ({
  exitCode: 0,
  kind: 'exited',
  stderr: '',
  stdout: `LoadState=${states.load ?? 'loaded'}\nActiveState=${states.active}\nSubState=${states.sub ?? 'running'}\n`,
});
const block = (active: string) => `LoadState=loaded\nActiveState=${active}\nSubState=running\n`;
const failed = (exitCode: number, stderr: string): CommandResult => ({
  exitCode,
  kind: 'exited',
  stderr,
  stdout: '',
});

const check = async (
  record: ServiceRecord,
  result: CommandResult | Error,
  options: { systemctl?: string | undefined } = {},
) => {
  const ran: string[][] = [];
  const outcomes = await checkService(record, {
    docker: { endpoint: UNREACHABLE_DOCKER },
    httpGet,
    run: (cmd) => {
      ran.push([...cmd]);
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
    },
    systemctl: 'systemctl' in options ? options.systemctl : SYSTEMCTL,
  });
  return { outcomes, ran };
};

describe('systemd and systemd-user Services', () => {
  test('maps active, oneshot exited, failed, reloading, and not-found states and passes exact systemctl args', async () => {
    const active = await check(WEB, shown({ active: 'active' }));
    expect(active.outcomes).toEqual([
      { check: 'supervisor', detail: 'ActiveState=active', state: 'up' },
    ]);
    expect(active.ran).toEqual([
      [
        SYSTEMCTL,
        'show',
        '--timestamp=us+utc',
        '--property=ActiveState,SubState,LoadState,NRestarts,ActiveEnterTimestamp,ActiveExitTimestamp,Result,ExecMainStatus',
        '--',
        'web.service',
      ],
    ]);

    expect((await check(WEB, shown({ active: 'active', sub: 'exited' }))).outcomes).toMatchObject([
      { state: 'up' },
    ]);
    await Promise.all(
      ['failed', 'reloading'].map(async (st) => {
        expect((await check(WEB, shown({ active: st, sub: 'dead' }))).outcomes).toEqual([
          { check: 'supervisor', detail: `ActiveState=${st}`, state: 'stopped' },
        ]);
      }),
    );
    expect(
      (await check(WEB, shown({ active: 'inactive', load: 'not-found', sub: 'dead' }))).outcomes,
    ).toEqual([{ check: 'supervisor', detail: 'LoadState=not-found', state: 'stopped' }]);

    const user = await check(WEB_USER, shown({ active: 'active' }));
    expect(user.outcomes).toMatchObject([{ state: 'up' }]);
    expect(user.ran[0]).toEqual([
      SYSTEMCTL,
      '--user',
      'show',
      '--timestamp=us+utc',
      '--property=ActiveState,SubState,LoadState,NRestarts,ActiveEnterTimestamp,ActiveExitTimestamp,Result,ExecMainStatus',
      '--',
      'web.service',
    ]);
  });

  test('extracts systemd stopFacts, handles empty exit/result, and drops stopFacts on non-UTC timestamps', async () => {
    const full = await check(WEB, {
      exitCode: 0,
      kind: 'exited',
      stderr: '',
      stdout: [
        'Result=exit-code',
        'NRestarts=2',
        'ExecMainStatus=3',
        'LoadState=loaded',
        'ActiveState=activating',
        'SubState=auto-restart',
        'ActiveEnterTimestamp=Sat 2026-10-24 02:30:09.433563 UTC',
        'ActiveExitTimestamp=Sat 2026-10-24 02:30:12.473979 UTC',
        '',
      ].join('\n'),
    });
    expect(full.outcomes).toEqual([
      {
        check: 'supervisor',
        detail: 'ActiveState=activating',
        state: 'stopped',
        stopFacts: {
          exitStatus: 3,
          restarts: 2,
          result: 'exit-code',
          running: false,
          startedAt: Date.parse('2026-10-24T02:30:09.433Z'),
          stoppedAt: Date.parse('2026-10-24T02:30:12.473Z'),
        },
      },
    ]);

    const emptyExit = await check(WEB, {
      exitCode: 0,
      kind: 'exited',
      stderr: '',
      stdout: [
        'Result=',
        'NRestarts=0',
        'ExecMainStatus=',
        'LoadState=loaded',
        'ActiveState=active',
        'SubState=running',
        'ActiveEnterTimestamp=Sat 2026-10-24 02:30:09.433563 UTC',
        'ActiveExitTimestamp=',
        '',
      ].join('\n'),
    });
    expect(emptyExit.outcomes[0]?.stopFacts).toMatchObject({ exitStatus: null, result: null });

    const nonUtc = await check(WEB, {
      exitCode: 0,
      kind: 'exited',
      stderr: '',
      stdout: [
        'NRestarts=0',
        'LoadState=loaded',
        'ActiveState=active',
        'SubState=running',
        'ActiveEnterTimestamp=Sat 2026-10-24 04:30:09 CEST',
        'ActiveExitTimestamp=',
        '',
      ].join('\n'),
    });
    expect(nonUtc.outcomes).toEqual([
      { check: 'supervisor', detail: 'ActiveState=active', state: 'up' },
    ]);
  });

  test('reports unknown on systemd/bus/timeout/spawn/missing/malformed output errors and caps detail length', async () => {
    await Promise.all(
      (
        [
          [
            failed(
              1,
              'System has not been booted with systemd as init system (PID 1). Cannot operate.',
            ),
            'systemd not running',
          ],
          [failed(4, 'Access denied'), 'systemctl exited 4'],
          [
            failed(1, 'Failed to get properties: Access denied for unit dbus@.service'),
            'systemctl exited 1',
          ],
          [{ kind: 'timed out' } as CommandResult, 'systemctl timed out'],
          [
            {
              exitCode: 0,
              kind: 'exited',
              stderr: '',
              stdout: 'LoadState=loaded\nActiveState=active\n',
            },
            'unexpected systemctl output',
          ],
          [
            {
              exitCode: 0,
              kind: 'exited',
              stderr: '',
              stdout: `${block('failed')}\n${block('active')}`,
            },
            'systemctl answered for more than one unit',
          ],
          [
            { exitCode: 0, kind: 'exited', stderr: '', stdout: '' },
            'systemctl answered for no unit',
          ],
          [new Error('ENOENT'), 'systemctl could not run'],
        ] as const
      ).map(async ([input, detail]) => {
        expect((await check(WEB, input)).outcomes).toEqual([
          { check: 'supervisor', detail, state: 'unknown' },
        ]);
      }),
    );

    const noBin = await check(WEB, shown({ active: 'active' }), { systemctl: undefined });
    expect(noBin.outcomes).toEqual([
      { check: 'supervisor', detail: 'systemctl not found', state: 'unknown' },
    ]);
    expect(noBin.ran).toEqual([]);

    await Promise.all(
      [
        'Failed to connect to bus: No medium found',
        'Failed to connect to user scope bus via local transport: No such file or directory',
        'Failed to get D-Bus connection: No such file or directory',
      ].map(async (stderr) => {
        expect((await check(WEB_USER, failed(1, stderr))).outcomes).toEqual([
          { check: 'supervisor', detail: 'bus unavailable', state: 'unknown' },
        ]);
      }),
    );

    const longDetail = (await check(WEB, shown({ active: 'x'.repeat(500) }))).outcomes;
    expect(longDetail).toMatchObject([{ state: 'stopped' }]);
    expect(longDetail[0]?.detail).toHaveLength(MAX_CHECK_DETAIL_LENGTH);
    expect(longDetail[0]?.detail.startsWith('ActiveState=xxx')).toBe(true);
  });
});

describe('none, docker, and findSystemctl', () => {
  test('none is unchecked, docker uses HTTP endpoint without spawning, sanitizes details, and findSystemctl picks first existing', async () => {
    const noneRes = await check({ name: 'web', supervisor: 'none' }, shown({ active: 'failed' }));
    expect(noneRes.outcomes).toEqual([
      { check: 'supervisor', detail: 'none is not checked', state: 'unchecked' },
    ]);
    expect(noneRes.ran).toEqual([]);

    const dockerRan: string[][] = [];
    const dockerOut = await checkService(
      { container: 'web', name: 'web', supervisor: 'docker' },
      {
        docker: { endpoint: UNREACHABLE_DOCKER },
        httpGet,
        run: (cmd) => {
          dockerRan.push([...cmd]);
          return Promise.reject(new Error('no command expected'));
        },
        systemctl: SYSTEMCTL,
      },
    );
    expect(dockerOut).toEqual([
      { check: 'supervisor', detail: 'DOCKER_HOST is not a unix socket', state: 'unknown' },
    ]);
    expect(dockerRan).toEqual([]);

    const status = `ex\u0007ited${'x'.repeat(500)}`;
    const sanitized = await checkService(
      { container: 'web', name: 'web', supervisor: 'docker' },
      {
        docker: { endpoint: { kind: 'unix', path: '/run/user/1/docker.sock' } },
        httpGet: () =>
          Promise.resolve({
            body: JSON.stringify({ Name: '/web', State: { Running: false, Status: status } }),
            kind: 'response',
            status: 200,
            truncated: false,
          }),
        run: () => Promise.reject(new Error('no command expected')),
        systemctl: undefined,
      },
    );
    expect(sanitized).toEqual([
      {
        check: 'supervisor',
        detail: `status exited${'x'.repeat(MAX_CHECK_DETAIL_LENGTH - 'status exited'.length)}`,
        state: 'stopped',
      },
    ]);

    expect(await findSystemctl((path) => Promise.resolve(path === '/bin/systemctl'))).toBe(
      '/bin/systemctl',
    );
    expect(await findSystemctl(() => Promise.resolve(false))).toBeUndefined();
  });
});

describe('a Service with a health URL', () => {
  const servers: { stop: (force: boolean) => unknown }[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) {
      void server.stop(true);
    }
  });
  const serve = (handler: () => Response | Promise<Response>) => {
    const server = Bun.serve({ fetch: handler, hostname: '127.0.0.1', port: 0 });
    servers.push(server);
    return `http://127.0.0.1:${String(server.port)}/healthz`;
  };

  test('checks health concurrently beside systemd/docker supervisors, and alone under none', async () => {
    const unhealthy = serve(() => new Response('down', { status: 503 }));
    expect(
      (await check({ ...WEB, health: unhealthy }, shown({ active: 'active' }))).outcomes,
    ).toEqual([
      { check: 'supervisor', detail: 'ActiveState=active', state: 'up' },
      { check: 'health', detail: 'HTTP 503', state: 'unhealthy' },
    ]);

    // Concurrency proof: both sides wait on each other's latch.
    const requested = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<void>();
    const concurrent = serve(async () => {
      requested.resolve();
      await asked.promise;
      return new Response('ok');
    });
    const both = await checkService(
      { ...WEB, health: concurrent },
      {
        httpGet,
        run: async () => {
          asked.resolve();
          await requested.promise;
          return shown({ active: 'active' });
        },
        systemctl: SYSTEMCTL,
      },
    );
    expect(both.map(({ state }) => state)).toEqual(['up', 'up']);

    const ok = serve(() => new Response('ok'));
    expect(
      (
        await check(
          { container: 'web', health: ok, name: 'web', supervisor: 'docker' },
          shown({ active: 'failed' }),
        )
      ).outcomes,
    ).toEqual([
      { check: 'supervisor', detail: 'DOCKER_HOST is not a unix socket', state: 'unknown' },
      { check: 'health', detail: 'HTTP 200', state: 'up' },
    ]);

    const noneHealth = await check(
      { health: ok, name: 'web', supervisor: 'none' },
      shown({ active: 'failed' }),
    );
    expect(noneHealth.outcomes).toEqual([{ check: 'health', detail: 'HTTP 200', state: 'up' }]);
    expect(noneHealth.ran).toEqual([]);
  });
});
