import { expect, test } from 'bun:test';

import { ChangeRecordSchema } from '@heimdall/schema';

import { deviceForToken, holdDeviceForToken, LAST_USE_STEP_MS } from './approvals.ts';
import { recordRefusal } from './change-records.ts';
import {
  answerOf,
  approveDevice,
  issue,
  issueApproval,
  NOW,
  operate,
  redeem,
  refusalOf,
  startHub,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';

const MINUTE = 60_000;
const ISSUE = ['POST', '/approval-codes'] as const;
const REDEEM = ['POST', '/devices'] as const;
const SELF = ['GET', '/self'] as const;

type Body = Record<string, unknown>;

const records = async (h: Hub) => {
  const rows: Body[] = await h.db.sql`
    SELECT actor_kind, actor_name, operation, target_kind, target_name, outcome, count
    FROM change_records ORDER BY id
  `;
  return rows;
};

const byNumber = (a: number, b: number) => a - b;

const issueWith = async (h: Hub, token: string) => {
  const { body, status } = await answerOf(operate(h.hub, ISSUE, { body: {}, token }));
  expect(status).toBe(200);
  return body.approvalCode as { code: string; expiresAt: string; id: string };
};

test('an approved device issues a code that a second browser redeems, and each change records who made it', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const approval = await issueWith(h, desk.token);
  expect(approval.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/u);
  expect(approval.expiresAt).toBe(new Date(NOW + 10 * MINUTE).toISOString());

  const { body, response, status } = await answerOf(
    operate(h.hub, REDEEM, { body: { code: approval.code.toLowerCase(), name: ' iPhone ' } }),
  );

  expect(status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(body.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  const phone = body.device as { id: string; name: string };
  expect(phone.name).toBe('iPhone');
  expect(ChangeRecordSchema.parse(body.change)).toMatchObject({
    actor: { id: phone.id, kind: 'device', name: 'iPhone' },
    detail: { issuedBy: { id: desk.id, kind: 'device', name: 'Desk Firefox' } },
    operation: 'approve_device',
    outcome: 'applied',
    target: { id: phone.id, kind: 'device', name: 'iPhone' },
  });
  expect((await answerOf(operate(h.hub, SELF, { token: String(body.token) }))).body).toEqual({
    caller: { id: phone.id, kind: 'device', name: 'iPhone' },
    operations: [
      'issue_approval_code',
      'withdraw_approval_code',
      'rename_device',
      'revoke_device',
      'create_client',
      'set_client_grants',
      'replace_client_token',
      'revoke_client',
      'set_silence',
      'clear_silence',
      'test_delivery',
      'issue_pairing_code',
      'withdraw_pairing_code',
      'unpair_system',
      'change_condition_limits',
      'change_delivery_settings',
      'change_prices',
      'change_retention',
      'release_setting',
      'purge_system',
    ],
  });
  expect((await records(h)).slice(2)).toMatchObject([
    { actor_name: 'Desk Firefox', operation: 'issue_approval_code', target_name: null },
    { actor_name: 'iPhone', operation: 'approve_device', target_name: 'iPhone' },
  ]);
});

test("a reader, a Collector's token and an unknown token change nothing and leave no record", async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const { id } = await issueApproval(h);
  const before = await records(h);
  const attempts = [
    [ISSUE, {}],
    [['DELETE', `/approval-codes/${id}`], undefined],
    [['PUT', `/devices/${desk.id}/name`], { name: 'Mine' }],
    [['DELETE', `/devices/${desk.id}`], undefined],
  ] as const;
  for (const token of [undefined, 'laptop-token', 'unknown']) {
    for (const [route, body] of attempts) {
      const options = { ...(body && { body }), ...(token !== undefined && { token }) };
      // oxlint-disable-next-line no-await-in-loop -- one request at a time.
      expect(await refusalOf(operate(h.hub, route, options))).toEqual([401, 'unauthorized']);
    }
  }
  expect(await records(h)).toEqual(before);

  expect((await answerOf(operate(h.hub, SELF))).body).toEqual({ caller: null, operations: [] });
  expect(await refusalOf(operate(h.hub, SELF, { token: 'laptop-token' }))).toEqual([
    401,
    'unauthorized',
  ]);
});

test('a code that is unknown, expired, used, replaced, withdrawn, or for Pairing approves nothing', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const attempt = (code: string) =>
    refusalOf(operate(h.hub, REDEEM, { body: { code, name: 'iPhone' } }));
  const invalid = [400, 'invalid_code'];

  const replaced = await issueWith(h, desk.token);
  const withdrawn = await issueWith(h, desk.token);
  expect(await attempt(replaced.code)).toEqual(invalid);
  const path = ['DELETE', `/approval-codes/${withdrawn.id}`] as const;
  expect((await answerOf(operate(h.hub, path, { token: desk.token }))).body.change).toMatchObject({
    operation: 'withdraw_approval_code',
    target: { id: withdrawn.id, kind: 'approval_code', name: null },
  });
  expect(await attempt(withdrawn.code)).toEqual(invalid);
  expect(await attempt('ZZZZ-ZZZZ')).toEqual(invalid);
  expect(await attempt('not a code')).toEqual(invalid);
  expect(await attempt(await issue(h, 'nas-1'))).toEqual(invalid);

  const used = await issueWith(h, desk.token);
  const redeemed = operate(h.hub, REDEEM, { body: { code: used.code, name: 'iPhone' } });
  expect((await redeemed).status).toBe(200);
  expect(await attempt(used.code)).toEqual(invalid);

  const expired = await issueWith(h, desk.token);
  expect((await redeem(h.hub, { code: expired.code })).status).toBe(400);
  h.clock.now = NOW + 10 * MINUTE;
  expect(await attempt(expired.code)).toEqual(invalid);
});

