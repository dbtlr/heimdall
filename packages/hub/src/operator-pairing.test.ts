import { expect, test } from 'bun:test';

import {
  ChangeRecordSchema,
  PairingCodeIssuedSchema,
  PairingCodeWithdrawnSchema,
  WithdrawnCodesSchema,
} from '@heimdall/schema';

import {
  answerOf,
  approveDevice,
  createClient,
  failure,
  issueApproval,
  lockWaits,
  NOW,
  operate,
  push,
  redeem,
  refusalOf,
  report,
  startHub,
  unpair,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';

const MINUTE = 60_000;

const iso = (ms: number) => new Date(ms).toISOString();

const post = (h: Hub, token: string, system: unknown = 'laptop-1') =>
  operate(h.hub, ['POST', '/pairing-codes'], { body: { system }, token });

const remove = (h: Hub, token: string, id: string) =>
  operate(h.hub, ['DELETE', `/pairing-codes/${id}`], { token });

// Issues a code that must be given, and answers it.
const issueBy = async (h: Hub, token: string, system?: string) => {
  const { body, status } = await answerOf(post(h, token, system));
  expect(status).toBe(200);
  return PairingCodeIssuedSchema.parse(body);
};

const withdraw = async (h: Hub, token: string, id: string) => {
  const { body, status } = await answerOf(remove(h, token, id));
  expect(status).toBe(200);
  return PairingCodeWithdrawnSchema.parse(body).change;
};

const waiting = (h: Hub): Promise<{ id: string; system: string }[]> => h.db.sql`
  SELECT id::text, system FROM pairing_codes ORDER BY system
`;

const records = (h: Hub): Promise<Record<string, unknown>[]> => h.db.sql`
  SELECT * FROM change_records WHERE operation LIKE '%pairing%' ORDER BY id
`;

// The token `redeemed` gives, or undefined for a refused code.
const tokenOf = async (redeemed: Promise<Response>) => {
  const response = await redeemed;
  return response.status === 200 ? ((await response.json()) as { token: string }).token : undefined;
};

const reports = async (h: Hub, token: string, system = 'laptop-1') =>
  (await push(h.hub, report(system, [h.clock.now]), { token })).status;

test('a device issues a code once, which pairs a new System that then reports', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');

  const { change, pairingCode } = await issueBy(h, desk.token, 'nas-1');

  expect(pairingCode).toEqual({
    code: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/u),
    expiresAt: iso(NOW + 10 * MINUTE),
    id: pairingCode.id,
    paired: false,
    system: 'nas-1',
  });
  expect(change).toMatchObject({
    actor: { id: desk.id, kind: 'device', name: 'Desk Firefox' },
    detail: { expiresAt: iso(NOW + 10 * MINUTE), replaced: null },
    operation: 'issue_pairing_code',
    outcome: 'applied',
    target: { id: pairingCode.id, kind: 'pairing_code', name: 'nas-1' },
  });
  const token = await tokenOf(redeem(h.hub, { code: pairingCode.code }));
  expect(await reports(h, token ?? '', 'nas-1')).toBe(200);
  // Redeeming is the Collector's own act: only the issue is recorded, and
  // never with the code or the token.
  const kept = await records(h);
  expect(kept).toHaveLength(1);
  expect(JSON.stringify(kept)).not.toContain(pairingCode.code);
  expect(JSON.stringify(kept)).not.toContain(pairingCode.code.replace('-', ''));
});

test('a replacement leaves the old token reporting, and withdrawing it leaves the System paired', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const phone = await approveDevice(h, 'iPhone');

  const first = await issueBy(h, desk.token);
  expect(first.pairingCode.paired).toBe(true);
  const second = await issueBy(h, phone.token);
  expect(second.pairingCode.id).not.toBe(first.pairingCode.id);
  expect(second.change.detail).toEqual({
    expiresAt: iso(NOW + 10 * MINUTE),
    replaced: { expiresAt: iso(NOW + 10 * MINUTE), id: first.pairingCode.id },
  });

  // Late, malformed, and unknown ids never touch the newer code.
  for (const id of [first.pairingCode.id, 'x', '99999999999999999999']) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await withdraw(h, desk.token, id)).toBeNull();
  }
  expect(await waiting(h)).toEqual([{ id: second.pairingCode.id, system: 'laptop-1' }]);

  // Whoever issued it, any approved device withdraws it.
  expect(await withdraw(h, desk.token, second.pairingCode.id)).toMatchObject({
    actor: { name: 'Desk Firefox' },
    detail: { expiresAt: iso(NOW + 10 * MINUTE) },
    operation: 'withdraw_pairing_code',
    target: { id: second.pairingCode.id, kind: 'pairing_code', name: 'laptop-1' },
  });
  expect(await withdraw(h, desk.token, second.pairingCode.id)).toBeNull();
  expect(await records(h)).toHaveLength(3);
  expect((await redeem(h.hub, { code: second.pairingCode.code })).status).toBe(400);
  expect(await reports(h, 'laptop-token')).toBe(200);
});

