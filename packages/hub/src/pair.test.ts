import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';

import { unpair } from './pairing.ts';
import {
  issue,
  issueCode,
  listSystems,
  NOW,
  push,
  redeem,
  report,
  startHub,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';

const MINUTE = 60_000;

const sha256 = (text: string) => createHash('sha256').update(text).digest();

// Redeems `code` and answers the System and token, failing the test otherwise.
const pairWith = async (h: Hub, code: string) => {
  const response = await redeem(h.hub, { code });
  expect(response.status).toBe(200);
  return (await response.json()) as { system: string; token: string };
};

const FAILURE = { error: 'invalid or expired code' };

// Asserts the one answer every failed redemption gets: status, every header, and body.
const expectFailure = async (response: Response) => {
  expect(response.status).toBe(400);
  expect([...response.headers]).toEqual([['content-type', 'application/json;charset=utf-8']]);
  expect(await response.text()).toBe(JSON.stringify(FAILURE));
};

test('a code has a 10-minute expiry, redeems normalized with no-store, and authenticates Reports without listing early', async () => {
  await using h = await startHub();
  const issued = await issueCode(h.db.sql, { now: NOW, system: 'desktop-1' });
  expect(issued.expiresAt).toBe(NOW + 10 * MINUTE);

  const normalized = ` ${issued.code.slice(0, 4).toLowerCase()}-${issued.code.slice(4)}\n`;
  const response = await redeem(h.hub, { code: normalized });

  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const { system, token } = (await response.json()) as { system: string; token: string };
  expect(system).toBe('desktop-1');
  // 32 random bytes, base64url without padding.
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  expect(await listSystems(h.db.sql)).toEqual([]);
  expect((await push(h.hub, report('desktop-1', [NOW]), { token })).status).toBe(200);
});

test('the Hub keeps only the hashes of codes and tokens', async () => {
  await using h = await startHub();
  const code = await issue(h, 'desktop-1');
  const pending = await h.db.sql`SELECT * FROM pairing_codes WHERE system = 'desktop-1'`;
  expect(pending).toHaveLength(1);
  expect(JSON.stringify(pending)).not.toContain(code);
  expect(Buffer.from(pending[0].code_hash)).toEqual(sha256(code));

  const { token } = await pairWith(h, code);

  const paired = await h.db.sql`SELECT * FROM paired_systems WHERE system = 'desktop-1'`;
  expect(paired).toHaveLength(1);
  expect(JSON.stringify(paired)).not.toContain(token);
  expect(Buffer.from(paired[0].token_hash)).toEqual(sha256(token));
});

test("a code redeems once, and a later code replaces only that System's earlier code", async () => {
  await using h = await startHub();
  const first = await issue(h, 'desktop-1');
  const other = await issue(h, 'desktop-2');
  const second = await issue(h, 'desktop-1');

  await expectFailure(await redeem(h.hub, { code: first }));
  expect((await pairWith(h, second)).system).toBe('desktop-1');
  // Single-use: a second redemption of the same code fails.
  await expectFailure(await redeem(h.hub, { code: second }));
  expect((await pairWith(h, other)).system).toBe('desktop-2');
});

test('a code redeems until 10 minutes after it was issued, and not from then on', async () => {
  await using h = await startHub();
  const kept = await issue(h, 'desktop-1');
  const late = await issue(h, 'desktop-2');

  h.clock.now = NOW + 10 * MINUTE - 1;
  await pairWith(h, kept);
  h.clock.now = NOW + 10 * MINUTE;

  await expectFailure(await redeem(h.hub, { code: late }));
});

test('malformed, unknown, and non-JSON redemption bodies all fail with the uniform response', async () => {
  await using h = await startHub();
  const bodies: unknown[] = [
    { code: 'not-a-code' },
    { code: 'ZZZZ-ZZZZ' },
    {},
    '{"code":',
    '',
    '["ZZZZ-ZZZZ"]',
    'null',
  ];

  for (const body of bodies) {
    // oxlint-disable-next-line no-await-in-loop -- 7 failures stay under the 10/min cap.
    await expectFailure(await redeem(h.hub, body));
  }
});

test('oversized bodies and mismatched Content-Length headers fail uniformly without spending a live code', async () => {
  await using h = await startHub();
  const code = await issue(h, 'desktop-1');
  const oversized = { code, padding: 'x'.repeat(2048) };

  await expectFailure(await redeem(h.hub, oversized));

  const body = JSON.stringify(oversized);
  for (const length of ['999999', '4']) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    const response = await h.hub.fetch(
      new Request('http://hub.test/api/v1/pair', {
        body,
        headers: { 'content-length': length, 'content-type': 'application/json' },
        method: 'POST',
      }),
    );
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    await expectFailure(response);
  }

  expect((await pairWith(h, code)).system).toBe('desktop-1');
});

