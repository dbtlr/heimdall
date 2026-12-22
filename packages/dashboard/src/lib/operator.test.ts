import { expect, test } from 'bun:test';

import { issueApproval, startHub } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import { ChangeRecordSchema } from '@heimdall/schema';
import { z } from 'zod';

import { hubCaller } from '../server/hub-call.ts';
import { operatorHandler } from '../server/operator.ts';
import { controlState, operatorSession } from './operator.ts';

const ORIGIN = 'https://heimdall.example';
const DeviceSchema = z.object({
  change: ChangeRecordSchema.nullable(),
  device: z.object({ id: z.string(), name: z.string() }),
});
const ChangeOnlySchema = z.object({ change: ChangeRecordSchema.nullable() });

// A browser on a dashboard in front of `upstream`: a cookie jar no page can
// read, storage that outlives a page load, and each page load's own session.
const browserTo = (upstream: (request: Request) => Promise<Response> | Response) => {
  const server = Bun.serve({ fetch: upstream, hostname: '127.0.0.1', port: 0 });
  const network = { hub: server.url as URL | undefined };
  const handler = operatorHandler({
    callHub: hubCaller({ hub: () => Promise.resolve(network.hub), onError: () => {} }),
    onError: () => {},
  });
  const requests: string[] = [];
  const bodies: string[] = [];
  let cookie: string | undefined;
  let kept: readonly string[] = [];
  let rereads = 0;
  const load = () =>
    operatorSession({
      fetch: async (path, init) => {
        requests.push(`${init.method ?? 'GET'} ${path}`);
        const headers = new Headers(init.headers);
        headers.set('origin', ORIGIN);
        headers.set('sec-fetch-site', 'same-origin');
        if (cookie !== undefined) {
          headers.set('cookie', cookie);
        }
        const response = await handler(new Request(new URL(path, ORIGIN), { ...init, headers }));
        cookie = response.headers.getSetCookie()[0]?.split(';')[0] ?? cookie;
        bodies.push(await response.clone().text());
        return response;
      },
      memory: {
        read: () => kept,
        write: (operations) => {
          kept = operations;
        },
      },
      reread: () => {
        rereads += 1;
      },
    });
  return {
    bodies,
    kept: () => kept,
    load,
    network,
    requests,
    rereads: () => rereads,
    token: () => cookie?.split('=')[1],
    [Symbol.asyncDispose]: () => server.stop(true),
  };
};

const inFrontOf = (h: Hub) => browserTo((request) => h.hub.fetch(request));

const approve = async (h: Hub, session: ReturnType<typeof operatorSession>, name = 'iPhone') => {
  const { code } = await issueApproval(h);
  return session.send({
    answers: DeviceSchema,
    body: { code, name },
    method: 'POST',
    path: '/devices',
  });
};

test('a reader becomes approved the moment its code is redeemed, and the next page load knows it', async () => {
  await using h = await startHub();
  await using b = inFrontOf(h);
  const page = b.load();
  expect(page.access()).toEqual({ kind: 'asking' });
  await page.ask();
  expect(page.access()).toEqual({ kind: 'reader', revoked: false });
  expect(controlState(page.access(), 'set_silence')).toBe('hidden');

  const sent = await approve(h, page);
  expect(sent).toMatchObject({ answer: { change: { operation: 'approve_device' } }, kind: 'done' });
  expect(page.access()).toMatchObject({ device: { name: 'iPhone' }, kind: 'approved' });
  expect(controlState(page.access(), 'set_silence')).toBe('usable');
  expect(controlState(page.access(), 'a_later_operation')).toBe('hidden');
  expect(b.rereads()).toBe(1);

  const next = b.load();
  expect(b.kept()).toContain('set_silence');
  await next.ask();
  expect(next.access()).toMatchObject({ device: { name: 'iPhone' }, kind: 'approved' });
  expect(b.bodies.join('')).not.toContain(b.token() ?? 'no token');
});

