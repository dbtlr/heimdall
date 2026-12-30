import { expect, test } from 'bun:test';

import { CLIENT_GRANTS } from '@heimdall/schema';
import type { SQL } from 'bun';

import { LAST_USE_STEP_MS } from './approvals.ts';
import { holdClientForToken, replaceClientToken, setClientGrants } from './clients.ts';
import {
  answerOf,
  approveDevice,
  createClient,
  NOW,
  openGeneration,
  operate,
  push,
  refusalOf,
  report,
  startHub,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';

const DAY = 24 * 60 * 60_000;
const SELF = ['GET', '/self'] as const;

// A Hub with one approved device, and what that device can do to clients.
const startWithDesk = async (options?: { fresh?: boolean }) => {
  const h = await startHub(options);
  const desk = await approveDevice(h, 'Desk Firefox');
  const { token } = desk;
  return {
    create: (name: string) => operate(h.hub, ['POST', '/clients'], { body: { name }, token }),
    desk,
    grant: (id: string, grants: unknown) =>
      operate(h.hub, ['PUT', `/clients/${id}/grants`], { body: { grants }, token }),
    h,
    replace: (id: string) => operate(h.hub, ['POST', `/clients/${id}/token`], { body: {}, token }),
    revoke: (id: string) => operate(h.hub, ['DELETE', `/clients/${id}`], { token }),
    // Sends `body` to the grants of client `id`, by default as the desk.
    setGrants: (id: string, body: unknown, by = desk) =>
      operate(h.hub, ['PUT', `/clients/${id}/grants`], { body, token: by.token }),
    [Symbol.asyncDispose]: () => h[Symbol.asyncDispose](),
  };
};

const statusOf = async (h: Hub, token: string) => (await operate(h.hub, SELF, { token })).status;

test('a device creates a client that can only read, and its token is answered once', async () => {
  await using w = await startWithDesk();
  const { body, response, status } = await answerOf(w.create(' deploy-agent '));

  expect(status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(body.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  const client = body.client as { id: string };
  expect(body.client).toEqual({ grants: [], id: client.id, name: 'deploy-agent' });
  expect(body.change).toMatchObject({
    actor: { id: w.desk.id, kind: 'device', name: 'Desk Firefox' },
    detail: null,
    operation: 'create_client',
    target: { id: client.id, kind: 'client', name: 'deploy-agent' },
  });
  const self = await answerOf(operate(w.h.hub, SELF, { token: String(body.token) }));
  expect(self.body).toEqual({
    caller: { id: client.id, kind: 'client', name: 'deploy-agent' },
    operations: [],
  });
});

test('a client name follows the device rule and is unique among clients only, until the client is revoked', async () => {
  await using w = await startWithDesk();
  expect(await refusalOf(w.create('a\u0007b'))).toEqual([400, 'invalid_name']);
  const lost = await createClient(w.h, w.desk, 'Desk Firefox');
  const both = await Promise.all([w.create('agent'), w.create('AGENT')]);
  expect(both.map(({ status }) => status).toSorted((a, b) => a - b)).toEqual([200, 409]);

  // What the contract gives for a lost answer: the name is held until the
  // client nobody has a token for is revoked.
  expect(await refusalOf(w.create('desk firefox'))).toEqual([409, 'name_taken']);
  expect((await w.revoke(lost.id)).status).toBe(200);
  const again = await createClient(w.h, w.desk, 'Desk Firefox');
  expect(again.id).not.toBe(lost.id);
  expect(await statusOf(w.h, lost.token)).toBe(401);
});

test('grants are set as the complete list, and the record says what was added and removed', async () => {
  await using w = await startWithDesk();
  const { id } = await createClient(w.h, w.desk, 'agent');
  const other = await createClient(w.h, w.desk, 'provisioner');
  await w.grant(id, ['unpair', 'silence', 'silence']);

  const { body } = await answerOf(w.grant(id, ['pairing_codes', 'silence']));
  expect(body).toMatchObject({
    change: {
      detail: { added: ['pairing_codes'], removed: ['unpair'] },
      operation: 'set_client_grants',
      target: { id, kind: 'client', name: 'agent' },
    },
    client: { grants: ['silence', 'pairing_codes'], id, name: 'agent' },
  });
  expect((await answerOf(w.grant(id, ['silence', 'pairing_codes']))).body.change).toBeNull();
  expect(await w.h.db.sql`SELECT grants FROM clients WHERE id = ${other.id}::bigint`).toEqual([
    { grants: [] },
  ]);

  for (const grants of [['purge'], 'silence', undefined]) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await refusalOf(w.grant(id, grants))).toEqual([400, 'invalid_request']);
  }
  for (const missing of ['999', 'x']) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await refusalOf(w.grant(missing, []))).toEqual([404, 'not_found']);
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await refusalOf(w.replace(missing))).toEqual([404, 'not_found']);
  }
});

