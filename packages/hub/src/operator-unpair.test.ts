import { expect, test } from 'bun:test';

import { SilenceSetSchema, SystemUnpairedSchema } from '@heimdall/schema';

import { raise } from './conditions.ts';
import { DELIVERY_LOCK, deliverAlerts } from './delivery.ts';
import type { Message } from './delivery.ts';
import { purgeSystem } from './purge.ts';
import {
  answerOf,
  approveDevice,
  createClient,
  issue,
  issueCode,
  listSystems,
  lockWaits,
  NOW,
  openGeneration,
  operate,
  push,
  redeem,
  refusalOf,
  report,
  startHub,
  unpair,
  whileLocked,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const iso = (ms: number) => new Date(ms).toISOString();

const remove = (h: Hub, token: string, id: string) =>
  operate(h.hub, ['DELETE', `/pairings/${id}`], { token });

// Ends the pairing `id`, which must be answered, and gives the change.
const end = async (h: Hub, token: string, id: string) => {
  const { body, status } = await answerOf(remove(h, token, id));
  expect(status).toBe(200);
  return SystemUnpairedSchema.parse(body).change;
};

const silence = (h: Hub, token: string, until = NOW + 2 * HOUR) =>
  operate(h.hub, ['PUT', '/systems/laptop-1/silence'], { body: { until: iso(until) }, token });

const pairingId = async (h: Hub, system = 'laptop-1') => {
  const [row]: { id: string }[] = await h.db.sql`
    SELECT id::text FROM paired_systems WHERE system = ${system}`;
  return row?.id ?? 'none';
};

const reports = async (h: Hub, token: string) =>
  (await push(h.hub, report('laptop-1', [h.clock.now]), { token })).status;

// The new token a redemption of `code` gives.
const tokenOf = async (h: Hub, code: string) => {
  const response = await redeem(h.hub, { code });
  expect(response.status).toBe(200);
  return ((await response.json()) as { token: string }).token;
};

const samples = async (h: Hub) => {
  const rows: { t: Date }[] = await h.db.sql`
    SELECT t FROM vitals_samples WHERE system = 'laptop-1' ORDER BY t`;
  return rows.map(({ t }) => t.getTime());
};

const records = (h: Hub): Promise<Record<string, unknown>[]> => h.db.sql`
  SELECT actor_name, operation, outcome FROM change_records
  WHERE operation = 'unpair_system' ORDER BY id
`;

// What access and held alerts laptop-1 has now.
const held = async (h: Hub) => {
  const [row]: Record<string, unknown>[] = await h.db.sql`
    SELECT (SELECT count(*)::int FROM paired_systems WHERE system = 'laptop-1') AS pairings,
      (SELECT count(*)::int FROM pairing_codes WHERE system = 'laptop-1') AS codes,
      (SELECT count(*)::int FROM silences WHERE system = 'laptop-1') AS silences,
      (SELECT count(*)::int FROM deliveries WHERE system = 'laptop-1' AND closed_at IS NULL)
        AS deliveries`;
  return row;
};
const NOTHING = { codes: 0, deliveries: 0, pairings: 0, silences: 0 };

const raiseDown = (h: Hub) =>
  h.db.sql.begin((tx) =>
    raise(tx, {
      kind: 'service_down',
      now: new Date(NOW),
      reason: 'nginx: inactive (dead).',
      subject: 'nginx',
      system: 'laptop-1',
    }),
  );

const pass = (h: Hub, now: number, send: (message: Message) => Promise<void>) =>
  deliverAlerts(h.db.sql, () =>
    Promise.resolve({ dashboard: new URL('https://dashboard.example/'), now, send }),
  );

// A Hub where laptop-1 reports, archives a transcript, and has an alert
// delivered, a silence, and a replacement code waiting.
const busy = async () => {
  const h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const sent: Message[] = [];
  const deliver = (now: number) =>
    pass(h, now, (message) => {
      sent.push(message);
      return Promise.resolve();
    });
  expect(await reports(h, 'laptop-token')).toBe(200);
  await openGeneration(
    h.hub,
    { path: 'my-project/a.jsonl', source: 'claude-code' },
    { token: 'laptop-token' },
  );
  await raiseDown(h);
  await deliver(NOW);
  expect(sent).toHaveLength(1);
  const set = SilenceSetSchema.parse((await answerOf(silence(h, desk.token))).body).silence;
  const code = await issueCode(h.db.sql, { now: NOW, system: 'laptop-1' });
  return {
    ...h,
    code,
    deliver,
    desk,
    pairing: await pairingId(h),
    sent,
    silence: set,
    [Symbol.asyncDispose]: () => h[Symbol.asyncDispose](),
  };
};

test('unpairing ends the token, the waiting code, the silence and the open delivery at once, and keeps the history for the next pairing', async () => {
  await using h = await busy();
  expect(await held(h)).toEqual({ codes: 1, deliveries: 1, pairings: 1, silences: 1 });

  const change = await end(h, h.desk.token, h.pairing);

  expect(change).toMatchObject({
    actor: { id: h.desk.id, kind: 'device', name: 'Desk Firefox' },
    detail: {
      pairingCode: { expiresAt: iso(NOW + 10 * MINUTE), id: h.code.id },
      silence: { id: h.silence.id, until: iso(NOW + 2 * HOUR) },
    },
    operation: 'unpair_system',
    outcome: 'applied',
    target: { id: h.pairing, kind: 'pairing', name: 'laptop-1' },
  });
  expect(await held(h)).toEqual(NOTHING);
  expect(await reports(h, 'laptop-token')).toBe(403);
  expect((await redeem(h.hub, { code: h.code.code })).status).toBe(400);
  // The Condition is still at alert, and no message says so.
  await h.deliver(NOW + 20 * MINUTE);
  expect(h.sent).toHaveLength(1);
  // The silence and the code are named here and leave no record of their own.
  const ended = await h.db.sql`
    SELECT 1 FROM change_records WHERE operation IN ('clear_silence', 'withdraw_pairing_code')`;
  expect(ended).toHaveLength(0);

  const laptop = (await listSystems(h.db.sql)).find(({ name }) => name === 'laptop-1');
  expect(laptop).toMatchObject({ lastSeenAt: NOW, paired: false });
  expect(await samples(h)).toEqual([NOW]);
  const generations = await h.db.sql`
    SELECT 1 FROM transcript_generations WHERE system = 'laptop-1' AND deleted_at IS NULL`;
  expect(generations).toHaveLength(1);

  h.clock.now = NOW + HOUR;
  const again = await tokenOf(h, await issue(h, 'laptop-1'));
  expect(await reports(h, again)).toBe(200);
  expect(await samples(h)).toEqual([NOW, NOW + HOUR]);
  expect(await held(h)).toEqual({ ...NOTHING, pairings: 1 });
});

test('a late repeat ends neither a rotated pairing nor a newer one, and a pairing alone ends with nothing else named', async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  const first = await pairingId(h);
  await tokenOf(h, await issue(h, 'laptop-1'));
  const rotated = await pairingId(h);
  expect(rotated).not.toBe(first);

  for (const id of [first, 'laptop-1', '0', '99999999999999999999']) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await end(h, token, id)).toBeNull();
  }
  expect(await pairingId(h)).toBe(rotated);

  expect((await end(h, token, rotated))?.detail).toEqual({ pairingCode: null, silence: null });
  const latest = await tokenOf(h, await issue(h, 'laptop-1'));
  expect(await end(h, token, rotated)).toBeNull();
  expect(await reports(h, latest)).toBe(200);
  expect(await records(h)).toHaveLength(1);
});