// Fails `n` redemptions with a code no System holds.
const failTimes = async (h: Hub, n: number) => {
  for (let i = 0; i < n; i += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each failure lands before the next.
    await expectFailure(await redeem(h.hub, { code: 'ZZZZ-ZZZZ' }));
  }
};

test('after 10 failed redemptions in a minute, the Hub refuses even a good code without spending it', async () => {
  await using h = await startHub();
  const code = await issue(h, 'desktop-1');
  await failTimes(h, 10);

  const refused = await redeem(h.hub, { code });

  expect(refused.status).toBe(429);
  expect(refused.headers.get('retry-after')).toBe('60');
  expect(await refused.json()).toEqual({ error: 'too many failed codes; try again later' });
  h.clock.elapsed += MINUTE;
  expect((await pairWith(h, code)).system).toBe('desktop-1');
});

test('the failure cap rolls per failure and excludes successful redemptions', async () => {
  await using h = await startHub();
  await failTimes(h, 5);
  for (const system of ['desktop-1', 'desktop-2']) {
    // oxlint-disable-next-line no-await-in-loop -- one pairing at a time.
    await pairWith(h, await issue(h, system));
  }
  h.clock.elapsed = 30_000;
  await failTimes(h, 5);
  expect((await redeem(h.hub, { code: 'ZZZZ-ZZZZ' })).status).toBe(429);

  h.clock.elapsed = MINUTE;
  await failTimes(h, 5);

  const refused = await redeem(h.hub, { code: 'ZZZZ-ZZZZ' });
  expect(refused.status).toBe(429);
  expect(refused.headers.get('retry-after')).toBe('30');
});

// The window runs on a monotonic clock, so a wall clock stepped by NTP or an
// operator neither extends nor shortens a lockout.
test('wall-clock jumps forward or backward neither shorten nor extend the lockout', async () => {
  await using h = await startHub();
  const code = await issue(h, 'desktop-1');
  await failTimes(h, 10);

  h.clock.now = NOW + 60 * MINUTE;
  expect((await redeem(h.hub, { code: 'ZZZZ-ZZZZ' })).status).toBe(429);

  h.clock.now = NOW - 60 * MINUTE;
  h.clock.elapsed += MINUTE;
  expect((await pairWith(h, code)).system).toBe('desktop-1');
});

test('redemptions in flight at once count against the cap together', async () => {
  await using h = await startHub();

  const responses = await Promise.all(
    Array.from({ length: 15 }, () => redeem(h.hub, { code: 'ZZZZ-ZZZZ' })),
  );

  const statuses = responses.map((r) => r.status).toSorted((a, b) => a - b);
  expect(statuses).toEqual([...Array(10).fill(400), ...Array(5).fill(429)]);
});

test('pairing again rotates the token: the old one works until the new code is redeemed', async () => {
  await using h = await startHub();
  const code = await issue(h, 'laptop-1');
  expect((await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' })).status).toBe(
    200,
  );

  const { token } = await pairWith(h, code);

  expect(
    (await push(h.hub, report('laptop-1', [NOW + 15_000]), { token: 'laptop-token' })).status,
  ).toBe(403);
  expect((await push(h.hub, report('laptop-1', [NOW + 15_000]), { token })).status).toBe(200);
});

test("unpairing revokes only that System's token and keeps its history", async () => {
  await using h = await startHub();
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });

  expect(await unpair(h.db.sql, 'laptop-1')).toEqual({ revoked: true, withdrawn: false });

  expect((await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' })).status).toBe(
    403,
  );
  expect((await listSystems(h.db.sql)).find((s) => s.name === 'laptop-1')).toMatchObject({
    lastSeenAt: NOW,
    paired: false,
  });
  expect((await push(h.hub, report('server-1', [NOW]), { token: 'server-token' })).status).toBe(
    200,
  );
});

test('unpairing withdraws a pending code and is a no-op for an unpaired System', async () => {
  await using h = await startHub();
  const code = await issue(h, 'desktop-1');

  expect(await unpair(h.db.sql, 'desktop-1')).toEqual({ revoked: false, withdrawn: true });
  await expectFailure(await redeem(h.hub, { code }));
  expect(await unpair(h.db.sql, 'desktop-1')).toEqual({ revoked: false, withdrawn: false });
});

test('issuing and redeeming clear away expired codes', async () => {
  await using h = await startHub();
  await issue(h, 'desktop-1');
  await issue(h, 'desktop-2');
  h.clock.now = NOW + 10 * MINUTE;
  await issue(h, 'desktop-3');

  const codes = await h.db.sql`SELECT system FROM pairing_codes ORDER BY system`;
  expect(codes).toEqual([{ system: 'desktop-3' }]);

  h.clock.now = NOW + 20 * MINUTE;
  await redeem(h.hub, { code: 'ZZZZ-ZZZZ' });
  const remaining: unknown[] = await h.db.sql`SELECT system FROM pairing_codes`;
  expect(remaining).toEqual([]);
});