test('a grant another device removes after a list was read stays removed when a change drafted from that list arrives', async () => {
  await using w = await startWithDesk();
  const { id } = await createClient(w.h, w.desk, 'agent');
  const phone = await approveDevice(w.h, 'iPhone');
  await w.grant(id, ['silence', 'unpair', 'purge_transcripts']);
  await w.setGrants(id, { added: [], removed: ['purge_transcripts'] }, phone);

  const { body } = await answerOf(w.setGrants(id, { added: ['prices'], removed: ['unpair'] }));
  expect(body).toMatchObject({
    change: {
      actor: { name: 'Desk Firefox' },
      detail: { added: ['prices'], removed: ['unpair'] },
      operation: 'set_client_grants',
    },
    client: { grants: ['silence', 'prices'], id, name: 'agent' },
  });
  expect(await w.h.db.sql`SELECT grants FROM clients`).toEqual([{ grants: ['silence', 'prices'] }]);
});

test('adding and removing records only what changed, each grant once, and nothing when nothing did', async () => {
  await using w = await startWithDesk();
  const { id } = await createClient(w.h, w.desk, 'agent');
  await w.grant(id, ['silence']);
  const asked = { added: ['silence', 'prices', 'prices'], removed: ['unpair', 'unpair'] };

  const { body } = await answerOf(w.setGrants(id, asked));
  expect(body).toMatchObject({
    change: { detail: { added: ['prices'], removed: [] } },
    client: { grants: ['silence', 'prices'] },
  });
  const records = () => w.h.db.sql`SELECT id FROM change_records ORDER BY id`;
  const before = await records();
  for (const again of [asked, { added: [], removed: [] }]) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect((await answerOf(w.setGrants(id, again))).body).toEqual({
      change: null,
      client: { grants: ['silence', 'prices'], id, name: 'agent' },
    });
  }
  expect(await records()).toEqual(before);
});

test('adding and removing leaves a grant that only a later Hub knows', async () => {
  await using w = await startWithDesk();
  const { id } = await createClient(w.h, w.desk, 'agent');
  await w.h.db.sql`UPDATE clients SET grants = '{from_a_later_hub,silence}'`;
  const { body } = await answerOf(w.setGrants(id, { added: ['unpair'], removed: ['silence'] }));
  expect(body).toMatchObject({
    change: { detail: { added: ['unpair'], removed: ['silence'] } },
    client: { grants: ['from_a_later_hub', 'unpair'] },
  });
});

test('grants are set by one whole form or refused, and a request is read before its client is looked up', async () => {
  await using w = await startWithDesk();
  const { id } = await createClient(w.h, w.desk, 'agent');
  for (const body of [
    {},
    { added: ['silence'] },
    { removed: ['silence'] },
    { added: ['silence'], grants: ['silence'], removed: [] },
    { added: ['silence'], removed: ['silence'] },
    { added: ['purge'], removed: [] },
    { added: [], removed: ['purge'] },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await refusalOf(w.setGrants(id, body))).toEqual([400, 'invalid_request']);
  }
  expect(await refusalOf(w.setGrants('999', { added: ['purge'], removed: [] }))).toEqual([
    400,
    'invalid_request',
  ]);
  expect(await refusalOf(w.setGrants('999', { added: ['silence'], removed: [] }))).toEqual([
    404,
    'not_found',
  ]);
});

test('a new token ends the old one at once and keeps the client, and a lost one is replaced by asking again', async () => {
  await using w = await startWithDesk();
  const first = await createClient(w.h, w.desk, 'agent');
  await w.grant(first.id, ['silence']);
  const lost = await answerOf(w.replace(first.id));
  expect(lost.body).toMatchObject({
    change: {
      detail: { pairingCodes: [] },
      operation: 'replace_client_token',
      target: { id: first.id },
    },
    client: { grants: ['silence'], id: first.id, name: 'agent' },
  });
  expect(await refusalOf(operate(w.h.hub, SELF, { token: first.token }))).toEqual([
    401,
    'unauthorized',
  ]);

  const { body } = await answerOf(w.replace(first.id));
  expect(await statusOf(w.h, String(lost.body.token))).toBe(401);
  expect(await statusOf(w.h, String(body.token))).toBe(200);
});