test('a used code is a conflict until its pairing is replaced or ended, and withdrawing it revokes nothing', async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  const { pairingCode } = await issueBy(h, token);
  const rotated = await tokenOf(redeem(h.hub, { code: pairingCode.code }));

  expect(await reports(h, 'laptop-token')).toBe(403);
  const refused = await answerOf(remove(h, token, pairingCode.id));
  expect([refused.status, refused.body.code]).toEqual([409, 'conflict']);
  expect(refused.body.error).toContain('Unpair');
  h.clock.now = NOW + MINUTE;
  expect(await reports(h, rotated ?? '')).toBe(200);
  const [pairing] = await h.db.sql`
    SELECT first_report_at FROM paired_systems WHERE system = 'laptop-1'`;
  expect(pairing.first_report_at).toEqual(new Date(NOW + MINUTE));

  const next = await issueBy(h, token);
  expect(await refusalOf(remove(h, token, pairingCode.id))).toEqual([409, 'conflict']);
  await redeem(h.hub, { code: next.pairingCode.code });
  expect(await withdraw(h, token, pairingCode.id)).toBeNull();
  expect(await refusalOf(remove(h, token, next.pairingCode.id))).toEqual([409, 'conflict']);
  await unpair(h.db.sql, 'laptop-1');
  expect(await withdraw(h, token, next.pairingCode.id)).toBeNull();
});

test('an expired code is gone before and after it is cleared away, and a new one replaces nothing', async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  const { pairingCode } = await issueBy(h, token);
  h.clock.now = NOW + 10 * MINUTE;

  expect(await withdraw(h, token, pairingCode.id)).toBeNull();
  expect((await issueBy(h, token)).change.detail).toMatchObject({ replaced: null });
  expect(await withdraw(h, token, pairingCode.id)).toBeNull();
  expect(await waiting(h)).toHaveLength(1);
});

test('only a System name is taken, and an approval code and a Pairing code never stand in for each other', async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  for (const system of ['LAPTOP_1', '', undefined, 'x'.repeat(64)]) {
    const sent = operate(h.hub, ['POST', '/pairing-codes'], { body: { system }, token });
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await refusalOf(sent)).toEqual([400, 'invalid_request']);
  }

  const { pairingCode } = await issueBy(h, token);
  const approval = await issueApproval(h);
  expect((await redeem(h.hub, { code: approval.code })).status).toBe(400);
  const asDevice = { body: { code: pairingCode.code, name: 'iPhone' } };
  expect(await refusalOf(operate(h.hub, ['POST', '/devices'], asDevice))).toEqual([
    400,
    'invalid_code',
  ]);
  expect((await redeem(h.hub, { code: pairingCode.code })).status).toBe(200);
});

test('a client issues and withdraws codes only with the pairing_codes grant', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const grant = async (name: string, grants: string[]) => {
    const client = await createClient(h, desk, name);
    await operate(h.hub, ['PUT', `/clients/${client.id}/grants`], {
      body: { grants },
      token: desk.token,
    });
    return client;
  };
  const other = await grant('other', ['silence', 'delivery_test', 'unpair']);
  const agent = await grant('agent', ['pairing_codes']);

  const { change, pairingCode } = await issueBy(h, agent.token);
  expect(change.actor).toEqual({ id: agent.id, kind: 'client', name: 'agent' });
  const self = await answerOf(operate(h.hub, ['GET', '/self'], { token: agent.token }));
  expect(self.body.operations).toEqual(['issue_pairing_code', 'withdraw_pairing_code']);

  expect(await refusalOf(post(h, other.token))).toEqual([403, 'forbidden']);
  expect(await refusalOf(remove(h, other.token, pairingCode.id))).toEqual([403, 'forbidden']);
  // A Collector's token is no caller, so its System cannot ask for a code.
  expect(await refusalOf(post(h, 'laptop-token'))).toEqual([401, 'unauthorized']);
  expect(await waiting(h)).toEqual([{ id: pairingCode.id, system: 'laptop-1' }]);
  expect((await records(h)).slice(1)).toMatchObject([
    { actor_name: 'other', operation: 'issue_pairing_code', outcome: 'refused' },
    { actor_name: 'other', operation: 'withdraw_pairing_code', outcome: 'refused' },
  ]);
  expect((await withdraw(h, agent.token, pairingCode.id))?.actor.name).toBe('agent');
});

