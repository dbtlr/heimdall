import { expect, test } from 'bun:test';

import { approveDevice, issueApproval, NOW, startHub } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import { PairingCodeIssuedSchema, SystemUnpairedSchema } from '@heimdall/schema';

import { hubCaller } from './hub-call.ts';
import { operatorHandler } from './operator.ts';

const PAGE = 'https://heimdall.example';
const SECURE = '__Secure-heimdall-device';
const PLAIN = 'heimdall-device';

type Upstream = (request: Request) => Promise<Response> | Response;

const handlerFor = (input: Parameters<typeof hubCaller>[0]) =>
  operatorHandler({ callHub: hubCaller(input), onError: input.onError });

// The dashboard's handler in front of `upstream` over loopback. `reached`
// holds each request the upstream got, and `errors` what the handler reported.
const dashboardTo = (upstream: Upstream, { timeoutMs = 5000 }: { timeoutMs?: number } = {}) => {
  const reached: Request[] = [];
  const errors: string[] = [];
  const server = Bun.serve({
    fetch: (request) => {
      reached.push(request.clone());
      return upstream(request);
    },
    hostname: '127.0.0.1',
    port: 0,
  });
  const handler = handlerFor({
    hub: () => Promise.resolve(server.url),
    onError: (message) => errors.push(message),
    timeoutMs,
  });
  // A request as a page of the dashboard at `origin` sends it.
  const send = async (
    [method, path]: readonly [method: string, path: string],
    {
      body,
      cookie,
      headers,
      origin = PAGE,
    }: {
      body?: unknown;
      cookie?: string;
      headers?: Record<string, string>;
      origin?: string;
    } = {},
  ) => {
    const response = await handler(
      new Request(`http://127.0.0.1:3000/api/v1/operator${path}`, {
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(cookie === undefined ? {} : { cookie }),
          ...(method === 'GET' ? {} : { origin, 'sec-fetch-site': 'same-origin' }),
          ...headers,
        },
        method,
      }),
    );
    return {
      body: (await response.json()) as Record<string, unknown>,
      cookies: response.headers.getSetCookie(),
      response,
      status: response.status,
    };
  };
  return {
    errors,
    reached,
    send,
    [Symbol.asyncDispose]: () => server.stop(true),
  };
};

const inFrontOf = (h: Hub) => dashboardTo((request) => h.hub.fetch(request));

test('redeeming a code sets the device cookie without showing the token, and the cookie then authorizes changes', async () => {
  await using h = await startHub();
  await using d = inFrontOf(h);
  const { code } = await issueApproval(h);

  const redeemed = await d.send(['POST', '/devices'], { body: { code, name: 'iPhone' } });

  expect(redeemed.status).toBe(200);
  expect(redeemed.body).toMatchObject({ device: { name: 'iPhone' } });
  expect(redeemed.body).not.toHaveProperty('token');
  expect(redeemed.cookies).toHaveLength(1);
  const token = /^__Secure-heimdall-device=(?<token>[\w-]{43}); /u.exec(redeemed.cookies[0] ?? '')
    ?.groups?.token;
  expect(redeemed.cookies).toEqual([
    `${SECURE}=${token ?? ''}; Path=/api/v1/operator; Max-Age=34560000; HttpOnly; SameSite=Strict; Secure`,
  ]);
  expect(JSON.stringify(redeemed.body)).not.toContain(token ?? 'no token');
  expect(redeemed.response.headers.get('cache-control')).toBe('no-store');

  const cookie = `theme=dark; ${SECURE}=${token ?? ''}`;
  const self = await d.send(['GET', '/self'], { cookie });
  expect(self.body).toMatchObject({ caller: { kind: 'device', name: 'iPhone' } });
  expect(self.cookies).toEqual(redeemed.cookies);
  const issued = await d.send(['POST', '/approval-codes'], { body: {}, cookie });
  expect(issued.status).toBe(200);
  expect(issued.cookies).toEqual([]);
});

test('a new client’s token is shown to the page that created it, and leaves its cookie alone', async () => {
  await using h = await startHub();
  await using d = inFrontOf(h);
  const { token } = await approveDevice(h, 'iPhone');
  const cookie = `${SECURE}=${token}`;
  const created = await d.send(['POST', '/clients'], { body: { name: 'agent' }, cookie });
  const client = created.body.client as { id: string };
  const replaced = await d.send(['POST', `/clients/${client.id}/token`], { body: {}, cookie });
  for (const { body, cookies, response, status } of [created, replaced]) {
    expect([status, cookies]).toEqual([200, []]);
    expect(body.token).toMatch(/^[\w-]{43}$/u);
    expect(response.headers.get('cache-control')).toBe('no-store');
  }
  // As a cookie, a client's token still names the client, with none of the device's authority.
  const posing = { cookie: `${SECURE}=${String(replaced.body.token)}` };
  expect((await d.send(['GET', '/self'], posing)).body).toMatchObject({
    caller: { kind: 'client', name: 'agent' },
    operations: [],
  });
  const refused = await d.send(['POST', '/clients'], { ...posing, body: { name: 'other' } });
  expect([refused.status, refused.body.code]).toEqual([403, 'forbidden']);
});