test('revoking a client refuses its next request, and doing it again changes nothing', async () => {
  await using w = await startWithDesk();
  const agent = await createClient(w.h, w.desk, 'agent');
  const other = await createClient(w.h, w.desk, 'provisioner');
  expect((await answerOf(w.revoke(agent.id))).body.change).toMatchObject({
    operation: 'revoke_client',
    target: { id: agent.id, kind: 'client', name: 'agent' },
  });
  expect(await statusOf(w.h, agent.token)).toBe(401);
  expect(await statusOf(w.h, other.token)).toBe(200);
  for (const id of [agent.id, 'x']) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect((await answerOf(w.revoke(id))).body).toEqual({ change: null });
  }
});

test('a client with every grant is refused each change for devices only, counted once a day without a target', async () => {
  await using w = await startWithDesk();
  const { h } = w;
  const agent = await createClient(h, w.desk, 'agent');
  const other = await createClient(h, w.desk, 'provisioner');
  await w.grant(agent.id, CLIENT_GRANTS);
  const routes = {
    create_client: ['POST', '/clients'],
    issue_approval_code: ['POST', '/approval-codes'],
    release_setting: ['POST', '/setting-releases'],
    rename_device: ['PUT', `/devices/${w.desk.id}/name`],
    replace_client_token: ['POST', `/clients/${agent.id}/token`],
    revoke_client: ['DELETE', `/clients/${other.id}`],
    revoke_device: ['DELETE', `/devices/${w.desk.id}`],
    set_client_grants: ['PUT', `/clients/${agent.id}/grants`],
    withdraw_approval_code: ['DELETE', '/approval-codes/1'],
  } as const;
  // Every operation no grant allows is one of these.
  const operationsOf = async (token: string) =>
    (await answerOf(operate(h.hub, SELF, { token }))).body.operations as string[];
  const granted = await operationsOf(agent.token);
  expect(
    (await operationsOf(w.desk.token)).filter((name) => !granted.includes(name)).toSorted(),
  ).toEqual(Object.keys(routes));
  const before = await h.db.sql`SELECT id, grants, token_hash FROM clients ORDER BY id`;

  const refuseAll = async (token: string) => {
    for (const route of Object.values(routes)) {
      // The body is one no operation takes: authority is checked before it.
      const sent = operate(h.hub, route, { body: '{"probe', token });
      // oxlint-disable-next-line no-await-in-loop -- one request at a time.
      expect(await refusalOf(sent)).toEqual([403, 'forbidden']);
    }
  };
  await refuseAll(agent.token);
  await refuseAll(agent.token);
  await refuseAll(other.token);
  h.clock.now += DAY;
  await refuseAll(agent.token);

  const refused: Record<string, unknown>[] = await h.db.sql`
    SELECT actor_kind, actor_id, actor_name, count, array_agg(operation ORDER BY operation) AS operations,
      bool_and(target_kind IS NULL AND target_id IS NULL AND detail IS NULL) AS bare
    FROM change_records WHERE outcome = 'refused'
    GROUP BY actor_kind, actor_id, actor_name, count, refused_on ORDER BY min(id)`;
  const all = { actor_kind: 'client', bare: true, operations: Object.keys(routes) };
  expect(refused).toEqual([
    { ...all, actor_id: agent.id, actor_name: 'agent', count: 2 },
    { ...all, actor_id: other.id, actor_name: 'provisioner', count: 1 },
    { ...all, actor_id: agent.id, actor_name: 'agent', count: 1 },
  ]);
  expect(await h.db.sql`SELECT id, grants, token_hash FROM clients ORDER BY id`).toEqual(before);
  expect(await h.db.sql`SELECT name FROM approved_devices`).toEqual([{ name: 'Desk Firefox' }]);
});

test("a client's or a device's token is not a Collector's", async () => {
  await using w = await startWithDesk();
  const agent = await createClient(w.h, w.desk, 'agent');
  for (const { token } of [agent, w.desk]) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect((await push(w.h.hub, report('laptop-1', [NOW]), { token })).status).toBe(403);
    const opened = openGeneration(w.h.hub, { path: 'a.jsonl', source: 'claude-code' }, { token });
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect((await opened).status).toBe(403);
  }
});

