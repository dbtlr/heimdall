import { expect, test } from 'bun:test';

import { clear, raise } from './conditions.ts';
import { parseDeliveryChannel } from './delivery-config.ts';
import { deliverAlerts } from './delivery.ts';
import { createHub } from './hub.ts';
import { ntfySender } from './ntfy.ts';
import {
  answerOf,
  approveDevice,
  createClient,
  failure,
  NOW,
  operate,
  startHub,
  storeToken,
} from './testing/hub.ts';
import { migratedDatabase } from './testing/postgres.ts';

type Received = { authorization: string | null; body: unknown; path: string };

// A stand-in ntfy server that records each publish and answers `status`, or
// redirects elsewhere when `status` is 301.
const stubNtfy = (status = 200) => {
  const received: Received[] = [];
  const server = Bun.serve({
    fetch: async (request) => {
      received.push({
        authorization: request.headers.get('authorization'),
        body: request.method === 'POST' ? await request.json() : undefined,
        path: new URL(request.url).pathname,
      });
      return status === 301
        ? Response.redirect('/elsewhere', 301)
        : Response.json({ id: 'x' }, { status });
    },
    hostname: '127.0.0.1',
    port: 0,
  });
  return { received, server, [Symbol.dispose]: () => void server.stop(true) };
};

const channel = (server: { url: URL }, token?: string) => {
  const parsed = parseDeliveryChannel({
    dashboard: 'https://dashboard.example/',
    token,
    topic: 'heimdall-x7Qp',
    url: server.url.href,
  });
  if (parsed === undefined) {
    throw new Error('A channel was expected.');
  }
  return parsed;
};

test('a push publishes JSON to the server with the topic in the body and the token as a bearer', async () => {
  using ntfy = stubNtfy();

  await ntfySender(channel(ntfy.server, 'tk_s3cret'))({
    click: 'https://dashboard.example/systems/server-1/conditions/7',
    message: 'nginx: inactive (dead). At alert for under a minute.',
    priority: 'high',
    title: 'Service down on server-1: nginx',
  });

  expect(ntfy.received).toEqual([
    {
      authorization: 'Bearer tk_s3cret',
      body: {
        click: 'https://dashboard.example/systems/server-1/conditions/7',
        message: 'nginx: inactive (dead). At alert for under a minute.',
        priority: 4,
        tags: ['rotating_light'],
        title: 'Service down on server-1: nginx',
        topic: 'heimdall-x7Qp',
      },
      path: '/',
    },
  ]);
});

test('a refused publish throws with its status and never the topic or token', async () => {
  using ntfy = stubNtfy(403);

  const sent = ntfySender(channel(ntfy.server, 'tk_s3cret'))({
    click: 'https://dashboard.example/',
    message: 'Cleared. Reached alert once.',
    priority: 'low',
    title: 'Recovered: Service down on server-1: nginx',
  });

  const message = String(await failure(sent));
  expect(message).toContain('The ntfy server answered 403.');
  expect(message).not.toContain('heimdall-x7Qp');
  expect(message).not.toContain('tk_s3cret');
});

test('a redirect fails the send instead of publishing nothing', async () => {
  using ntfy = stubNtfy(301);

  const sent = ntfySender(channel(ntfy.server))({
    click: 'https://dashboard.example/',
    message: 'nginx: inactive (dead).',
    priority: 'high',
    title: 'Service down on server-1: nginx',
  });

  expect(await failure(sent)).toBeInstanceOf(Error);
  expect(ntfy.received.map((r) => r.path)).toEqual(['/']);
});

test('a Condition at alert reaches ntfy as one push, then one recovered message 10 minutes after it clears', async () => {
  using ntfy = stubNtfy();
  await using db = await migratedDatabase();
  await storeToken(db.sql, { pairedAt: NOW, system: 'server-1', token: 'server-token' });
  await db.sql`INSERT INTO systems (name, last_seen_at) VALUES ('server-1', now())`;
  const send = ntfySender(channel(ntfy.server));
  const pass = (minutes: number) =>
    deliverAlerts(db.sql, {
      dashboard: new URL('https://dashboard.example/'),
      now: NOW + minutes * 60_000,
      send,
    });
  const service = { kind: 'service_down', subject: 'nginx', system: 'server-1' } as const;

  await db.sql.begin((tx) =>
    raise(tx, { ...service, now: new Date(NOW), reason: 'nginx: inactive (dead).' }),
  );
  await pass(0.5);
  await pass(1);
  await db.sql.begin((tx) => clear(tx, { ...service, now: new Date(NOW + 2 * 60_000) }));
  await pass(11);
  await pass(12);
  await pass(30);

  expect(ntfy.received.map((r) => r.body as { priority: number; title: string })).toEqual(
    [
      { priority: 4, title: 'Service down on server-1: nginx' },
      { priority: 2, title: 'Recovered: Service down on server-1: nginx' },
    ].map((expected) => expect.objectContaining(expected)),
  );
});

const at = (minutes: number) => NOW + minutes * 60_000;

const service = (subject: string) =>
  ({ kind: 'service_down', subject, system: 'server-1' }) as const;

test('a client’s silence holds a push and a recovery through a Hub restart, and clearing it sends what is true then', async () => {
  using ntfy = stubNtfy();
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const { id, token } = await createClient(h, desk, 'deploy-agent');
  await operate(h.hub, ['PUT', `/clients/${id}/grants`], {
    body: { grants: ['silence'] },
    token: desk.token,
  });
  await h.db.sql`INSERT INTO systems (name, last_seen_at) VALUES ('server-1', now())`;
  const send = ntfySender(channel(ntfy.server));
  const pass = (minutes: number) =>
    deliverAlerts(h.db.sql, {
      dashboard: new URL('https://dashboard.example/'),
      now: at(minutes),
      send,
    });
  const down = (minutes: number, subject: string) =>
    h.db.sql.begin((tx) =>
      raise(tx, { ...service(subject), now: new Date(at(minutes)), reason: 'inactive (dead).' }),
    );
  const up = (minutes: number, subject: string) =>
    h.db.sql.begin((tx) => clear(tx, { ...service(subject), now: new Date(at(minutes)) }));
  const titles = () => ntfy.received.map((r) => (r.body as { title: string }).title);

  await down(0, 'nginx');
  await pass(0.5);
  const { body } = await answerOf(
    operate(h.hub, ['PUT', '/systems/server-1/silence'], {
      body: { until: new Date(at(120)).toISOString() },
      token,
    }),
  );
  await up(1, 'nginx');
  await down(1, 'postgres');
  await down(1, 'cron');
  await up(5, 'cron');
  await pass(30);
  expect(titles()).toEqual(['Service down on server-1: nginx']);
  // The Condition stays open at alert, which is what health counts.
  expect(await h.db.sql`SELECT subject, level FROM conditions WHERE cleared_at IS NULL`).toEqual([
    { level: 'alert', subject: 'postgres' },
  ]);

  // A Hub that starts now finds the silence, holds delivery, and can clear it.
  const restarted = createHub({
    now: () => at(31),
    onError: (error) => h.errors.push(error),
    onWarn: () => undefined,
    sql: h.db.sql,
  });
  await pass(31);
  expect(titles()).toHaveLength(1);
  const silence = body.silence as { id: string };
  const cleared = await operate(restarted, ['DELETE', `/silences/${silence.id}`], { token });
  expect(cleared.status).toBe(200);
  await pass(32);
  await pass(33);
  expect(titles().slice(1)).toEqual([
    'Recovered: Service down on server-1: nginx',
    'Service down on server-1: postgres',
  ]);
});
