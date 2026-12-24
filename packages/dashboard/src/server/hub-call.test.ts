import { afterEach, expect, test } from 'bun:test';

import { runWithProxy } from '@heimdall/service/testing';

const stoppers: (() => unknown)[] = [];

afterEach(async () => {
  await Promise.all(stoppers.splice(0).map((stop) => stop()));
});

const serve = (answer: (request: Request) => Promise<Response> | Response) => {
  const server = Bun.serve({ fetch: answer, hostname: '127.0.0.1', port: 0 });
  stoppers.push(() => server.stop(true));
  return server.url;
};

test('a caller’s token goes straight to the Hub, whatever proxy the environment names', async () => {
  const proxied: string[] = [];
  const proxy = serve((request) => {
    proxied.push(request.url);
    return Response.json({ from: 'proxy' });
  });
  const hub = serve((request) =>
    Response.json({ from: 'hub', sent: request.headers.get('authorization') }),
  );

  const printed = await runWithProxy({
    proxy: proxy.href,
    script: `
      const { hubCaller } = await import(${JSON.stringify(`${import.meta.dir}/hub-call.ts`)});
      const callHub = hubCaller({
        hub: () => Promise.resolve(new URL(${JSON.stringify(hub.href)})),
        onError: console.error,
      });
      const answer = await callHub({ authorization: 'Bearer token', method: 'GET', path: '/self' });
      console.log(JSON.stringify(answer));
    `,
    variable: 'http_proxy',
  });

  expect(proxied).toEqual([]);
  expect(JSON.parse(printed)).toEqual({
    body: { from: 'hub', sent: 'Bearer token' },
    retryAfter: null,
    status: 200,
  });
});