test('a client and a device with the same id keep their own last use, stored at most once an hour', async () => {
  await using w = await startWithDesk();
  const { h } = w;
  // Created without a request, so the device has not used the API either.
  const agent = await createClient(h, w.desk, 'agent');
  expect(agent.id).toBe(w.desk.id);
  const uses = async () => {
    const [row]: { client: Date | null; device: Date | null }[] = await h.db.sql`
      SELECT c.last_used_at AS client, d.last_used_at AS device FROM clients c, approved_devices d`;
    return [row?.client?.getTime(), row?.device?.getTime()];
  };
  expect(await uses()).toEqual([undefined, undefined]);
  await operate(h.hub, SELF, { token: agent.token });
  expect(await uses()).toEqual([NOW, undefined]);
  h.clock.now = NOW + LAST_USE_STEP_MS - 1;
  await operate(h.hub, SELF, { token: agent.token });
  await operate(h.hub, SELF, { token: w.desk.token });
  expect(await uses()).toEqual([NOW, h.clock.now]);
  h.clock.now = NOW + LAST_USE_STEP_MS;
  await operate(h.hub, SELF, { token: agent.token });
  expect(await uses()).toEqual([NOW + LAST_USE_STEP_MS, NOW + LAST_USE_STEP_MS - 1]);
});

test.each(['grant', 'replace', 'revoke'] as const)(
  'a client that is making a change keeps a %s of it waiting until the change ends',
  async (action) => {
    await using w = await startWithDesk();
    const agent = await createClient(w.h, w.desk, 'agent');
    let ended = false;
    let acting: Promise<number> | undefined;
    await w.h.db.sql.begin(async (tx) => {
      expect(await holdClientForToken(tx, agent.token)).toMatchObject({ grants: [] });
      acting = (async () => {
        const { status } =
          action === 'grant' ? await w.grant(agent.id, ['silence']) : await w[action](agent.id);
        ended = true;
        return status;
      })();
      await Bun.sleep(100);
      expect(ended).toBe(false);
    });
    expect(await acting).toBe(200);
  },
);

test('a change that starts while its client loses a grant or its token goes by what is left', async () => {
  await using w = await startWithDesk();
  const agent = await createClient(w.h, w.desk, 'agent');
  await w.grant(agent.id, ['silence', 'unpair']);
  const context = { actor: { ...w.desk, kind: 'device' as const }, id: agent.id, now: NOW };
  // Holds the client from another connection while `work` is not yet committed.
  const heldDuring = async (work: (tx: SQL) => Promise<unknown>) => {
    let held: ReturnType<typeof holdClientForToken> | undefined;
    await w.h.db.sql.begin(async (tx) => {
      await work(tx);
      held = w.h.db.sql.begin((other) => holdClientForToken(other, agent.token));
      await Bun.sleep(100);
    });
    return held;
  };
  expect(
    await heldDuring((tx) => setClientGrants(tx, { ...context, edit: { grants: ['unpair'] } })),
  ).toMatchObject({ grants: ['unpair'] });
  expect(await heldDuring((tx) => replaceClientToken(tx, context))).toBeUndefined();
});

test('revoking a device leaves its clients working, under the name it had last', async () => {
  await using w = await startWithDesk();
  const agent = await createClient(w.h, w.desk, 'agent');
  const phone = await approveDevice(w.h, 'iPhone');
  await operate(w.h.hub, ['PUT', `/devices/${w.desk.id}/name`], {
    body: { name: 'Work' },
    token: phone.token,
  });
  await operate(w.h.hub, ['DELETE', `/devices/${w.desk.id}`], { token: phone.token });
  expect(await statusOf(w.h, agent.token)).toBe(200);
  expect(await w.h.db.sql`SELECT creator_name FROM clients`).toEqual([{ creator_name: 'Work' }]);
});

test("no client's token is stored, answered in an error, or logged when the database fails", async () => {
  await using w = await startWithDesk({ fresh: true });
  const agent = await createClient(w.h, w.desk, 'agent');
  const replaced = String((await answerOf(w.replace(agent.id))).body.token);
  const stored = JSON.stringify([
    await w.h.db.sql`SELECT * FROM clients`,
    await w.h.db.sql`SELECT * FROM change_records`,
  ]);
  await w.h.db.sql`ALTER TABLE clients ADD CONSTRAINT refuse CHECK (name <> 'Kitchen') NOT VALID`;
  const { body, status } = await answerOf(w.create('Kitchen'));
  expect([status, body.code]).toEqual([503, 'unavailable']);
  const said = JSON.stringify([body, w.h.errors.map(String), w.h.warnings]);
  for (const secret of [agent.token, replaced]) {
    expect(stored + said).not.toContain(secret);
  }
  expect(said).not.toContain('Kitchen');
});
