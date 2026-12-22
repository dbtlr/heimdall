import { expect, test } from 'bun:test';

import { SilenceClearedSchema, SilenceSetSchema } from '@heimdall/schema';
import type { SQL } from 'bun';

import { DELIVERY_LOCK, deliverAlerts } from './delivery.ts';
import { lockDelivery } from './silences.ts';
import {
  answerOf,
  approveDevice,
  createClient,
  failure,
  issue,
  NOW,
  operate,
  push,
  refusalOf,
  report,
  startHub,
  storeToken,
  unpair,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const iso = (ms: number) => new Date(ms).toISOString();

const put = (h: Hub, token: string, until: unknown, system = 'laptop-1') =>
  operate(h.hub, ['PUT', `/systems/${system}/silence`], { body: { until }, token });

const remove = (h: Hub, token: string, id: string) =>
  operate(h.hub, ['DELETE', `/silences/${id}`], { token });

// Sets a silence that must be stored or already there, and answers it.
const set = async (h: Hub, token: string, until: number, system?: string) => {
  const { body, status } = await answerOf(put(h, token, iso(until), system));
  expect(status).toBe(200);
  return SilenceSetSchema.parse(body);
};

const clear = async (h: Hub, token: string, id: string) => {
  const { body, status } = await answerOf(remove(h, token, id));
  expect(status).toBe(200);
  return SilenceClearedSchema.parse(body);
};

const stored = async (h: Hub) => {
  const rows: { id: string; system: string; until: Date }[] = await h.db
    .sql`SELECT id::text, system, until FROM silences ORDER BY system`;
  return rows.map(({ id, system, until }) => ({ id, system, until: until.getTime() }));
};

const grant = (h: Hub, by: { token: string }, id: string, grants: string[]) =>
  operate(h.hub, ['PUT', `/clients/${id}/grants`], { body: { grants }, token: by.token });

const refusals = (h: Hub): Promise<Record<string, unknown>[]> => h.db.sql`
  SELECT actor_name, operation, count FROM change_records WHERE outcome = 'refused' ORDER BY id
`;

// Runs `work` while a delivery pass holds its lock, once `waiting` waits for it.
const duringPass = async <T>(h: Hub, waiting: () => Promise<T>, work: () => Promise<unknown>) => {
  const pass = await h.db.sql.reserve();
  await pass`SELECT pg_advisory_lock(hashtext(${DELIVERY_LOCK}))`;
  const waited = waiting();
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- polls for the wait to begin.
      const [row]: { n: number }[] = await pass`
        SELECT count(*)::int AS n FROM pg_locks l JOIN pg_database d ON d.oid = l.database
        WHERE l.locktype = 'advisory' AND NOT l.granted AND d.datname = current_database()
      `;
      if (row?.n === 1) {
        break;
      }
      // oxlint-disable-next-line no-await-in-loop -- polls for the wait to begin.
      await Bun.sleep(5);
    }
    await work();
  } finally {
    await pass`SELECT pg_advisory_unlock(hashtext(${DELIVERY_LOCK}))`;
    await pass.release();
  }
  return waited;
};

test('a device sets a silence once, replaces it with a new one, and a late clear of the old one leaves the new', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const actor = { id: desk.id, kind: 'device' as const, name: 'Desk Firefox' };

  const first = await set(h, desk.token, NOW + 2 * HOUR);
  expect(first).toMatchObject({
    change: {
      actor,
      detail: { replaced: null, until: iso(NOW + 2 * HOUR) },
      operation: 'set_silence',
      outcome: 'applied',
      target: { id: first.silence.id, kind: 'silence', name: 'laptop-1' },
    },
    silence: { setAt: iso(NOW), setBy: actor, system: 'laptop-1', until: iso(NOW + 2 * HOUR) },
  });

  // The same instant, written with an offset, changes nothing.
  h.clock.now = NOW + MINUTE;
  const again = await answerOf(put(h, desk.token, '2026-10-06T16:00:00+02:00'));
  expect(again.body).toEqual({ change: null, silence: first.silence });

  const second = await set(h, desk.token, NOW + HOUR);
  expect(second.silence.id).not.toBe(first.silence.id);
  expect(second.change?.detail).toEqual({
    replaced: { id: first.silence.id, until: iso(NOW + 2 * HOUR) },
    until: iso(NOW + HOUR),
  });

  for (const id of [first.silence.id, 'x', '99999999999999999999']) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await clear(h, desk.token, id)).toEqual({ change: null });
  }
  expect(await stored(h)).toEqual([
    { id: second.silence.id, system: 'laptop-1', until: NOW + HOUR },
  ]);
  expect(await clear(h, desk.token, second.silence.id)).toMatchObject({
    change: {
      actor,
      detail: { until: iso(NOW + HOUR) },
      operation: 'clear_silence',
      target: { id: second.silence.id, kind: 'silence', name: 'laptop-1' },
    },
  });
  expect(await clear(h, desk.token, second.silence.id)).toEqual({ change: null });
  expect(await stored(h)).toEqual([]);
});