test('over plain HTTP the cookie has its other name and no Secure attribute', async () => {
  await using h = await startHub();
  await using d = inFrontOf(h);
  const { code } = await issueApproval(h);
  const { cookies } = await d.send(['POST', '/devices'], {
    body: { code, name: 'iPhone' },
    headers: { 'x-forwarded-proto': 'https' },
    origin: 'http://127.0.0.1:3000',
  });
  expect(cookies[0]).toMatch(
    /^heimdall-device=[\w-]{43}; Path=\/api\/v1\/operator; Max-Age=34560000; HttpOnly; SameSite=Strict$/u,
  );
});

test('the secure cookie wins whatever the order, and a refused request deletes no cookie', async () => {
  await using h = await startHub();
  await using d = inFrontOf(h);
  const { token } = await approveDevice(h, 'iPhone');
  for (const cookie of [`${PLAIN}=old; ${SECURE}=${token}`, `${SECURE}=${token}; ${PLAIN}=old`]) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    const { body } = await d.send(['GET', '/self'], { cookie });
    expect(body).toMatchObject({ caller: { name: 'iPhone' } });
  }

  const revoked = await d.send(['GET', '/self'], { cookie: `${PLAIN}=revoked` });
  // Another dashboard on this host name can have set it, so it is not this one's to delete.
  expect([revoked.status, revoked.cookies]).toEqual([401, []]);

  const reader = await d.send(['POST', '/approval-codes'], { body: {} });
  expect([reader.status, reader.cookies]).toEqual([401, []]);
  const self = await d.send(['GET', '/self']);
  expect([self.status, self.body, self.cookies]).toEqual([
    200,
    { caller: null, operations: [] },
    [],
  ]);
});

