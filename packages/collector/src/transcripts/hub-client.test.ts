import { describe, expect, test } from 'bun:test';

import { unreachableHub } from '../testing/fake-hub.ts';
import { transcriptHub } from './hub-client.ts';

type Seen = { auth: string | null; body: Uint8Array; offset: string | null; path: string };

const hubAnswering = (answer: () => Response) => {
  const seen: Seen[] = [];
  const server = Bun.serve({
    fetch: async (request) => {
      seen.push({
        auth: request.headers.get('authorization'),
        body: new Uint8Array(await request.arrayBuffer()),
        offset: request.headers.get('heimdall-offset'),
        path: new URL(request.url).pathname,
      });
      return answer();
    },
    hostname: '127.0.0.1',
    port: 0,
  });
  return {
    client: transcriptHub({ hub: new URL(`${server.url.href}prefix`), token: 'tok' }),
    seen,
    [Symbol.asyncDispose]: () => server.stop(true),
  };
};

const json = (status: number, body: unknown) => Response.json(body, { status });
const FILE = { path: 'projects/p/a.jsonl', source: 'claude-code' };

const openOk = () => json(201, { generation: 42, held: 0 });
const sendOk = () => json(200, { held: 120 });

describe('transcriptHub', () => {
  test('open sends bearer-authenticated JSON under URL prefix and classifies 201, 410, 422, 401/302, malformed, and unreachable', async () => {
    const state = { reply: openOk };
    await using h = hubAnswering(() => state.reply());

    expect(await h.client.open(FILE)).toEqual({ generation: 42, held: 0, kind: 'opened' });
    expect(h.seen[0]?.path).toBe('/prefix/api/v1/transcripts/generations');
    expect(h.seen[0]?.auth).toBe('Bearer tok');
    expect(JSON.parse(new TextDecoder().decode(h.seen[0]?.body))).toEqual(FILE);

    state.reply = () => new Response(null, { status: 410 });
    expect(await h.client.open(FILE)).toEqual({ kind: 'deleted' });

    state.reply = () => new Response('bad path', { status: 422 });
    expect(await h.client.open(FILE)).toEqual({ kind: 'refused', reason: 'Hub answered 422' });

    for (const status of [401, 302]) {
      state.reply = () => new Response('nope', { headers: { location: '/' }, status });
      // oxlint-disable-next-line no-await-in-loop -- sequential.
      expect(await h.client.open(FILE)).toEqual({
        kind: 'failed',
        reason: `Hub answered ${String(status)}`,
      });
    }

    state.reply = () => json(201, { generation: 'x' });
    expect((await h.client.open(FILE)).kind).toBe('failed');

    const dead = transcriptHub({ hub: new URL(unreachableHub()), token: 'tok' });
    expect((await dead.open(FILE)).kind).toBe('failed');
  });

  test('send posts bytes with heimdall-offset header and classifies 200, 409, 410, 404, 401, and 413/422', async () => {
    const body = new Uint8Array([1, 2, 3]);
    const state = { reply: sendOk };
    await using h = hubAnswering(() => state.reply());

    expect(await h.client.send({ body, generation: 42, offset: 100 })).toEqual({
      held: 120,
      kind: 'held',
    });
    expect(h.seen[0]?.path).toBe('/prefix/api/v1/transcripts/generations/42/chunks');
    expect(h.seen[0]?.offset).toBe('100');
    expect(h.seen[0]?.auth).toBe('Bearer tok');
    expect([...(h.seen[0]?.body ?? [])]).toEqual([1, 2, 3]);

    state.reply = () => json(409, { held: 7 });
    expect(await h.client.send({ body, generation: 42, offset: 100 })).toEqual({
      held: 7,
      kind: 'elsewhere',
    });

    state.reply = () => new Response(null, { status: 410 });
    expect(await h.client.send({ body, generation: 42, offset: 0 })).toEqual({ kind: 'deleted' });

    state.reply = () => new Response(null, { status: 404 });
    expect(await h.client.send({ body, generation: 42, offset: 0 })).toEqual({ kind: 'unknown' });

    state.reply = () => new Response(null, { status: 401 });
    expect((await h.client.send({ body, generation: 42, offset: 0 })).kind).toBe('failed');

    for (const status of [413, 422]) {
      state.reply = () => new Response(null, { status });
      // oxlint-disable-next-line no-await-in-loop -- sequential.
      expect((await h.client.send({ body, generation: 42, offset: 0 })).kind).toBe('refused');
    }
  });
});