test.each(['client', 'device'] as const)(
  "revoking a %s withdraws each waiting code it issued, and nobody else's",
  async (kind) => {
    await using h = await startHub();
    const desk = await approveDevice(h, 'Desk Firefox');
    // The other kind holds the same id, and only its kind tells the two apart.
    const phone = await approveDevice(h, 'iPhone');
    await createClient(h, desk, 'first');
    const agent = await createClient(h, desk, 'agent');
    expect(agent.id).toBe(phone.id);
    await operate(h.hub, ['PUT', `/clients/${agent.id}/grants`], {
      body: { grants: ['pairing_codes'] },
      token: desk.token,
    });
    const [revoked, namesake] = kind === 'client' ? [agent, phone] : [phone, agent];
    const expired = await issueBy(h, revoked.token, 'pi-1');
    h.clock.now += 10 * MINUTE;
    const [server, laptop, lost, kept] = [
      await issueBy(h, revoked.token, 'server-1'),
      await issueBy(h, revoked.token),
      await issueBy(h, revoked.token, 'nas-1'),
      await issueBy(h, namesake.token, 'tablet-1'),
    ];
    const newer = await issueBy(h, desk.token, 'nas-1');
    expect(newer.change.detail).toMatchObject({ replaced: { id: lost.pairingCode.id } });

    const { body, status } = await answerOf(
      operate(h.hub, ['DELETE', `/${kind}s/${revoked.id}`], { token: desk.token }),
    );

    expect(status).toBe(200);
    const expiresAt = iso(NOW + 20 * MINUTE);
    expect(body.change).toMatchObject({
      detail: {
        pairingCodes: [
          { expiresAt, id: laptop.pairingCode.id, system: 'laptop-1' },
          { expiresAt, id: server.pairingCode.id, system: 'server-1' },
        ],
      },
      operation: `revoke_${kind}`,
    });
    for (const { pairingCode } of [expired, server, laptop, lost]) {
      // oxlint-disable-next-line no-await-in-loop -- one request at a time.
      expect((await redeem(h.hub, { code: pairingCode.code })).status).toBe(400);
    }
    expect(await reports(h, 'laptop-token')).toBe(200);
    for (const { pairingCode } of [kept, newer]) {
      // oxlint-disable-next-line no-await-in-loop -- one request at a time.
      expect((await redeem(h.hub, { code: pairingCode.code })).status).toBe(200);
    }
    // The revoke's own record names them, so none leaves another.
    expect((await records(h)).map(({ operation }) => operation)).not.toContain(
      'withdraw_pairing_code',
    );
  },
);

// A client that may issue Pairing codes and silence Systems.
const codeIssuer = async (h: Hub, desk: { id: string; name: string; token: string }) => {
  const client = await createClient(h, desk, 'agent');
  await operate(h.hub, ['PUT', `/clients/${client.id}/grants`], {
    body: { grants: ['pairing_codes', 'silence'] },
    token: desk.token,
  });
  return client;
};

// The changes to a client that end the codes it has waiting, but not the client.
const REPLACE_TOKEN = ['POST', 'token', {}] as const;
const REMOVE_GRANT = ['PUT', 'grants', { added: [], removed: ['pairing_codes'] }] as const;
const SET_OTHER_GRANTS = ['PUT', 'grants', { grants: ['silence', 'unpair'] }] as const;