test('an expired code and an ended silence are cleared away and not named as ended', async () => {
  await using h = await busy();
  h.clock.now = NOW + 3 * HOUR;
  expect((await end(h, h.desk.token, h.pairing))?.detail).toEqual({
    pairingCode: null,
    silence: null,
  });
  expect(await held(h)).toEqual(NOTHING);
});

test('only an approved device or a client with the unpair grant unpairs, and a refusal changes nothing', async () => {
  await using h = await busy();
  const client = async (name: string, grants: string[]) => {
    const created = await createClient(h, h.desk, name);
    await operate(h.hub, ['PUT', `/clients/${created.id}/grants`], {
      body: { grants },
      token: h.desk.token,
    });
    return created;
  };
  const other = await client('other', ['silence', 'delivery_test', 'pairing_codes']);
  const agent = await client('agent', ['unpair']);
  const before = await held(h);

  // A pairing the Hub does not know, which a refusal never says.
  for (const id of [h.pairing, '999']) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await refusalOf(remove(h, other.token, id))).toEqual([403, 'forbidden']);
  }
  const anonymous = operate(h.hub, ['DELETE', `/pairings/${h.pairing}`]);
  expect(await refusalOf(anonymous)).toEqual([401, 'unauthorized']);
  expect(await refusalOf(remove(h, 'laptop-token', h.pairing))).toEqual([401, 'unauthorized']);
  expect(await held(h)).toEqual(before);
  expect(await reports(h, 'laptop-token')).toBe(200);
  expect(await records(h)).toEqual([
    { actor_name: 'other', operation: 'unpair_system', outcome: 'refused' },
  ]);

  const self = await answerOf(operate(h.hub, ['GET', '/self'], { token: agent.token }));
  expect(self.body.operations).toEqual(['unpair_system']);
  expect((await end(h, agent.token, h.pairing))?.actor).toEqual({
    id: agent.id,
    kind: 'client',
    name: 'agent',
  });
});

