import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import type { ServiceCheckState } from '@heimdall/schema';
import { httpGet } from '@heimdall/service';
import type { HttpGet, HttpGetResult } from '@heimdall/service';

import { tempStateDir } from '../testing/fixtures.ts';
import { checkContainer, dockerEndpoint } from './docker.ts';

type Answer = {
  body?: unknown;
  delayMs?: number;
  raw?: string;
  respond?: () => Response;
  status?: number;
};

const stoppers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(stoppers.splice(0).map((stop) => stop()));
});

const fakeEngine = async (answers: Record<string, Answer>) => {
  const dir = await tempStateDir();
  const unix = join(dir.path, 'docker.sock');
  const requested: string[] = [];
  const server = Bun.serve({
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      requested.push(`${request.method} ${pathname}`);
      const answer = answers[pathname];
      if (answer === undefined) {
        return Response.json({ message: 'No such container' }, { status: 404 });
      }
      if (answer.delayMs !== undefined) {
        await Bun.sleep(answer.delayMs);
      }
      if (answer.respond !== undefined) {
        return answer.respond();
      }
      return new Response(answer.raw ?? JSON.stringify(answer.body), {
        headers: { 'content-type': 'application/json' },
        status: answer.status ?? 200,
      });
    },
    unix,
  });
  stoppers.push(async () => {
    await server.stop(true);
    await dir[Symbol.asyncDispose]();
  });
  return { requested, socket: unix };
};

const engineAt = (path: string) => ({ endpoint: { kind: 'unix', path } as const, get: httpGet });
const inspected = (state: Record<string, unknown>, name = 'web') => ({
  Id: 'abc123',
  Name: `/${name}`,
  State: { Error: '', ExitCode: 0, ...state },
});

describe('checkContainer states and images', () => {
  test('maps running, exited, dead, paused, restarting, created, missing Status, and ignores healthcheck', async () => {
    const cases: [string, Record<string, unknown>, { detail: string; state: ServiceCheckState }][] =
      [
        [
          'running',
          { Paused: false, Restarting: false, Running: true, Status: 'running' },
          { detail: 'status running', state: 'up' },
        ],
        [
          'exited',
          { ExitCode: 137, Running: false, Status: 'exited' },
          { detail: 'status exited, exit code 137', state: 'stopped' },
        ],
        [
          'dead',
          { ExitCode: 2, Running: false, Status: 'dead' },
          { detail: 'status dead, exit code 2', state: 'stopped' },
        ],
        [
          'paused',
          { ExitCode: 1, Running: true, Status: 'paused' },
          { detail: 'status paused', state: 'stopped' },
        ],
        [
          'restarting',
          { ExitCode: 1, Running: true, Status: 'restarting' },
          { detail: 'status restarting', state: 'stopped' },
        ],
        [
          'unhealthy-running',
          { Health: { Status: 'unhealthy' }, Running: true, Status: 'running' },
          { detail: 'status running', state: 'up' },
        ],
        [
          'not-running-override',
          { Running: false, Status: 'running' },
          { detail: 'status running', state: 'stopped' },
        ],
        ['no-status-up', { Running: true }, { detail: 'status running', state: 'up' }],
        ['no-status-down', { Running: false }, { detail: 'status not running', state: 'stopped' }],
        [
          'created',
          { ExitCode: 3, Running: false, Status: 'created' },
          { detail: 'status created', state: 'stopped' },
        ],
      ];
    const answers = Object.fromEntries(
      cases.map(([name, state]) => [`/containers/${name}/json`, { body: inspected(state, name) }]),
    );
    const { socket } = await fakeEngine(answers);

    await Promise.all(
      cases.map(async ([name, , expected]) => {
        expect(await checkContainer(name, engineAt(socket))).toEqual(expected);
      }),
    );
  });

  test('carries Config.Image on running/stopped and omits absent or unusable images', async () => {
    const { requested, socket } = await fakeEngine({
      '/containers/badimg/json': {
        body: {
          ...inspected({ Running: true, Status: 'running' }, 'badimg'),
          Config: { Image: 'web:1\n' },
        },
      },
      '/containers/noimg/json': {
        body: { ...inspected({ Running: true, Status: 'running' }, 'noimg'), Config: undefined },
      },
      '/containers/stopped/json': {
        body: {
          ...inspected({ Running: false, Status: 'exited' }, 'stopped'),
          Config: { Image: 'ghcr.io/example/web:1.2.3' },
          Image: 'sha256:resolved',
        },
      },
      '/containers/up/json': {
        body: {
          ...inspected({ Running: true, Status: 'running' }, 'up'),
          Config: { Image: 'ghcr.io/example/web:1.2.3' },
          Image: 'sha256:resolved',
        },
      },
    });

    expect(await checkContainer('up', engineAt(socket))).toMatchObject({
      image: 'ghcr.io/example/web:1.2.3',
      state: 'up',
    });
    expect(await checkContainer('stopped', engineAt(socket))).toMatchObject({
      image: 'ghcr.io/example/web:1.2.3',
      state: 'stopped',
    });
    expect(await checkContainer('noimg', engineAt(socket))).toEqual({
      detail: 'status running',
      state: 'up',
    });
    expect(await checkContainer('badimg', engineAt(socket))).toEqual({
      detail: 'status running',
      state: 'up',
    });
    expect(requested[0]).toBe('GET /containers/up/json');
  });

  test('URL-encodes container names and refuses . and .. without requesting the Engine', async () => {
    const { requested, socket } = await fakeEngine({
      '/containers/a%20b%2Fc/json': {
        body: inspected({ Running: true, Status: 'running' }, 'a b/c'),
      },
    });

    expect(await checkContainer('a b/c', engineAt(socket))).toMatchObject({ state: 'up' });
    await Promise.all(
      ['.', '..'].map(async (bad) => {
        expect(await checkContainer(bad, engineAt(socket))).toEqual({
          detail: 'not a container name',
          state: 'unknown',
        });
      }),
    );
    expect(requested).toEqual(['GET /containers/a%20b%2Fc/json']);
  });
});

