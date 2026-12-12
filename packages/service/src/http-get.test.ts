import { afterEach, describe, expect, test } from 'bun:test';

import { httpGet } from './http-get.ts';
import { runWithProxy } from './testing.ts';

const stoppers: (() => unknown)[] = [];

afterEach(() => {
  for (const stop of stoppers.splice(0)) {
    void stop();
  }
});

const serve = (handler: (request: Request) => Response | Promise<Response>) => {
  const server = Bun.serve({ fetch: handler, hostname: '127.0.0.1', port: 0 });
  stoppers.push(() => server.stop(true));
  return { host: '127.0.0.1', port: server.port ?? 0 };
};

const listen = (
  onConnect: (socket: {
    end: (data?: string) => unknown;
    terminate: () => void;
    write: (data: string) => unknown;
  }) => void,
) => {
  const listener = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: { data: () => undefined, open: onConnect },
  });
  stoppers.push(() => listener.stop(true));
  return { host: '127.0.0.1', port: listener.port };
};

const OPTIONS = { maxBodyBytes: 1024, timeoutMs: 2000 };

const endless = () => {
  const state = { cancelled: false };
  const body = new ReadableStream({
    cancel: () => {
      state.cancelled = true;
    },
    pull: async (controller) => {
      await Bun.sleep(5);
      controller.enqueue(new TextEncoder().encode('x'.repeat(1024)));
    },
  });
  return { body, state };
};

describe('httpGet', () => {
  test('reads 200, non-2xx, unfollowed redirects, and unix sockets', async () => {
    const ok = serve((request) => new Response(`hello ${new URL(request.url).pathname}`));
    expect(await httpGet({ ...ok, path: '/hi?a=1' }, OPTIONS)).toEqual({
      body: 'hello /hi',
      kind: 'response',
      status: 200,
      truncated: false,
    });

    const err = serve(() => new Response('no', { status: 503 }));
    expect(await httpGet({ ...err, path: '/' }, OPTIONS)).toMatchObject({
      kind: 'response',
      status: 503,
    });

    const elsewhere = serve(() => new Response('elsewhere'));
    const redir = serve(
      () =>
        new Response(null, {
          headers: { location: `http://${elsewhere.host}:${String(elsewhere.port)}/away` },
          status: 302,
        }),
    );
    expect(await httpGet({ ...redir, path: '/' }, OPTIONS)).toMatchObject({
      kind: 'response',
      status: 302,
    });

    const socketPath = `/tmp/heimdall-http-get-${String(process.pid)}-${String(Date.now())}.sock`;
    const unixServer = Bun.serve({ fetch: () => new Response('over a socket'), unix: socketPath });
    stoppers.push(() => unixServer.stop(true));
    expect(await httpGet({ path: '/v1/x', socketPath }, OPTIONS)).toMatchObject({
      body: 'over a socket',
      kind: 'response',
      status: 200,
    });
  });

  test('enforces zero and positive body caps on endless streams and closes the connection', async () => {
    const zero = endless();
    const zeroTarget = serve(() => new Response(zero.body));
    expect(await httpGet({ ...zeroTarget, path: '/' }, { ...OPTIONS, maxBodyBytes: 0 })).toEqual({
      body: '',
      kind: 'response',
      status: 200,
      truncated: true,
    });

    const capped = endless();
    const cappedTarget = serve(() => new Response(capped.body));
    const result = await httpGet({ ...cappedTarget, path: '/' }, { ...OPTIONS, maxBodyBytes: 100 });
    expect(result).toMatchObject({ kind: 'response', status: 200, truncated: true });
    expect(result.kind === 'response' && result.body.length).toBe(100);

    await Bun.sleep(50);
    expect(zero.state.cancelled).toBe(true);
    expect(capped.state.cancelled).toBe(true);
  });

  test('times out when the handler hangs or an endless body stalls', async () => {
    const hung = serve(() => Promise.withResolvers<Response>().promise);
    const { body } = endless();
    const slow = serve(() => new Response(body));
    const started = performance.now();

    const [r1, r2] = await Promise.all([
      httpGet({ ...hung, path: '/' }, { ...OPTIONS, timeoutMs: 100 }),
      httpGet({ ...slow, path: '/' }, { maxBodyBytes: 10_000_000, timeoutMs: 120 }),
    ]);

    expect(r1).toMatchObject({ kind: 'failed', reason: 'timeout' });
    expect(r2).toMatchObject({ kind: 'failed', reason: 'timeout' });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test('classifies refused ports, missing sockets, and local request errors', async () => {
    const server = Bun.serve({ fetch: () => new Response(''), hostname: '127.0.0.1', port: 0 });
    const port = server.port ?? 0;
    await server.stop(true);

    expect(await httpGet({ host: '127.0.0.1', path: '/', port }, OPTIONS)).toMatchObject({
      kind: 'failed',
      reason: 'refused',
    });
    expect(
      await httpGet({ path: '/', socketPath: '/tmp/heimdall-no-such.sock' }, OPTIONS),
    ).toMatchObject({ kind: 'failed', reason: 'refused' });
    expect(await httpGet({ host: '127.0.0.1', path: '/', port: 70_000 }, OPTIONS)).toMatchObject({
      kind: 'failed',
      reason: 'error',
    });
  });

  test('classifies connection resets and invalid HTTP responses', async () => {
    const resetEarly = listen((socket) => {
      socket.terminate();
    });
    const resetMid = listen((socket) => {
      socket.write('HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\nshort');
      socket.end();
    });
    const garbage = listen((socket) => {
      socket.end('this is not http\r\n\r\n');
    });
    const switching = listen((socket) => {
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n',
      );
    });

    expect(await httpGet({ ...resetEarly, path: '/' }, OPTIONS)).toMatchObject({
      kind: 'failed',
      reason: 'reset',
    });
    expect(await httpGet({ ...resetMid, path: '/' }, OPTIONS)).toMatchObject({
      kind: 'failed',
      reason: 'reset',
    });
    expect(await httpGet({ ...garbage, path: '/' }, OPTIONS)).toMatchObject({
      kind: 'failed',
      reason: 'invalid response',
    });
    expect(await httpGet({ ...switching, path: '/' }, OPTIONS)).toMatchObject({
      kind: 'failed',
      reason: 'invalid response',
    });
  });

  test('ignores HTTP_PROXY and http_proxy so requests reach the target directly', async () => {
    const proxied: string[] = [];
    const proxy = serve((request) => {
      proxied.push(request.url);
      return new Response('from the proxy');
    });
    const target = serve(() => new Response('from the target'));

    await Promise.all(
      (['HTTP_PROXY', 'http_proxy'] as const).map(async (variable) => {
        const printed = await runWithProxy({
          proxy: `http://user:secret@${proxy.host}:${String(proxy.port)}`,
          script: `
            const { httpGet } = await import(${JSON.stringify(`${import.meta.dir}/http-get.ts`)});
            const result = await httpGet(
              { host: '127.0.0.1', path: '/', port: ${String(target.port)} },
              { maxBodyBytes: 100, timeoutMs: 2000 },
            );
            console.log(JSON.stringify(result));
          `,
          variable,
        });
        expect(JSON.parse(printed)).toMatchObject({ body: 'from the target', status: 200 });
      }),
    );
    expect(proxied).toEqual([]);
  });
});