test('withdrawing a code again changes nothing, and withdrawing a used one says a device holds a token', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const withdraw = (id: string) =>
    operate(h.hub, ['DELETE', `/approval-codes/${id}`], { token: desk.token });
  const [waiting, other] = [await issueApproval(h), await issueWith(h, desk.token)];

  expect((await withdraw(waiting.id)).status).toBe(200);
  for (const id of [waiting.id, '999', 'x', '99999999999999999999']) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    const { body, status } = await answerOf(withdraw(id));
    expect([status, body]).toEqual([200, { change: null }]);
  }

  await operate(h.hub, REDEEM, { body: { code: other.code, name: 'iPhone' } });
  expect(await refusalOf(withdraw(other.id))).toEqual([409, 'conflict']);
});

test('a bad name leaves a good code waiting and uncounted, and only a good code learns that a name is taken', async () => {
  await using h = await startHub();
  await approveDevice(h, 'iPhone');
  const { code } = await issueApproval(h);
  const attempt = (given: string, name: string) =>
    refusalOf(operate(h.hub, REDEEM, { body: { code: given, name } }));

  for (let i = 0; i < 11; i += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await attempt(code, 'IPHONE')).toEqual([409, 'name_taken']);
  }
  expect(await attempt(code, 'a\u0007b')).toEqual([400, 'invalid_name']);
  expect(await attempt('ZZZZ-ZZZZ', 'IPHONE')).toEqual([400, 'invalid_code']);
  expect(await attempt('ZZZZ-ZZZZ', '')).toEqual([400, 'invalid_code']);
  expect((await operate(h.hub, REDEEM, { body: { code, name: 'iPad' } })).status).toBe(200);
});

test('10 failed codes in a minute pause redemption with one log line, apart from Pairing', async () => {
  await using h = await startHub();
  const { code } = await issueApproval(h);
  const pairing = await issue(h, 'nas-1');
  const failing = { body: { code: 'ZZZZ-ZZZZ', name: 'x' } };
  const failed = await Promise.all(
    Array.from({ length: 12 }, async () => (await operate(h.hub, REDEEM, failing)).status),
  );
  expect(failed.toSorted(byNumber)).toEqual([...Array(10).fill(400), 429, 429]);

  const { body, response } = await answerOf(
    operate(h.hub, REDEEM, { body: { code, name: 'iPhone' } }),
  );
  expect([response.status, body.code]).toEqual([429, 'too_many_failed_codes']);
  expect(response.headers.get('retry-after')).toBe('60');
  expect(h.warnings).toEqual([
    'Paused approval of browsers: 10 approval codes failed within a minute.',
  ]);
  expect((await redeem(h.hub, { code: pairing })).status).toBe(200);

  h.clock.elapsed += MINUTE;
  expect((await operate(h.hub, REDEEM, { body: { code, name: 'iPhone' } })).status).toBe(200);
});

test('a redemption another site can send without asking is invalid and never counts as a failed code', async () => {
  await using h = await startHub();
  const { code } = await issueApproval(h);
  for (let i = 0; i < 10; i += 1) {
    const plain = operate(h.hub, REDEEM, {
      body: '{"code":"AAAA-AAAA","name":"x"}',
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await refusalOf(plain)).toEqual([400, 'invalid_request']);
  }
  expect((await operate(h.hub, REDEEM, { body: { code, name: 'iPhone' } })).status).toBe(200);
});

test('a body of another shape or size is refused, and an unknown path or method is an unknown operation', async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  for (const body of ['{', '[]', '{"later":1}', `{"x":"${'y'.repeat(17_000)}"}`]) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await refusalOf(operate(h.hub, ISSUE, { body, token }))).toEqual([
      400,
      'invalid_request',
    ]);
  }
  const extra = { body: { code: 'ZZZZ-ZZZZ', later: 1, name: 'x' } };
  expect(await refusalOf(operate(h.hub, REDEEM, extra))).toEqual([400, 'invalid_request']);
  for (const route of [
    ['GET', ''],
    ['GET', '/approval-codes'],
    ['POST', '/silences'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await refusalOf(operate(h.hub, route, { token }))).toEqual([404, 'unknown_operation']);
  }
});