test.each([
  ['replacing its token', REPLACE_TOKEN, {}],
  ['removing its grant', REMOVE_GRANT, { added: [], removed: ['pairing_codes'] }],
  ['a list without its grant', SET_OTHER_GRANTS, { added: ['unpair'], removed: ['pairing_codes'] }],
] as const)(
  "%s withdraws each waiting code a client issued, and nobody else's",
  async (_, [method, path, body], recorded) => {
    await using h = await startHub();
    const desk = await approveDevice(h, 'Desk Firefox');
    const agent = await codeIssuer(h, desk);
    const [server, laptop, lost] = [
      await issueBy(h, agent.token, 'server-1'),
      await issueBy(h, agent.token),
      await issueBy(h, agent.token, 'nas-1'),
    ];
    const newer = await issueBy(h, desk.token, 'nas-1');

    const answer = await answerOf(
      operate(h.hub, [method, `/clients/${agent.id}/${path}`], { body, token: desk.token }),
    );

    expect(answer.status).toBe(200);
    const expiresAt = iso(NOW + 10 * MINUTE);
    expect(ChangeRecordSchema.parse(answer.body.change).detail).toEqual({
      ...recorded,
      pairingCodes: [
        { expiresAt, id: laptop.pairingCode.id, system: 'laptop-1' },
        { expiresAt, id: server.pairingCode.id, system: 'server-1' },
      ],
    });
    for (const { pairingCode } of [server, laptop, lost]) {
      // oxlint-disable-next-line no-await-in-loop -- one request at a time.
      expect((await redeem(h.hub, { code: pairingCode.code })).status).toBe(400);
    }
    expect(await reports(h, 'laptop-token')).toBe(200);
    expect((await redeem(h.hub, { code: newer.pairingCode.code })).status).toBe(200);
  },
);

test('a change of other grants leaves the codes a client issued waiting', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const agent = await codeIssuer(h, desk);
  const { pairingCode } = await issueBy(h, agent.token);

  const { body } = await answerOf(
    operate(h.hub, ['PUT', `/clients/${agent.id}/grants`], {
      body: { added: ['unpair'], removed: ['silence'] },
      token: desk.token,
    }),
  );

  expect(ChangeRecordSchema.parse(body.change).detail).toEqual({
    added: ['unpair'],
    removed: ['silence'],
  });
  expect((await redeem(h.hub, { code: pairingCode.code })).status).toBe(200);
});

test.each([
  ['device', 'is revoked', ['DELETE', '', undefined]],
  ['client', 'is revoked', ['DELETE', '', undefined]],
  ['client', 'gets a new token', REPLACE_TOKEN],
  ['client', 'loses the grant', REMOVE_GRANT],
] as const)(
  'a code that a %s is still issuing when it %s never pairs a System',
  async (kind, _, [method, path, body]) => {
    await using h = await startHub();
    const desk = await approveDevice(h, 'Desk Firefox');
    const caller = kind === 'device' ? await approveDevice(h, 'iPhone') : await codeIssuer(h, desk);
    await issueBy(h, desk.token);
    const lock = await h.db.sql.reserve();
    await lock`BEGIN`;
    await lock`SELECT 1 FROM pairing_codes WHERE system = 'laptop-1' FOR UPDATE`;
    const issuing = issueBy(h, caller.token);
    await lockWaits(h.db.sql, 1);
    const ending = answerOf(
      operate(h.hub, [method, `/${kind}s/${caller.id}${path && `/${path}`}`], {
        ...(body !== undefined && { body }),
        token: desk.token,
      }),
    );
    await lockWaits(h.db.sql, 2);
    await lock`COMMIT`;
    await lock.release();

    const { pairingCode } = await issuing;
    expect((await ending).body.change).toMatchObject({
      detail: { pairingCodes: [{ id: pairingCode.id, system: 'laptop-1' }] },
    });
    expect((await redeem(h.hub, { code: pairingCode.code })).status).toBe(400);
  },
);

// Whether a change that ends its issuer's access withdrew a code.
const withdrew = async (sent: Promise<Response>) => {
  const { detail } = ChangeRecordSchema.parse((await answerOf(sent)).body.change);
  return WithdrawnCodesSchema.parse(detail).pairingCodes.length > 0 ? 'done' : 'none';
};

// What can meet on one System that is paired and has a code waiting, and what
// each answers. `end` unpairs over the API and names the pairing it ends;
// `unpair` is the CLI's, which names the System. `revoke` ends the device that
// issued the code, and `retoken` and `ungrant` change the client that did; another
// device makes every other change.
type Act = 'end' | 'redeem' | 'replace' | 'retoken' | 'revoke' | 'ungrant' | 'unpair' | 'withdraw';