test('a client revoked while its unpairing waits for a delivery pass ends nothing', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const agent = await createClient(h, desk, 'agent');
  await operate(h.hub, ['PUT', `/clients/${agent.id}/grants`], {
    body: { grants: ['unpair'] },
    token: desk.token,
  });
  const id = await pairingId(h);

  const answer = await whileLocked(
    h,
    DELIVERY_LOCK,
    () => refusalOf(remove(h, agent.token, id)),
    () => operate(h.hub, ['DELETE', `/clients/${agent.id}`], { token: desk.token }),
  );

  expect(answer).toEqual([401, 'unauthorized']);
  expect(await reports(h, 'laptop-token')).toBe(200);
});

test('an unpairing waits for a message being sent, closes its delivery, and no message follows', async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  await reports(h, 'laptop-token');
  await raiseDown(h);
  const sending = Promise.withResolvers<undefined>();
  const arrived = Promise.withResolvers<undefined>();
  let sent = 0;
  const running = pass(h, NOW, async () => {
    sent += 1;
    sending.resolve(undefined);
    await arrived.promise;
  });
  await sending.promise;

  const ending = end(h, token, await pairingId(h));
  await lockWaits(h.db.sql, 1);
  expect(await held(h)).toEqual({ ...NOTHING, pairings: 1 });
  arrived.resolve(undefined);
  await running;

  expect(await ending).not.toBeNull();
  expect(await held(h)).toEqual(NOTHING);
  await pass(h, NOW + MINUTE, () => {
    sent += 1;
    return Promise.resolve();
  });
  expect(sent).toBe(1);
});

test('a Report accepted as its System is unpaired is kept as history and pairs nothing', async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  await reports(h, 'laptop-token');
  h.clock.now = NOW + MINUTE;
  // The Report has authenticated and waits for the System's row.
  const lock = await h.db.sql.reserve();
  await lock`BEGIN`;
  await lock`SELECT 1 FROM systems WHERE name = 'laptop-1' FOR UPDATE`;
  const pushed = reports(h, 'laptop-token');
  await lockWaits(h.db.sql, 1);

  expect(await end(h, token, await pairingId(h))).not.toBeNull();
  await lock`COMMIT`;
  await lock.release();

  expect(await pushed).toBe(200);
  expect(await held(h)).toEqual(NOTHING);
  expect(await samples(h)).toEqual([NOW, NOW + MINUTE]);
  expect(await reports(h, 'laptop-token')).toBe(403);
});