test('an end must be an instant in the future and at most 365 days away', async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  for (const until of [
    iso(NOW),
    iso(NOW - MINUTE),
    iso(NOW + 365 * DAY + 1),
    '2026-10-06T13:00:00',
    '2h',
    HOUR,
    undefined,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await refusalOf(put(h, token, until))).toEqual([400, 'invalid_request']);
  }
  expect(await stored(h)).toEqual([]);
  await set(h, token, NOW + 365 * DAY);
});

test('an ended silence holds nothing, so clearing it changes nothing and a new one replaces nothing', async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  const ended = await set(h, token, NOW + HOUR);
  h.clock.now = NOW + HOUR;
  expect(await clear(h, token, ended.silence.id)).toEqual({ change: null });
  const next = await set(h, token, NOW + 2 * HOUR);
  expect(next.change?.detail).toEqual({ replaced: null, until: iso(NOW + 2 * HOUR) });
});

test('a System the Hub does not know is not found, and one it knows without a pairing is a conflict', async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  const attempt = (system: string) => refusalOf(put(h, token, iso(NOW + HOUR), system));
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });
  await set(h, token, NOW + HOUR);
  await unpair(h.db.sql, 'laptop-1');
  await issue(h, 'nas-1');

  expect(await stored(h)).toEqual([]);
  expect(await attempt('laptop-1')).toEqual([409, 'conflict']);
  expect(await attempt('nas-1')).toEqual([409, 'conflict']);
  expect(await attempt('desktop-1')).toEqual([404, 'not_found']);

  await storeToken(h.db.sql, { pairedAt: NOW, system: 'laptop-1', token: 'again' });
  expect(await stored(h)).toEqual([]);
});

test('a client changes silences only with the silence grant, and one without it leaves one record', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const reader = await createClient(h, desk, 'reader');
  const agent = await createClient(h, desk, 'agent');
  await grant(h, desk, reader.id, ['delivery_test', 'pairing_codes', 'unpair']);
  await grant(h, desk, agent.id, ['silence']);

  const { change, silence } = await set(h, agent.token, NOW + HOUR);
  expect(change?.actor).toEqual({ id: agent.id, kind: 'client', name: 'agent' });
  expect(silence.setBy).toEqual({ id: agent.id, kind: 'client', name: 'agent' });
  const self = await answerOf(operate(h.hub, ['GET', '/self'], { token: agent.token }));
  expect(self.body.operations).toEqual(['set_silence', 'clear_silence']);

  // The second System is one the Hub does not know, which a refusal never says.
  for (const system of ['laptop-1', 'desktop-1']) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await refusalOf(put(h, reader.token, iso(NOW + 2 * HOUR), system))).toEqual([
      403,
      'forbidden',
    ]);
  }
  expect(await refusalOf(remove(h, reader.token, silence.id))).toEqual([403, 'forbidden']);
  expect(await stored(h)).toHaveLength(1);
  expect(await refusals(h)).toEqual([
    { actor_name: 'reader', count: 2, operation: 'set_silence' },
    { actor_name: 'reader', count: 1, operation: 'clear_silence' },
  ]);

  expect((await clear(h, agent.token, silence.id)).change?.actor.name).toBe('agent');
});