test('a device renames any device once, to a free name, and records the name it had', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const phone = await approveDevice(h, 'iPhone');
  const rename = (id: string, name: string) =>
    operate(h.hub, ['PUT', `/devices/${id}/name`], { body: { name }, token: desk.token });

  const { body } = await answerOf(rename(phone.id, 'Old phone'));
  expect(body).toMatchObject({
    change: { detail: { previousName: 'iPhone' }, target: { id: phone.id, name: 'Old phone' } },
    device: { id: phone.id, name: 'Old phone' },
  });
  expect((await answerOf(rename(phone.id, 'Old phone'))).body.change).toBeNull();
  expect((await answerOf(rename(phone.id, 'old phone'))).body.change).not.toBeNull();
  expect(await refusalOf(rename(phone.id, 'DESK firefox'))).toEqual([409, 'name_taken']);
  expect(await refusalOf(rename(phone.id, ' '))).toEqual([400, 'invalid_name']);
  expect(await refusalOf(rename('999', 'Free'))).toEqual([404, 'not_found']);
  expect(await refusalOf(rename('x', 'Free'))).toEqual([404, 'not_found']);
});

test('revoking a device refuses its next request, frees its name, and withdraws its waiting code but not its approvals', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const phone = await approveDevice(h, 'iPhone');
  const first = await issueWith(h, phone.token);
  const tablet = await answerOf(
    operate(h.hub, REDEEM, { body: { code: first.code, name: 'iPad' } }),
  );
  const waiting = await issueWith(h, phone.token);
  const revoke = () => operate(h.hub, ['DELETE', `/devices/${phone.id}`], { token: desk.token });

  expect((await answerOf(revoke())).body.change).toMatchObject({
    actor: { name: 'Desk Firefox' },
    operation: 'revoke_device',
    target: { id: phone.id, name: 'iPhone' },
  });
  expect((await answerOf(revoke())).body).toEqual({ change: null });

  expect(await refusalOf(operate(h.hub, SELF, { token: phone.token }))).toEqual([
    401,
    'unauthorized',
  ]);
  const redeemWaiting = operate(h.hub, REDEEM, { body: { code: waiting.code, name: 'x' } });
  expect(await refusalOf(redeemWaiting)).toEqual([400, 'invalid_code']);
  const { status } = await operate(h.hub, SELF, { token: String(tablet.body.token) });
  expect(status).toBe(200);
  await approveDevice(h, 'iPhone');
});

test('two redemptions of one code at once approve one device', async () => {
  await using h = await startHub();
  const { code } = await issueApproval(h);
  const answers = await Promise.all(
    ['iPhone', 'iPad', 'Desk Firefox', 'Kitchen'].map((name) =>
      answerOf(operate(h.hub, REDEEM, { body: { code, name } })),
    ),
  );
  expect(answers.map(({ status }) => status).toSorted(byNumber)).toEqual([200, 400, 400, 400]);
  expect(await h.db.sql`SELECT count(*)::int AS n FROM approved_devices`).toEqual([{ n: 1 }]);
});

test('a change waiting while its device is revoked changes nothing, and of two devices revoking each other one is left', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const phone = await approveDevice(h, 'iPhone');
  const lock = `SELECT pg_advisory_xact_lock(hashtext('heimdall-approvals'))`;
  let waiting: Promise<Response> | undefined;
  await h.db.sql.begin(async (tx) => {
    await tx.unsafe(lock);
    waiting = operate(h.hub, ISSUE, { body: {}, token: phone.token });
    // Past its first check of the token, and waiting for the lock this holds.
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- polls for the wait to begin.
      const [row]: { n: number }[] = await tx`
        SELECT count(*)::int AS n FROM pg_locks l JOIN pg_database d ON d.oid = l.database
        WHERE l.locktype = 'advisory' AND NOT l.granted AND d.datname = current_database()
      `;
      if (row?.n === 1) {
        break;
      }
      // oxlint-disable-next-line no-await-in-loop -- polls for the wait to begin.
      await Bun.sleep(5);
    }
    await tx`DELETE FROM approved_devices WHERE id = ${phone.id}::bigint`;
  });
  expect(await refusalOf(waiting!)).toEqual([401, 'unauthorized']);
  expect(await h.db.sql`SELECT id FROM approval_codes`).toHaveLength(0);

  // Two devices revoking each other at once: one is left, and one is refused.
  const other = await approveDevice(h, 'iPad');
  const statuses = await Promise.all([
    operate(h.hub, ['DELETE', `/devices/${other.id}`], { token: desk.token }),
    operate(h.hub, ['DELETE', `/devices/${desk.id}`], { token: other.token }),
  ]);
  expect(statuses.map(({ status }) => status).toSorted(byNumber)).toEqual([200, 401]);
  expect(await h.db.sql`SELECT count(*)::int AS n FROM approved_devices`).toEqual([{ n: 1 }]);
});