// Runs `first` and `second` on laptop-1's waiting code so that both wait for
// its row, in that order. Answers what each said, and what was left: the tokens
// that report, and the codes that wait.
const meet = async (first: Act, second: Act) => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const { token } = desk;
  const isClients = [first, second].some((act) => act === 'retoken' || act === 'ungrant');
  const issuer = isClients ? await codeIssuer(h, desk) : await approveDevice(h, 'iPhone');
  const { pairingCode } = await issueBy(h, issuer.token);
  const changeClient = ([method, path, body]: typeof REMOVE_GRANT | typeof REPLACE_TOKEN) =>
    withdrew(operate(h.hub, [method, `/clients/${issuer.id}/${path}`], { body, token }));
  const [pairing] = await h.db.sql`
    SELECT id::text FROM paired_systems WHERE system = 'laptop-1'`;
  let rotated: string | undefined;
  const acts: Record<Act, () => Promise<string>> = {
    end: async () => {
      const { body } = await answerOf(
        operate(h.hub, ['DELETE', `/pairings/${pairing.id}`], { token }),
      );
      return body.change === null ? 'gone' : 'done';
    },
    redeem: async () => {
      rotated = await tokenOf(redeem(h.hub, { code: pairingCode.code }));
      return rotated === undefined ? 'refused' : 'done';
    },
    replace: async () => {
      await issueBy(h, token);
      return 'done';
    },
    retoken: () => changeClient(REPLACE_TOKEN),
    revoke: () => withdrew(operate(h.hub, ['DELETE', `/devices/${issuer.id}`], { token })),
    ungrant: () => changeClient(REMOVE_GRANT),
    unpair: async () => (await unpair(h.db.sql, 'laptop-1')).kind,
    withdraw: async () => {
      const { body, status } = await answerOf(remove(h, token, pairingCode.id));
      if (status !== 200) {
        return String(body.code);
      }
      return body.change === null ? 'gone' : 'done';
    },
  };

  const lock = await h.db.sql.reserve();
  await lock`BEGIN`;
  await lock`SELECT 1 FROM pairing_codes WHERE system = 'laptop-1' FOR UPDATE`;
  const one = acts[first]();
  await lockWaits(h.db.sql, 1);
  const two = acts[second]();
  await lockWaits(h.db.sql, 2);
  await lock`COMMIT`;
  await lock.release();
  const said = [await one, await two];

  expect(h.errors).toEqual([]);
  // However late, a withdrawal of the first code changes nothing from here.
  const left = await waiting(h);
  await answerOf(remove(h, token, pairingCode.id));
  expect(await waiting(h)).toEqual(left);
  const tokens = { new: rotated ?? 'none', old: 'laptop-token' };
  const works: string[] = [];
  for (const [name, value] of Object.entries(tokens)) {
    // oxlint-disable-next-line no-await-in-loop -- one Report at a time.
    if ((await reports(h, value)) === 200) {
      works.push(name);
    }
  }
  return {
    codes: left.map(({ id }) => (id === pairingCode.id ? 'first' : 'new')),
    said,
    tokens: works,
  };
};

