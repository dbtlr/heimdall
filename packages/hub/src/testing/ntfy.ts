import type { DeliveryChannel } from '../delivery-config.ts';

type Received = { authorization: string | null; body: unknown; path: string };

// A stand-in ntfy server that records each publish and answers `status`, or
// redirects elsewhere when `status` is 301. It answers once `held` resolves.
export const stubNtfy = (status = 200, held: Promise<unknown> = Promise.resolve()) => {
  const received: Received[] = [];
  const server = Bun.serve({
    fetch: async (request) => {
      received.push({
        authorization: request.headers.get('authorization'),
        body: request.method === 'POST' ? await request.json() : undefined,
        path: new URL(request.url).pathname,
      });
      await held;
      return status === 301
        ? Response.redirect('/elsewhere', 301)
        : Response.json({ id: 'x' }, { status });
    },
    hostname: '127.0.0.1',
    port: 0,
  });
  return { received, server, [Symbol.dispose]: () => void server.stop(true) };
};

// The topic of every channel `channelTo` makes, which nothing may show.
export const TOPIC = 'heimdall-x7Qp';

export const channelTo = (server: { url: URL }, token?: string): DeliveryChannel => ({
  token,
  topic: TOPIC,
  url: server.url,
});

// The `[delivery]` section for a channel to `server`, as hub.toml has it.
export const deliverySectionTo = (server: { url: URL }, token?: string) => ({
  dashboard: 'https://dashboard.example/',
  ...(token === undefined ? {} : { token }),
  topic: TOPIC,
  url: server.url.href,
});
