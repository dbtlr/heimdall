import { afterEach, describe, expect, test } from 'bun:test';

import { httpGet } from '@heimdall/service';
import type { HttpGet, HttpGetResult } from '@heimdall/service';

import { checkHealth } from './health.ts';

const stoppers: (() => unknown)[] = [];
afterEach(() => {
  for (const stop of stoppers.splice(0)) {
    void stop();
  }
});

const serve = (handler: (request: Request) => Response | Promise<Response>) => {
  const seen: string[] = [];
  const server = Bun.serve({
    fetch: (request) => {
      seen.push(new URL(request.url).pathname);
      return handler(request);
    },
    hostname: '127.0.0.1',
    port: 0,
  });
  stoppers.push(() => server.stop(true));
  return { seen, url: `http://127.0.0.1:${String(server.port)}` };
};

const answering = (result: HttpGetResult) => {
  const asked: Parameters<HttpGet>[] = [];
  const get: HttpGet = (target, options) => {
    asked.push([target, options]);
    return Promise.resolve(result);
  };
  return { asked, get };
};

const response = (status: number): HttpGetResult => ({
  body: '',
  kind: 'response',
  status,
  truncated: true,
});

describe('checkHealth', () => {
  test('requests path/query over IPv4 or IPv6 loopback with zero body cap, 5s timeout, and status thresholds', async () => {
    const { seen, url } = serve(() => new Response('ok'));
    expect(await checkHealth(`${url}/healthz?deep=1`, { get: httpGet })).toEqual({
      check: 'health',
      detail: 'HTTP 200',
      state: 'up',
    });
    expect(seen).toEqual(['/healthz']);

    const ipv6 = answering(response(200));
    await checkHealth('http://[::1]:8080/healthz?x=1', { get: ipv6.get });
    expect(ipv6.asked[0]?.[0]).toEqual({ host: '::1', path: '/healthz?x=1', port: 8080 });
    expect(ipv6.asked[0]?.[1]).toEqual({ maxBodyBytes: 0, timeoutMs: 5000 });

    await Promise.all(
      (
        [
          [199, 'unhealthy'],
          [399, 'up'],
          [400, 'unhealthy'],
        ] as const
      ).map(async ([status, state]) => {
        expect(
          await checkHealth('http://127.0.0.1:8080/', { get: answering(response(status)).get }),
        ).toEqual({ check: 'health', detail: `HTTP ${String(status)}`, state });
      }),
    );
  });

  test('marks timeouts, connection refused, connection resets, and non-HTTP answers as unhealthy', async () => {
    const slow = serve(() => Promise.withResolvers<Response>().promise);
    expect(await checkHealth(`${slow.url}/`, { get: httpGet, timeoutMs: 80 })).toEqual({
      check: 'health',
      detail: 'timed out after 0.08 s',
      state: 'unhealthy',
    });

    const closed = Bun.serve({ fetch: () => new Response(''), hostname: '127.0.0.1', port: 0 });
    const port = closed.port ?? 0;
    await closed.stop(true);
    expect(await checkHealth(`http://127.0.0.1:${String(port)}/`, { get: httpGet })).toEqual({
      check: 'health',
      detail: 'connection refused',
      state: 'unhealthy',
    });

    const reset = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: {
        data: () => undefined,
        open: (socket) => {
          socket.terminate();
        },
      },
    });
    stoppers.push(() => reset.stop(true));
    expect(await checkHealth(`http://127.0.0.1:${String(reset.port)}/`, { get: httpGet })).toEqual({
      check: 'health',
      detail: 'connection reset',
      state: 'unhealthy',
    });

    const nonHttp = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: {
        data: () => undefined,
        open: (socket) => {
          socket.end('not http\r\n\r\n');
        },
      },
    });
    stoppers.push(() => nonHttp.stop(true));
    expect(
      await checkHealth(`http://127.0.0.1:${String(nonHttp.port)}/`, { get: httpGet }),
    ).toEqual({ check: 'health', detail: 'invalid response', state: 'unhealthy' });
  });

  test('marks local Collector errors as unknown and strips control characters from details', async () => {
    expect(
      await checkHealth('http://127.0.0.1:8080/', {
        get: answering({
          kind: 'failed',
          message: 'EMFILE: too many open files',
          reason: 'error',
        }).get,
      }),
    ).toEqual({
      check: 'health',
      detail: 'could not request: EMFILE: too many open files',
      state: 'unknown',
    });

    expect(
      (
        await checkHealth('http://127.0.0.1:8080/', {
          get: answering({ kind: 'failed', message: 'bad\0 \u001B[31mname', reason: 'error' }).get,
        })
      ).detail,
    ).toBe('could not request: bad [31mname');
  });
});