describe('checkContainer errors, status codes, identity, and size limits', () => {
  test('treats non-200 responses, unfollowed redirects, bad JSON, malformed State, timeouts, and unsupported endpoints as unknown', async () => {
    let hits = 0;
    const elsewhere = Bun.serve({
      fetch: () => {
        hits += 1;
        return Response.json(inspected({ Running: true, Status: 'running' }));
      },
      port: 0,
    });
    try {
      const { socket } = await fakeEngine({
        '/containers/badjson/json': { raw: '<html>proxy</html>' },
        '/containers/badrun/json': { body: { State: { Running: 'yes', Status: 'running' } } },
        '/containers/c201/json': {
          body: inspected({ Running: true, Status: 'running' }, 'c201'),
          status: 201,
        },
        '/containers/c500/json': { body: { message: 'boom' }, status: 500 },
        '/containers/nostate/json': { body: {} },
        '/containers/redir/json': {
          respond: () =>
            new Response(null, {
              headers: { location: `http://127.0.0.1:${String(elsewhere.port)}/` },
              status: 302,
            }),
        },
        '/containers/slow/json': {
          body: inspected({ Running: true, Status: 'running' }, 'slow'),
          delayMs: 300,
        },
      });

      expect(await checkContainer('c500', engineAt(socket))).toEqual({
        detail: 'Docker answered 500',
        state: 'unknown',
      });
      expect(await checkContainer('c201', engineAt(socket))).toEqual({
        detail: 'Docker answered 201',
        state: 'unknown',
      });
      expect(await checkContainer('redir', engineAt(socket))).toEqual({
        detail: 'Docker answered 302',
        state: 'unknown',
      });
      expect(hits).toBe(0);
      await Promise.all(
        ['badjson', 'nostate', 'badrun'].map(async (name) => {
          expect(await checkContainer(name, engineAt(socket))).toEqual({
            detail: 'unexpected Docker answer',
            state: 'unknown',
          });
        }),
      );
      expect(await checkContainer('slow', { ...engineAt(socket), timeoutMs: 40 })).toEqual({
        detail: 'Docker timed out',
        state: 'unknown',
      });
      expect(
        await checkContainer('web', {
          endpoint: { host: 'tcp://10.0.0.1:2375', kind: 'unsupported' },
          get: httpGet,
        }),
      ).toEqual({ detail: 'DOCKER_HOST is not a unix socket', state: 'unknown' });
    } finally {
      await elsewhere.stop(true);
    }
  });

  test('distinguishes Docker/Podman no-such-container 404s from non-Engine 404s', async () => {
    const { socket } = await fakeEngine({
      '/containers/docker/json': { body: { message: 'No such container: docker' }, status: 404 },
      '/containers/nonjson/json': { raw: 'page not found', status: 404 },
      '/containers/nontext/json': {
        raw: JSON.stringify({ message: ['no such container'] }),
        status: 404,
      },
      '/containers/otherjson/json': {
        raw: JSON.stringify({ message: 'page not found' }),
        status: 404,
      },
      '/containers/podman/json': {
        body: {
          cause: 'no such container',
          message: 'no container with name or ID "podman" found: no such container',
          response: 404,
        },
        status: 404,
      },
    });

    await Promise.all([
      ...['docker', 'podman'].map(async (name) => {
        expect(await checkContainer(name, engineAt(socket))).toEqual({
          detail: 'no such container',
          state: 'stopped',
        });
      }),
      ...['nonjson', 'otherjson', 'nontext'].map(async (name) => {
        expect(await checkContainer(name, engineAt(socket))).toEqual({
          detail: 'Docker answered 404',
          state: 'unknown',
        });
      }),
    ]);
  });

  test('verifies container Name or 12-64 hex ID prefix to avoid Moby prefix collisions', async () => {
    const HEX = 'cafebabe1234';
    const { socket } = await fakeEngine({
      [`/containers/${HEX}/json`]: {
        body: {
          ...inspected({ Running: true, Status: 'running' }, 'web'),
          Id: `${HEX}${'0'.repeat(52)}`,
        },
      },
      '/containers/cafe/json': {
        body: { ...inspected({ Running: true, Status: 'running' }, 'other'), Id: 'cafe00112233' },
      },
      '/containers/cafebabe123g/json': {
        body: { ...inspected({ Running: true, Status: 'running' }, 'web'), Id: 'cafebabe123g00' },
      },
      '/containers/deadbeef1234/json': {
        body: { ...inspected({ Running: true, Status: 'running' }, 'web'), Id: '000000000000abcd' },
      },
      '/containers/neither/json': { body: { State: { Running: true, Status: 'running' } } },
      '/containers/noslash/json': {
        body: { Id: 'abc123', Name: 'noslash', State: { Running: true, Status: 'running' } },
      },
    });

    expect(await checkContainer(HEX, engineAt(socket))).toMatchObject({ state: 'up' });
    await Promise.all(
      ['cafe', 'deadbeef1234', 'cafebabe123g', 'noslash'].map(async (name) => {
        expect(await checkContainer(name, engineAt(socket))).toEqual({
          detail: 'no such container',
          state: 'stopped',
        });
      }),
    );
    expect(await checkContainer('neither', engineAt(socket))).toEqual({
      detail: 'unexpected Docker answer',
      state: 'unknown',
    });
  });

  test('enforces the 1 MiB response size cap and maps transport failures', async () => {
    const MIB = 1024 * 1024;
    const { socket } = await fakeEngine({
      '/containers/big/json': {
        respond: () =>
          Response.json({ ...inspected({ Running: true }, 'big'), Pad: 'x'.repeat(2 * MIB) }),
      },
      '/containers/fit/json': {
        body: {
          ...inspected({ Running: true, Status: 'running' }, 'fit'),
          Pad: 'x'.repeat(MIB - 1024),
        },
      },
    });

    expect(await checkContainer('big', engineAt(socket))).toEqual({
      detail: 'Docker answer too large',
      state: 'unknown',
    });
    expect(await checkContainer('fit', engineAt(socket))).toMatchObject({ state: 'up' });

    await Promise.all(
      (
        [
          [{ kind: 'failed', message: 'x', reason: 'timeout' }, 'Docker timed out'],
          [{ kind: 'failed', message: 'x', reason: 'refused' }, 'Docker socket unreachable'],
          [{ kind: 'failed', message: 'x', reason: 'reset' }, 'Docker connection reset'],
          [
            { kind: 'failed', message: 'x', reason: 'invalid response' },
            'unexpected Docker answer',
          ],
          [
            { kind: 'failed', message: 'EACCES: permission denied', reason: 'error' },
            'could not request Docker: EACCES: permission denied',
          ],
        ] as [HttpGetResult, string][]
      ).map(async ([result, detail]) => {
        const get: HttpGet = () => Promise.resolve(result);
        expect(
          await checkContainer('web', {
            endpoint: { kind: 'unix', path: '/run/user/1/docker.sock' },
            get,
          }),
        ).toEqual({ detail, state: 'unknown' });
      }),
    );
  });
});