test.each([
  ['withdraw', 'replace', ['done', 'done'], ['new'], ['old']],
  ['replace', 'withdraw', ['done', 'gone'], ['new'], ['old']],
  ['withdraw', 'redeem', ['done', 'refused'], [], ['old']],
  ['redeem', 'withdraw', ['done', 'conflict'], [], ['new']],
  ['replace', 'redeem', ['done', 'refused'], ['new'], ['old']],
  ['redeem', 'replace', ['done', 'done'], ['new'], ['new']],
  ['withdraw', 'unpair', ['done', 'unpaired'], [], []],
  ['unpair', 'withdraw', ['unpaired', 'gone'], [], []],
  ['redeem', 'unpair', ['done', 'unpaired'], [], []],
  ['unpair', 'redeem', ['unpaired', 'refused'], [], []],
  ['replace', 'unpair', ['done', 'unpaired'], [], []],
  ['unpair', 'replace', ['unpaired', 'done'], ['new'], []],
  ['withdraw', 'end', ['done', 'done'], [], []],
  ['end', 'withdraw', ['done', 'gone'], [], []],
  ['redeem', 'end', ['done', 'gone'], [], ['new']],
  ['end', 'redeem', ['done', 'refused'], [], []],
  ['replace', 'end', ['done', 'done'], [], []],
  ['end', 'replace', ['done', 'done'], ['new'], []],
  ['revoke', 'redeem', ['done', 'refused'], [], ['old']],
  ['redeem', 'revoke', ['done', 'none'], [], ['new']],
  ['revoke', 'replace', ['done', 'done'], ['new'], ['old']],
  ['replace', 'revoke', ['done', 'none'], ['new'], ['old']],
  ['revoke', 'unpair', ['done', 'unpaired'], [], []],
  ['unpair', 'revoke', ['unpaired', 'none'], [], []],
  ['retoken', 'redeem', ['done', 'refused'], [], ['old']],
  ['redeem', 'retoken', ['done', 'none'], [], ['new']],
  ['ungrant', 'redeem', ['done', 'refused'], [], ['old']],
  ['redeem', 'ungrant', ['done', 'none'], [], ['new']],
] as const)(
  '%s then %s at once on one code leave one consistent pairing',
  async (first, second, said, codes, tokens) => {
    expect(await meet(first, second)).toEqual({
      codes: [...codes],
      said: [...said],
      tokens: [...tokens],
    });
  },
);

test('of two codes issued at once for a System without one, one waits and its record names the other', async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');

  const issued = await Promise.all([issueBy(h, token, 'nas-1'), issueBy(h, token, 'nas-1')]);

  const [left] = await waiting(h);
  const last = issued.find(({ pairingCode }) => pairingCode.id === left?.id);
  const lost = issued.find((other) => other !== last);
  expect(lost?.change.detail).toMatchObject({ replaced: null });
  expect(last?.change.detail).toMatchObject({ replaced: { id: lost?.pairingCode.id } });
  expect((await redeem(h.hub, { code: lost?.pairingCode.code })).status).toBe(400);
  expect((await redeem(h.hub, { code: last?.pairingCode.code })).status).toBe(200);
});

test("another System's expired code that a change holds keeps no code waiting", async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  const expired = await issueBy(h, token, 'server-1');
  h.clock.now = NOW + 10 * MINUTE;
  const lock = await h.db.sql.reserve();
  await lock`BEGIN`;
  await lock`SELECT 1 FROM pairing_codes WHERE system = 'server-1' FOR UPDATE`;

  const { pairingCode } = await issueBy(h, token);
  expect((await redeem(h.hub, { code: pairingCode.code })).status).toBe(200);

  expect(await waiting(h)).toEqual([{ id: expired.pairingCode.id, system: 'server-1' }]);
  await lock`COMMIT`;
  await lock.release();
});

test('codes issued, withdrawn, redeemed, cleared away and revoked with their issuer at once on several Systems never deadlock', async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  const systems = ['laptop-1', 'server-1', 'nas-1', 'pi-1'];
  for (let round = 0; round < 10; round += 1) {
    // oxlint-disable no-await-in-loop -- each round starts from the one before.
    const issuer = await approveDevice(h, `Issuer ${String(round)}`);
    const issued = await Promise.all(systems.map((system) => issueBy(h, issuer.token, system)));
    // Half the rounds find every code expired, so each request clears them all.
    h.clock.now += round % 2 === 0 ? 10 * MINUTE : MINUTE;
    const answers = await Promise.all([
      operate(h.hub, ['DELETE', `/devices/${issuer.id}`], { token }),
      ...issued.flatMap(({ pairingCode: { code, id, system } }) => [
        post(h, token, system),
        remove(h, token, id),
        redeem(h.hub, { code }),
      ]),
    ]);
    expect(answers.map(({ status }) => status)).not.toContain(503);
    const ended = await Promise.all(
      systems.flatMap((system) => [
        failure(unpair(h.db.sql, system)),
        answerOf(post(h, token, system)).then(({ status }) =>
          status === 200 ? undefined : status,
        ),
      ]),
    );
    expect(ended.filter((error) => error !== undefined)).toEqual([]);
    h.clock.elapsed += MINUTE;
    // oxlint-enable no-await-in-loop
  }
  expect(h.errors).toEqual([]);
});