test('a change that holds its device keeps a revocation waiting until it ends', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const phone = await approveDevice(h, 'iPhone');
  let revoked = false;
  let revoking: Promise<void> | undefined;
  await h.db.sql.begin(async (tx) => {
    expect(await holdDeviceForToken(tx, phone.token)).toMatchObject({ name: 'iPhone' });
    revoking = (async () => {
      await operate(h.hub, ['DELETE', `/devices/${phone.id}`], { token: desk.token });
      revoked = true;
    })();
    await Bun.sleep(100);
    expect(revoked).toBe(false);
  });
  await revoking;
  expect(await deviceForToken(h.db.sql, phone.token)).toBeUndefined();
});

test("a device's last use is stored on its first request and then at most once an hour", async () => {
  await using h = await startHub();
  const { token } = await approveDevice(h, 'iPhone');
  const lastUse = async () => {
    const [row]: { at: Date | null }[] = await h.db
      .sql`SELECT last_used_at AS at FROM approved_devices`;
    return row?.at?.getTime();
  };
  expect(await lastUse()).toBeUndefined();
  await operate(h.hub, SELF, { token });
  expect(await lastUse()).toBe(NOW);
  h.clock.now = NOW + LAST_USE_STEP_MS - 1;
  await operate(h.hub, SELF, { token });
  expect(await lastUse()).toBe(NOW);
  h.clock.now += 1;
  await operate(h.hub, SELF, { token });
  expect(await lastUse()).toBe(NOW + LAST_USE_STEP_MS);
});

test('refusals of one caller and operation share one record for the UTC day', async () => {
  await using h = await startHub();
  const refuse = (id: string, now: number) =>
    recordRefusal(h.db.sql, {
      actor: { id, kind: 'client', name: 'agent' },
      now,
      operation: 'revoke_device',
      reason: 'This caller cannot make that change.',
    });
  await refuse('1', NOW);
  await refuse('1', NOW + MINUTE);
  await refuse('2', NOW);
  await refuse('1', NOW + 24 * 60 * MINUTE);
  const rows: { actor_id: string; count: number; last_at: Date; target_kind: string | null }[] =
    await h.db.sql`SELECT actor_id, count, last_at, target_kind FROM change_records ORDER BY id`;
  expect(rows.map((row) => [row.actor_id, row.count, row.last_at.getTime() - NOW])).toEqual([
    ['1', 2, MINUTE],
    ['2', 1, 0],
    ['1', 1, 24 * 60 * MINUTE],
  ]);
  expect(rows.every((row) => row.target_kind === null)).toBe(true);
});

test('no token or code is stored, answered in an error, or logged when the database fails', async () => {
  await using h = await startHub({ fresh: true });
  const { token } = await approveDevice(h, 'iPhone');
  const { code } = await issueWith(h, token);
  const stored = JSON.stringify([
    await h.db.sql`SELECT * FROM approved_devices`,
    await h.db.sql`SELECT * FROM approval_codes`,
    await h.db.sql`SELECT * FROM change_records`,
  ]);
  await h.db
    .sql`ALTER TABLE approved_devices ADD CONSTRAINT refuse CHECK (name <> 'Kitchen') NOT VALID`;
  const { body, status } = await answerOf(
    operate(h.hub, REDEEM, { body: { code, name: 'Kitchen' } }),
  );
  expect([status, body.code]).toEqual([503, 'unavailable']);
  const said = JSON.stringify([body, h.errors.map(String), h.warnings]);
  for (const secret of [token, code, code.replace('-', '')]) {
    expect(stored).not.toContain(secret);
    expect(said).not.toContain(secret);
  }
  expect(said).not.toContain('Kitchen');
  // The failed redemption spent nothing.
  expect((await operate(h.hub, REDEEM, { body: { code, name: 'iPad' } })).status).toBe(200);
});
