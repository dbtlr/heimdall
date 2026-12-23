import { expect, test } from 'bun:test';

import { DeliveryTestedSchema } from '@heimdall/schema';

import { DELIVERY_TEST_LOCK, SENDING_MS } from './delivery-test.ts';
import {
  answerOf,
  approveDevice,
  createClient,
  deliverySectionTo,
  NOW,
  operate,
  refusalOf,
  startHub,
  stubNtfy,
  TOPIC,
  whileLocked,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';

const TOKEN = 'tk_s3cret';
const EARLIER = '2026-10-06T11:00:00.000Z';
const NO_RESULT = 'No result was recorded, so the message may or may not have arrived.';

const send = (h: Hub, token?: string, body: unknown = {}) =>
  operate(h.hub, ['POST', '/delivery-tests'], {
    body,
    ...(token === undefined ? {} : { token }),
  });

// Sends a test the Hub must run, and answers its change record.
const tested = async (h: Hub, token: string) => {
  const { body, status } = await answerOf(send(h, token));
  expect(status).toBe(200);
  expect(JSON.stringify(body)).not.toContain(TOPIC);
  expect(JSON.stringify(body)).not.toContain(TOKEN);
  return DeliveryTestedSchema.strict().parse(body).change;
};

const records = (h: Hub): Promise<Record<string, unknown>[]> => h.db.sql`
  SELECT actor_name, outcome, reason FROM change_records
  WHERE operation = 'test_delivery' ORDER BY id
`;

const failingSince = async (h: Hub) => {
  const [row]: { since: Date | null }[] = await h.db
    .sql`SELECT failing_since AS since FROM delivery_status`;
  return row?.since?.toISOString() ?? null;
};

const createAgent = async (h: Hub, by: { id: string; name: string; token: string }) => {
  const agent = await createClient(h, by, 'agent');
  await operate(h.hub, ['PUT', `/clients/${agent.id}/grants`], {
    body: { grants: ['delivery_test'] },
    token: by.token,
  });
  return agent;
};

test('a device sends one low-priority message through the Hub’s channel, which ends a run of failed sends', async () => {
  using ntfy = stubNtfy();
  await using h = await startHub({ delivery: deliverySectionTo(ntfy.server, TOKEN) });
  const desk = await approveDevice(h, 'Desk Firefox');
  await h.db.sql`UPDATE delivery_status SET failing_since = ${EARLIER}`;

  expect(await tested(h, desk.token)).toMatchObject({
    actor: { id: desk.id, kind: 'device', name: 'Desk Firefox' },
    detail: null,
    operation: 'test_delivery',
    outcome: 'applied',
    reason: null,
    target: { id: null, kind: 'delivery_channel', name: null },
  });

  expect(ntfy.received).toEqual([
    {
      authorization: `Bearer ${TOKEN}`,
      body: {
        click: 'https://dashboard.example/',
        message: 'Alert delivery works. This message is only a test.',
        priority: 2,
        tags: ['white_check_mark'],
        title: 'Heimdall test',
        topic: TOPIC,
      },
      path: '/',
    },
  ]);
  expect(await failingSince(h)).toBeNull();
  expect(await records(h)).toEqual([
    { actor_name: 'Desk Firefox', outcome: 'applied', reason: null },
  ]);
});

test('a client needs the delivery_test grant, and a caller without it sends nothing', async () => {
  using ntfy = stubNtfy();
  await using h = await startHub({ delivery: deliverySectionTo(ntfy.server) });
  const desk = await approveDevice(h, 'Desk Firefox');
  const reader = await createClient(h, desk, 'reader');
  await operate(h.hub, ['PUT', `/clients/${reader.id}/grants`], {
    body: { grants: ['silence', 'pairing_codes', 'unpair', 'delivery_settings'] },
    token: desk.token,
  });

  expect(await refusalOf(send(h, reader.token))).toEqual([403, 'forbidden']);
  for (const token of [undefined, 'unknown', 'laptop-token']) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await refusalOf(send(h, token))).toEqual([401, 'unauthorized']);
  }
  expect(await refusalOf(send(h, desk.token, { topic: 'mine' }))).toEqual([400, 'invalid_request']);
  expect(ntfy.received).toEqual([]);

  const agent = await createAgent(h, desk);
  const self = await answerOf(operate(h.hub, ['GET', '/self'], { token: agent.token }));
  expect(self.body.operations).toEqual(['test_delivery']);
  expect((await tested(h, agent.token)).actor.name).toBe('agent');
  expect(ntfy.received).toHaveLength(1);
});

test('a client revoked before its attempt is recorded sends nothing', async () => {
  using ntfy = stubNtfy();
  await using h = await startHub({ delivery: deliverySectionTo(ntfy.server) });
  const desk = await approveDevice(h, 'Desk Firefox');
  const agent = await createAgent(h, desk);

  const answer = await whileLocked(
    h,
    DELIVERY_TEST_LOCK,
    () => refusalOf(send(h, agent.token)),
    () => operate(h.hub, ['DELETE', `/clients/${agent.id}`], { token: desk.token }),
  );

  expect(answer).toEqual([401, 'unauthorized']);
  expect(ntfy.received).toEqual([]);
  expect(await records(h)).toEqual([]);
});