test('a change from another site is refused before it reaches the Hub, even with the cookie', async () => {
  await using h = await startHub();
  await using d = inFrontOf(h);
  const { id, token } = await approveDevice(h, 'iPhone');
  for (const headers of [
    { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
    { origin: 'https://other.heimdall.example', 'sec-fetch-site': 'same-site' },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    const refused = await d.send(['DELETE', `/devices/${id}`], {
      cookie: `${SECURE}=${token}`,
      headers,
    });
    expect([refused.status, refused.body.code, refused.cookies]).toEqual([403, 'cross_origin', []]);
  }
  expect(d.reached).toHaveLength(0);
});

test('only the cookie names the caller, and nothing else of the browser’s request goes on', async () => {
  await using h = await startHub();
  await using d = inFrontOf(h);
  const { token } = await approveDevice(h, 'iPhone');
  const refused = await d.send(['POST', '/approval-codes'], {
    body: {},
    headers: { authorization: `Bearer ${token}`, 'x-other': 'kept back' },
  });
  expect(refused.status).toBe(401);
  await d.send(['GET', '/self?next=1'], { cookie: `${SECURE}=${token}; theme=dark` });
  const last = d.reached.at(-1);
  expect(new URL(last?.url ?? '').search).toBe('');
  // Only a preview's question is in its query.
  await d.send(['GET', '/retention-preview?rawVitalsDays=7']);
  expect(new URL(d.reached.at(-1)?.url ?? '').search).toBe('?rawVitalsDays=7');
  const odd = await d.send(['GET', '/retention-preview?rawVitalsDays=%2F7']);
  expect(odd.status).toBe(404);
  expect(last?.headers.get('cookie')).toBeNull();
  expect(d.reached.every((request) => !request.headers.has('x-other'))).toBe(true);
});

test('a path outside the operator API or a method it lacks goes nowhere', async () => {
  await using d = dashboardTo(() => Response.json({}));
  for (const [method, path] of [
    ['GET', '/..%2f..%2freports'],
    ['GET', '/'],
    ['PATCH', '/devices/1'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    const { body, status } = await d.send([method, path]);
    expect([status, body.code]).toEqual([404, 'unknown_operation']);
  }
  expect(d.reached).toHaveLength(0);
});

test('a Hub that predates the operator API is told apart from one that cannot be reached', async () => {
  await using old = dashboardTo(() => new Response('Not found.', { status: 404 }));
  const cookie = `${SECURE}=token`;
  const answered = await old.send(['GET', '/self'], { cookie });
  expect([answered.status, answered.body.code, answered.cookies]).toEqual([
    404,
    'unknown_operation',
    [],
  ]);

  const unusable: Upstream[] = [
    () => new Response('<h1>Bad gateway</h1>', { status: 502 }),
    () => new Response('Sign in', { status: 401 }),
    () => Response.redirect('http://127.0.0.1:1/', 302),
    () => new Response('ok'),
    async () => {
      await Bun.sleep(2000);
      return Response.json({});
    },
  ];
  for (const upstream of unusable) {
    // oxlint-disable-next-line no-await-in-loop -- one Hub at a time.
    await using d = dashboardTo(upstream, { timeoutMs: 200 });
    // oxlint-disable-next-line no-await-in-loop -- one Hub at a time.
    const refused = await d.send(['GET', '/self'], { cookie });
    expect([refused.status, refused.body.code, refused.cookies]).toEqual([
      502,
      'hub_unreachable',
      [],
    ]);
    expect(d.errors).toHaveLength(1);
    expect(d.errors.join('')).not.toContain('token');
  }

  const said: string[] = [];
  const stopped = handlerFor({
    hub: () => Promise.resolve(new URL('http://127.0.0.1:1/')),
    onError: (message) => said.push(message),
  });
  expect((await stopped(new Request('http://127.0.0.1:3000/api/v1/operator/self'))).status).toBe(
    502,
  );
  expect(said).toEqual(['The Hub did not answer: ECONNREFUSED.']);

  const nowhere = handlerFor({ hub: () => Promise.resolve(undefined), onError: () => {} });
  const response = await nowhere(new Request('http://127.0.0.1:3000/api/v1/operator/self'));
  expect([response.status, ((await response.json()) as { code: string }).code]).toEqual([
    502,
    'hub_unreachable',
  ]);
});

test('the Hub’s pause reaches the browser with its wait', async () => {
  await using h = await startHub();
  await using d = inFrontOf(h);
  const wrong = { body: { code: 'ZZZZ-ZZZZ', name: 'x' } };
  for (let i = 0; i < 10; i += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect((await d.send(['POST', '/devices'], wrong)).status).toBe(400);
  }
  const { body, response, status } = await d.send(['POST', '/devices'], wrong);
  expect([status, body.code, response.headers.get('retry-after')]).toEqual([
    429,
    'too_many_failed_codes',
    '60',
  ]);
});

test('an approved browser sets a silence and clears it, and one that is not approved changes nothing', async () => {
  await using h = await startHub();
  await using d = inFrontOf(h);
  const { id, token } = await approveDevice(h, 'iPhone');
  const cookie = `${SECURE}=${token}`;
  const until = new Date(NOW + 3_600_000).toISOString();
  const path = ['PUT', '/systems/laptop-1/silence'] as const;

  expect((await d.send(path, { body: { until } })).body.code).toBe('unauthorized');
  const { body } = await d.send(path, { body: { until }, cookie });
  expect(body.silence).toMatchObject({ setBy: { id, kind: 'device', name: 'iPhone' }, until });
  const silence = body.silence as { id: string };
  const cleared = await d.send(['DELETE', `/silences/${silence.id}`], { cookie });
  expect(cleared.body.change).toMatchObject({ operation: 'clear_silence' });
});

test('an approved browser issues a Pairing code and withdraws it, and one that is not approved gets none', async () => {
  await using h = await startHub();
  await using d = inFrontOf(h);
  const { token } = await approveDevice(h, 'iPhone');
  const cookie = `${SECURE}=${token}`;
  const body = { system: 'nas-1' };

  expect((await d.send(['POST', '/pairing-codes'], { body })).body.code).toBe('unauthorized');
  const issued = await d.send(['POST', '/pairing-codes'], { body, cookie });
  expect(issued.response.headers.get('cache-control')).toBe('no-store');
  const { pairingCode } = PairingCodeIssuedSchema.parse(issued.body);
  const path = `/pairing-codes/${pairingCode.id}`;
  const withdrawn = await d.send(['DELETE', path], { cookie });
  expect(withdrawn.body.change).toMatchObject({ operation: 'withdraw_pairing_code' });
  expect(d.errors).toEqual([]);
});

test('an approved browser unpairs a System by its pairing, and one that is not approved ends nothing', async () => {
  await using h = await startHub();
  await using d = inFrontOf(h);
  const { token } = await approveDevice(h, 'iPhone');
  const [pairing] = await h.db.sql`
    SELECT id::text FROM paired_systems WHERE system = 'laptop-1'`;
  const route = ['DELETE', `/pairings/${pairing.id}`] as const;

  expect((await d.send(route)).body.code).toBe('unauthorized');
  const { body } = await d.send(route, { cookie: `${SECURE}=${token}` });
  expect(SystemUnpairedSchema.parse(body).change).toMatchObject({
    actor: { name: 'iPhone' },
    operation: 'unpair_system',
  });
  expect(d.errors).toEqual([]);
});