test('a refusal keeps its code and changes nothing, and a revoked browser is a reader once its request returns', async () => {
  await using h = await startHub();
  await using b = inFrontOf(h);
  const page = b.load();
  const sent = await approve(h, page);
  const id = sent.kind === 'done' ? sent.answer.device.id : '';
  const rename = (name: string) =>
    page.send({
      answers: DeviceSchema,
      body: { name },
      method: 'PUT',
      path: `/devices/${id}/name`,
    });
  const asked = b.requests.length;
  expect(await rename('')).toMatchObject({ code: 'invalid_name', kind: 'refused' });
  // Neither asked again nor read again: nothing changed.
  expect([b.requests.length - asked, b.rereads()]).toEqual([1, 1]);

  await h.db.sql`DELETE FROM approved_devices`;
  expect(await rename('Phone')).toEqual({
    code: 'unauthorized',
    error: 'This browser is no longer approved, so nothing changed.',
    kind: 'refused',
    retryAfterS: undefined,
  });
  expect(page.access()).toEqual({ kind: 'reader', revoked: true });
  expect(b.kept()).toEqual([]);
});

test('failed codes that pause redemption carry the wait', async () => {
  await using h = await startHub();
  await using b = inFrontOf(h);
  const page = b.load();
  const wrong = () =>
    page.send({
      answers: DeviceSchema,
      body: { code: 'ZZZZ-ZZZZ', name: 'x' },
      method: 'POST',
      path: '/devices',
    });
  for (let i = 0; i < 10; i += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await wrong()).toMatchObject({ code: 'invalid_code' });
  }
  expect(await wrong()).toMatchObject({ code: 'too_many_failed_codes', retryAfterS: 60 });
});

test('with the Hub unreachable, an approved browser keeps its controls disabled, a change is unknown, and a new page load agrees', async () => {
  await using h = await startHub();
  await using b = inFrontOf(h);
  const page = b.load();
  await approve(h, page);
  b.network.hub = undefined;

  const sent = await page.send({
    answers: ChangeOnlySchema,
    body: {},
    method: 'POST',
    path: '/approval-codes',
  });
  expect(sent.kind).toBe('unknown');
  expect(b.rereads()).toBe(2);
  expect(page.access().kind).toBe('unreachable');
  expect(controlState(page.access(), 'set_silence')).toBe('blocked');

  const next = b.load();
  await next.ask();
  expect(controlState(next.access(), 'set_silence')).toBe('blocked');

  b.network.hub = undefined;
  await using reader = inFrontOf(h);
  reader.network.hub = undefined;
  const other = reader.load();
  await other.ask();
  expect(controlState(other.access(), 'set_silence')).toBe('hidden');
});

test('a Hub that predates changes, and an answer that is not the Hub’s, are told apart', async () => {
  await using old = browserTo(() => new Response('Not found.', { status: 404 }));
  const page = old.load();
  await page.ask();
  expect(page.access()).toEqual({ kind: 'unsupported' });

  const garbled = operatorSession({
    fetch: () => Promise.resolve(Response.json({ change: 'not a record' })),
    memory: { read: () => [], write: () => {} },
    reread: () => {},
  });
  const sent = await garbled.send({ answers: ChangeOnlySchema, method: 'DELETE', path: '/x/1' });
  expect(sent.kind).toBe('unknown');
});

test('only the newest answer counts when two are out', async () => {
  const answers: ((response: Response) => void)[] = [];
  const session = operatorSession({
    fetch: () => {
      const { promise, resolve } = Promise.withResolvers<Response>();
      answers.push(resolve);
      return promise;
    },
    memory: { read: () => [], write: () => {} },
    reread: () => {},
  });
  const both = [session.ask(), session.ask()];
  const device = { id: '1', kind: 'device', name: 'iPhone' };
  answers[1]?.(Response.json({ caller: device, operations: [] }));
  answers[0]?.(Response.json({ caller: null, operations: [] }));
  await Promise.all(both);
  expect(session.access().kind).toBe('approved');
});
