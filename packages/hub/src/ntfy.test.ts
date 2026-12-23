import { expect, test } from 'bun:test';

import { clear, raise } from './conditions.ts';
import { deliverAlerts } from './delivery.ts';
import { createHub } from './hub.ts';
import { ntfySender, statusVerdict, unansweredVerdict } from './ntfy.ts';
import { withoutAddress } from './outbound-http.ts';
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
import { channelTo, stubNtfy } from './testing/ntfy.ts';
import { migratedDatabase } from './testing/postgres.ts';

test('a push publishes JSON to the server with the topic in the body and the token as a bearer', async () => {
  using ntfy = stubNtfy();

  await ntfySender(channelTo(ntfy.server, 'tk_s3cret'))({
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

  const sent = ntfySender(channelTo(ntfy.server, 'tk_s3cret'))({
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

  const sent = ntfySender(channelTo(ntfy.server))({
    click: 'https://dashboard.example/',
    message: 'nginx: inactive (dead).',
    priority: 'high',
    title: 'Service down on server-1: nginx',
  });

  expect(String(await failure(sent))).toContain('The ntfy server answered 301.');
  expect(ntfy.received.map((r) => r.path)).toEqual(['/']);
});

test('an answer that is not 2xx failed, except a proxy that lost the server behind it', () => {
  const outcomes = [301, 400, 401, 403, 404, 413, 429, 500, 502, 503, 504].map((status) => {
    const { outcome, reason } = statusVerdict(status);
    expect(reason).toContain(` answered ${String(status)}`);
    return [status, outcome];
  });
  expect(outcomes.filter(([, outcome]) => outcome === 'unknown')).toEqual([
    [502, 'unknown'],
    [504, 'unknown'],
  ]);
  expect(statusVerdict(403).reason).toBe(
    'The ntfy server answered 403, so check the topic and the access token.',
  );
});

test('a request without an answer failed only when its error comes before anything was sent', () => {
  for (const code of [
    'ECONNREFUSED',
    'ENOTFOUND',
    'EPROTO',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'ERR_TLS_CERT_ALTNAME_INVALID',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  ]) {
    expect([code, unansweredVerdict({ code }).outcome]).toEqual([code, 'failed']);
  }
  for (const error of [{ code: 'ECONNRESET' }, { code: 'ETIMEDOUT' }, new Error('odd'), null]) {
    expect(unansweredVerdict(error).outcome).toBe('unknown');
  }
  const timedOut = unansweredVerdict(new DOMException('The operation timed out.', 'TimeoutError'));
  expect(timedOut.outcome).toBe('unknown');
  expect(timedOut.reason).toContain('did not answer within 10 seconds');
});

test('an address that Bun quotes in an error is left out, since it can hold a credential', () => {
  // Bun's message for a certificate that names another host.
  const quoted =
    'ERR_TLS_CERT_ALTNAME_INVALID fetching "https://me:pa55@ntfy.example/?auth=x". For more information, pass `verbose: true` in the second argument to fetch()';
  expect(withoutAddress(quoted)).toBe(
    'ERR_TLS_CERT_ALTNAME_INVALID. For more information, pass `verbose: true` in the second argument to fetch()',
  );
});

test('a Condition at alert reaches ntfy as one push, then one recovered message 10 minutes after it clears', async () => {
  using ntfy = stubNtfy();
  await using db = await migratedDatabase();
  await storeToken(db.sql, { pairedAt: NOW, system: 'server-1', token: 'server-token' });
  await db.sql`INSERT INTO systems (name, last_seen_at) VALUES ('server-1', now())`;
  const send = ntfySender(channelTo(ntfy.server));
  const pass = (minutes: number) =>
    deliverAlerts(db.sql, () =>
      Promise.resolve({
        dashboard: new URL('https://dashboard.example/'),
        now: NOW + minutes * 60_000,
        send,
      }),
    );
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
  const send = ntfySender(channelTo(ntfy.server));
  const pass = (minutes: number) =>
    deliverAlerts(h.db.sql, () =>
      Promise.resolve({
        dashboard: new URL('https://dashboard.example/'),
        now: at(minutes),
        send,
      }),
    );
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
    delivery: h.delivery,
    limits: h.limits,
    now: () => at(31),
    onError: (error) => h.errors.push(error),
    onWarn: () => undefined,
    openDelivery: h.openDelivery,
    prices: h.prices,
    retention: h.retention,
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