describe('dockerEndpoint resolution', () => {
  const keep = { host: process.env.DOCKER_HOST, runtime: process.env.XDG_RUNTIME_DIR };
  afterEach(() => {
    for (const [key, value] of [
      ['DOCKER_HOST', keep.host],
      ['XDG_RUNTIME_DIR', keep.runtime],
    ] as const) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  test('prefers unix DOCKER_HOST, falls back to XDG_RUNTIME_DIR or /run/user/<uid>, and rejects non-unix DOCKER_HOST', () => {
    expect(
      dockerEndpoint({ env: { DOCKER_HOST: 'unix:///run/user/1001/docker.sock' }, uid: 5 }),
    ).toEqual({ kind: 'unix', path: '/run/user/1001/docker.sock' });
    expect(
      dockerEndpoint({
        env: { DOCKER_HOST: 'unix:///x.sock', XDG_RUNTIME_DIR: '/run/user/7' },
        uid: 5,
      }),
    ).toEqual({ kind: 'unix', path: '/x.sock' });
    for (const host of [
      'tcp://127.0.0.1:2375',
      'unix://relative.sock',
      'unix:///a.sock\nfoo',
      'xunix:///a',
    ]) {
      expect(dockerEndpoint({ env: { DOCKER_HOST: host }, uid: 5 })).toEqual({
        host,
        kind: 'unsupported',
      });
    }
    expect(dockerEndpoint({ env: { XDG_RUNTIME_DIR: '/run/user/7' }, uid: 5 })).toEqual({
      kind: 'unix',
      path: '/run/user/7/docker.sock',
    });
    expect(
      dockerEndpoint({ env: { DOCKER_HOST: '', XDG_RUNTIME_DIR: '/run/user/7' }, uid: 5 }),
    ).toEqual({ kind: 'unix', path: '/run/user/7/docker.sock' });
    expect(dockerEndpoint({ env: {}, uid: 1001 })).toEqual({
      kind: 'unix',
      path: '/run/user/1001/docker.sock',
    });
    expect(dockerEndpoint({ env: { XDG_RUNTIME_DIR: 'run' }, uid: 1001 })).toEqual({
      kind: 'unix',
      path: '/run/user/1001/docker.sock',
    });

    delete process.env.DOCKER_HOST;
    delete process.env.XDG_RUNTIME_DIR;
    expect(dockerEndpoint()).toEqual({
      kind: 'unix',
      path: `/run/user/${String(process.getuid?.())}/docker.sock`,
    });
    process.env.DOCKER_HOST = 'unix:///here.sock';
    expect(dockerEndpoint()).toEqual({ kind: 'unix', path: '/here.sock' });
    delete process.env.DOCKER_HOST;
    process.env.XDG_RUNTIME_DIR = '/run/there';
    expect(dockerEndpoint()).toEqual({ kind: 'unix', path: '/run/there/docker.sock' });
  });
});