// Runs `first` and `second` in that order against one lock both wait for.
const inOrder = async <A, B>(
  h: Hub,
  lock: string,
  first: () => Promise<A>,
  second: () => Promise<B>,
): Promise<[A, B]> => {
  const holder = await h.db.sql.reserve();
  await holder`BEGIN`;
  await holder.unsafe(lock);
  const one = first();
  await lockWaits(h.db.sql, 1);
  const two = second();
  await lockWaits(h.db.sql, 2);
  await holder`COMMIT`;
  await holder.release();
  return [await one, await two];
};

const PAIRING_ROW = `SELECT 1 FROM paired_systems WHERE system = 'laptop-1' FOR UPDATE`;

test('a silence and an unpairing at once leave no silence, whichever comes first', async () => {
  const lock = `SELECT pg_advisory_xact_lock(hashtext('${DELIVERY_LOCK}'))`;
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  await reports(h, 'laptop-token');
  const id = await pairingId(h);
  const [set, change] = await inOrder(
    h,
    lock,
    () => answerOf(silence(h, token)),
    () => end(h, token, id),
  );
  const { id: silenced } = SilenceSetSchema.parse(set.body).silence;
  expect(change?.detail).toMatchObject({ silence: { id: silenced } });
  expect(await held(h)).toEqual(NOTHING);

  await tokenOf(h, await issue(h, 'laptop-1'));
  const next = await pairingId(h);
  const [ended, refused] = await inOrder(
    h,
    lock,
    () => end(h, token, next),
    () => refusalOf(silence(h, token)),
  );
  expect(ended?.detail).toMatchObject({ silence: null });
  expect(refused).toEqual([409, 'conflict']);
  expect(await held(h)).toEqual(NOTHING);
});

test('a first code issued as its System is unpaired waits for a System that is no longer paired', async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  const id = await pairingId(h);
  const [change, code] = await inOrder(
    h,
    PAIRING_ROW,
    () => end(h, token, id),
    () => issueCode(h.db.sql, { now: NOW, system: 'laptop-1' }),
  );
  expect(change?.detail).toMatchObject({ pairingCode: null });
  expect(code.paired).toBe(false);
  expect(code.change.detail).toMatchObject({ replaced: null });
  expect(await held(h)).toEqual({ ...NOTHING, codes: 1 });
});

test('a purge refuses a System until its unpairing is done, and then deletes its history', async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  const purge = () => purgeSystem(h.db.sql, { system: 'laptop-1', transcripts: false });
  await reports(h, 'laptop-token');
  const id = await pairingId(h);
  const [early, change] = await inOrder(h, PAIRING_ROW, purge, () => end(h, token, id));
  expect(early).toEqual({ kind: 'paired' });
  expect(change).not.toBeNull();
  expect(await samples(h)).toEqual([NOW]);

  await tokenOf(h, await issue(h, 'laptop-1'));
  const next = await pairingId(h);
  const [, late] = await inOrder(h, PAIRING_ROW, () => end(h, token, next), purge);
  expect(late.kind).toBe('purged');
  expect(await samples(h)).toEqual([]);
  expect(await held(h)).toEqual(NOTHING);
});

test('the CLI unpairs by name whichever pairing it is, and withdraws a code that waits alone', async () => {
  await using h = await busy();
  expect(await unpair(h.db.sql, 'laptop-1')).toMatchObject({
    change: {
      actor: { kind: 'cli' },
      detail: { pairingCode: { id: h.code.id }, silence: { id: h.silence.id } },
      operation: 'unpair_system',
    },
    kind: 'unpaired',
  });
  const { id } = await issueCode(h.db.sql, { now: NOW, system: 'laptop-1' });
  expect(await unpair(h.db.sql, 'laptop-1')).toMatchObject({
    change: { actor: { kind: 'cli' }, operation: 'withdraw_pairing_code', target: { id } },
    kind: 'withdrawn',
  });
  expect(await unpair(h.db.sql, 'laptop-1')).toEqual({ kind: 'gone' });
  expect(await held(h)).toEqual(NOTHING);
});