test('a slow delivery pass keeps no revocation waiting, and a grant removed meanwhile refuses the change', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const agent = await createClient(h, desk, 'agent');
  await grant(h, desk, agent.id, ['silence']);

  const answer = await duringPass(
    h,
    () => refusalOf(put(h, agent.token, iso(NOW + HOUR))),
    async () => {
      // Answered while the pass still holds its lock and the change still waits.
      expect((await grant(h, desk, agent.id, [])).status).toBe(200);
    },
  );

  expect(answer).toEqual([403, 'forbidden']);
  expect(await stored(h)).toEqual([]);
  expect(await refusals(h)).toEqual([{ actor_name: 'agent', count: 1, operation: 'set_silence' }]);
});

test('clearing a silence waits for no delivery pass', async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  const { silence } = await set(h, token, NOW + HOUR);
  await using pass = await h.db.sql.reserve();
  await pass`SELECT pg_advisory_lock(hashtext(${DELIVERY_LOCK}))`;
  expect((await clear(h, token, silence.id)).change).not.toBeNull();
  await pass`SELECT pg_advisory_unlock(hashtext(${DELIVERY_LOCK}))`;
});

test('a wait for a delivery pass ends after its limit and stores nothing', async () => {
  await using h = await startHub();
  const error = await duringPass(
    h,
    () => failure(h.db.sql.begin((tx: SQL) => lockDelivery(tx, 300))),
    async () => {
      await Bun.sleep(500);
    },
  );
  expect(String(error)).toContain('statement timeout');
});

test("a silence names the device that set it by the name it has now, and by its last once it's revoked", async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const phone = await approveDevice(h, 'iPhone');
  await set(h, phone.token, NOW + HOUR);
  // Setting the end it already has reads the silence without changing it.
  const setter = async () => (await set(h, desk.token, NOW + HOUR)).silence.setBy;

  const rename = ['PUT', `/devices/${phone.id}/name`] as const;
  await operate(h.hub, rename, { body: { name: 'Old phone' }, token: desk.token });
  expect(await setter()).toEqual({ id: phone.id, kind: 'device', name: 'Old phone' });
  await operate(h.hub, ['DELETE', `/devices/${phone.id}`], { token: desk.token });
  expect(await setter()).toEqual({ id: phone.id, kind: 'device', name: 'Old phone' });
});

test('silences, unpairings, delivery passes, and revocations at once never deadlock', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const errors: unknown[] = [];
  for (let round = 0; round < 8; round += 1) {
    // oxlint-disable no-await-in-loop -- each round starts from the one before.
    const phone = await approveDevice(h, `Phone ${String(round)}`);
    const agent = await createClient(h, phone, `agent ${String(round)}`);
    await grant(h, desk, agent.id, ['silence']);
    const { silence } = await set(h, phone.token, NOW + HOUR + round);
    const statuses = await Promise.all([
      put(h, phone.token, iso(NOW + 2 * HOUR + round)),
      put(h, agent.token, iso(NOW + 3 * HOUR + round)),
      remove(h, agent.token, silence.id),
      operate(h.hub, ['DELETE', `/devices/${phone.id}`], { token: desk.token }),
      operate(h.hub, ['DELETE', `/clients/${agent.id}`], { token: desk.token }),
    ]);
    const others = await Promise.all([
      put(h, desk.token, iso(NOW + 4 * HOUR + round)),
      failure(unpair(h.db.sql, 'laptop-1')),
      failure(
        deliverAlerts(h.db.sql, {
          dashboard: new URL('https://dashboard.example/'),
          now: NOW,
          send: () => Promise.resolve(),
        }),
      ),
    ]);
    errors.push(others[1], others[2]);
    expect([...statuses, others[0]].map(({ status }) => status)).not.toContain(503);
    await storeToken(h.db.sql, { pairedAt: NOW, system: 'laptop-1', token: `t${String(round)}` });
    // oxlint-enable no-await-in-loop
  }
  expect([...h.errors, ...errors.filter((error) => error !== undefined)]).toEqual([]);
});