test('a Hub without a channel answers a conflict and records nothing', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  expect(await refusalOf(send(h, desk.token))).toEqual([409, 'conflict']);
  expect(await records(h)).toEqual([]);
});

const refusing = () => stubNtfy(403);

const stopped = () => {
  const { server } = stubNtfy();
  void server.stop(true);
  return { [Symbol.dispose]: () => undefined, server: { url: server.url } };
};

// Takes a request and closes the connection without an answer.
const dropping = () => {
  const listener = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      data: (socket) => {
        socket.end();
      },
    },
  });
  return {
    [Symbol.dispose]: () => {
      listener.stop(true);
    },
    server: { url: new URL(`http://127.0.0.1:${String(listener.port)}/`) },
  };
};

test.each([
  { ntfy: refusing, outcome: 'failed', says: 'The ntfy server answered 403,' },
  { ntfy: stopped, outcome: 'failed', says: 'The ntfy server was not reached,' },
  { ntfy: dropping, outcome: 'unknown', says: 'The connection ended before' },
] as const)(
  'a message is $outcome when "$says", which neither starts nor resets a run of failed sends',
  async ({ ntfy, outcome, says }) => {
    using stub = ntfy();
    await using h = await startHub({ delivery: deliverySectionTo(stub.server, TOKEN) });
    const { token } = await approveDevice(h, 'Desk Firefox');

    const change = await tested(h, token);

    expect(change.outcome).toBe(outcome);
    expect(change.reason).toStartWith(says);
    expect(change.reason).not.toContain(stub.server.url.host);
    expect(await records(h)).toEqual([
      { actor_name: 'Desk Firefox', outcome, reason: change.reason },
    ]);
    expect(await failingSince(h)).toBeNull();
    await h.db.sql`UPDATE delivery_status SET failing_since = ${EARLIER}`;
    await tested(h, token);
    expect(await failingSince(h)).toBe(EARLIER);
  },
);

test('while a message is being sent its record reads unknown, no lock is held, and no second one is sent', async () => {
  const answer = Promise.withResolvers<undefined>();
  using ntfy = stubNtfy(200, answer.promise);
  await using h = await startHub({ delivery: deliverySectionTo(ntfy.server) });
  const desk = await approveDevice(h, 'Desk Firefox');
  const agent = await createAgent(h, desk);

  const first = tested(h, agent.token);
  while (ntfy.received.length === 0) {
    // oxlint-disable-next-line no-await-in-loop -- polls for the message.
    await Bun.sleep(5);
  }
  expect(await records(h)).toEqual([
    { actor_name: 'agent', outcome: 'unknown', reason: NO_RESULT },
  ]);
  expect(
    await h.db.sql`
    SELECT a.pid FROM pg_stat_activity a
    WHERE a.datname = current_database() AND a.pid <> pg_backend_pid()
      AND a.backend_type = 'client backend'
      AND (a.xact_start IS NOT NULL OR EXISTS (
        SELECT 1 FROM pg_locks l WHERE l.pid = a.pid AND l.locktype = 'advisory'))
  `,
  ).toHaveLength(0);
  expect(await refusalOf(send(h, desk.token))).toEqual([409, 'conflict']);
  // Too late to stop the message, which the record still says the client sent.
  await operate(h.hub, ['DELETE', `/clients/${agent.id}`], { token: desk.token });
  answer.resolve(undefined);

  expect((await first).outcome).toBe('applied');
  expect((await tested(h, desk.token)).outcome).toBe('applied');
  expect(ntfy.received).toHaveLength(2);
});

test('two callers at once send one message', async () => {
  const answer = Promise.withResolvers<undefined>();
  using ntfy = stubNtfy(200, answer.promise);
  await using h = await startHub({ delivery: deliverySectionTo(ntfy.server) });
  const { token } = await approveDevice(h, 'Desk Firefox');
  const both = [send(h, token), send(h, token)];
  expect((await Promise.race(both)).status).toBe(409);
  answer.resolve(undefined);
  const statuses = (await Promise.all(both)).map(({ status }) => status);
  expect(statuses.toSorted((a, b) => a - b)).toEqual([200, 409]);
  expect(ntfy.received).toHaveLength(1);
});

test('a test whose Hub stopped stays unknown and soon blocks no other', async () => {
  using ntfy = stubNtfy();
  await using h = await startHub({ delivery: deliverySectionTo(ntfy.server) });
  const { token } = await approveDevice(h, 'Desk Firefox');
  const at = new Date(NOW);
  await h.db.sql`
    INSERT INTO change_records (at, last_at, actor_kind, operation, target_kind, outcome, reason)
    VALUES (${at}, ${at}, 'cli', 'test_delivery', 'delivery_channel', 'unknown', ${NO_RESULT})
  `;
  h.clock.now = NOW + SENDING_MS - 1;
  expect(await refusalOf(send(h, token))).toEqual([409, 'conflict']);
  h.clock.now = NOW + SENDING_MS;
  await tested(h, token);
  expect((await records(h)).map(({ outcome }) => outcome)).toEqual(['unknown', 'applied']);
});
