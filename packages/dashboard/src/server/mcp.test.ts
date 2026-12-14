import { expect, test } from 'bun:test';

import { NOW, push, report, startHub, timeline, unpair } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import { FleetHealthReadSchema } from '@heimdall/schema';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { SQL } from 'bun';

import { Route } from '../routes/mcp.ts';
import { readFleetGlance } from './fleet-overview.ts';
import { mcpHandler } from './mcp.ts';

const MINUTE = 60_000;

const { addCondition } = timeline(NOW);

const iso = (ms: number) => new Date(ms).toISOString();

const hear = async (h: Hub, system: string, receivedAt = NOW) => {
  h.clock.now = receivedAt;
  const response = await push(h.hub, report(system, [receivedAt]), {
    token: `${system.split('-')[0]}-token`,
  });
  expect(response.status).toBe(200);
};

// An MCP client connected over loopback to `answer`, as a client reaches the
// dashboard.
const connectThrough = async (answer: (request: Request) => Promise<Response>) => {
  const server = Bun.serve({ fetch: answer, hostname: '127.0.0.1', port: 0 });
  const url = new URL('/mcp', server.url);
  const client = new Client({ name: 'heimdall-test', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(url));
  return {
    client,
    url,
    [Symbol.asyncDispose]: async () => {
      await client.close();
      await server.stop(true);
    },
  };
};

// A client of the dashboard's MCP handler reading `database` at `NOW`.
// `errors` holds what the handler reported.
const connect = async (database: () => Promise<SQL>) => {
  const errors: unknown[] = [];
  const handler = mcpHandler({ database, now: () => NOW, onError: (error) => errors.push(error) });
  const connected = await connectThrough((request) => handler.fetch(request));
  return {
    client: connected.client,
    errors,
    url: connected.url,
    [Symbol.asyncDispose]: () => connected[Symbol.asyncDispose](),
  };
};

const connectTo = (h: Hub) => connect(() => Promise.resolve(h.db.sql));

const textOf = (result: Awaited<ReturnType<Client['callTool']>>) =>
  result.content.map((part) => (part.type === 'text' ? part.text : '')).join('');

// The tool's answer to `input`, which must be one the contract's schema takes.
const health = async (client: Client, input: Record<string, unknown> = {}) => {
  const result = await client.callTool({ arguments: input, name: 'fleet_health' });
  expect(result.isError ?? false).toBe(false);
  const answer = FleetHealthReadSchema.parse(result.structuredContent);
  expect(JSON.parse(textOf(result))).toEqual(answer);
  return answer;
};

test('an alert is read with its System, level and reason, as the fleet glance holds it', async () => {
  await using h = await startHub();
  await hear(h, 'server-1');
  const id = await addCondition(h.db.sql, {
    kind: 'low_disk',
    level: 'alert',
    raisedAt: -1800,
    reason: '4.1 GiB free of 100.0 GiB (4.1%).',
    subject: '/',
    system: 'server-1',
  });
  await using mcp = await connectTo(h);

  const answer = await health(mcp.client);

  expect(answer.now).toBe(iso(NOW));
  expect(answer.systems.find(({ system }) => system === 'server-1')).toEqual({
    conditions: [
      {
        evidence: 'current',
        evidenceAt: iso(NOW),
        id,
        kind: 'low_disk',
        level: 'alert',
        raisedAt: iso(NOW - 30 * MINUTE),
        reason: '4.1 GiB free of 100.0 GiB (4.1%).',
        subject: '/',
      },
    ],
    evidenceGaps: [],
    lastSeenAt: iso(NOW),
    open: { alert: 1, note: 0, warning: 0 },
    silencedUntil: null,
    sleeps: false,
    status: 'needs_you',
    system: 'server-1',
    vitalsAt: iso(NOW),
  });
  const glance = await readFleetGlance(h.db.sql, { now: NOW, unpaired: false });
  expect(
    answer.systems.map(({ lastSeenAt, status, system }) => ({ lastSeenAt, status, system })),
  ).toEqual(
    glance.lanes
      .toSorted((a, b) => Number(b.status === 'needs_you') - Number(a.status === 'needs_you'))
      .map((lane) => ({
        lastSeenAt: lane.lastSeenAt === undefined ? null : iso(lane.lastSeenAt),
        status: lane.status,
        system: lane.name,
      })),
  );
});

test('the server offers one read-only tool, and no resource or prompt', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h);

  const { tools } = await mcp.client.listTools();

  expect(tools.map(({ name }) => name)).toEqual(['fleet_health']);
  expect(tools[0]?.annotations).toMatchObject({ destructiveHint: false, readOnlyHint: true });
  expect(Object.keys(mcp.client.getServerCapabilities() ?? {})).toEqual(['tools']);
  expect(mcp.client.getServerVersion()?.name).toBe('heimdall');
});

test('a System the Hub has never heard from reads never_seen with no Last seen, not up', async () => {
  await using h = await startHub();
  await hear(h, 'server-1');
  await using mcp = await connectTo(h);

  const answer = await health(mcp.client, { system: 'laptop-1' });

  expect(answer.systems).toEqual([
    {
      conditions: [],
      evidenceGaps: [],
      lastSeenAt: null,
      open: { alert: 0, note: 0, warning: 0 },
      silencedUntil: null,
      sleeps: false,
      status: 'never_seen',
      system: 'laptop-1',
      vitalsAt: null,
    },
  ]);
});

test('a fleet with no System answers with an empty list, not an error', async () => {
  await using h = await startHub();
  await unpair(h.db.sql, 'server-1');
  await unpair(h.db.sql, 'laptop-1');
  await using mcp = await connectTo(h);

  expect(await health(mcp.client)).toEqual({
    now: iso(NOW),
    omitted: { conditions: 0, evidenceGaps: 0, systems: 0 },
    systems: [],
    unpairedSystems: 0,
  });
});

test('unpaired Systems are counted, listed only on request, and found by name', async () => {
  await using h = await startHub();
  await hear(h, 'server-1');
  await hear(h, 'laptop-1');
  await unpair(h.db.sql, 'laptop-1');
  await using mcp = await connectTo(h);
  const names = (answer: Awaited<ReturnType<typeof health>>) =>
    answer.systems.map(({ status, system }) => ({ status, system }));

  const fleet = await health(mcp.client);
  expect(names(fleet)).toEqual([{ status: 'up', system: 'server-1' }]);
  expect(fleet.unpairedSystems).toBe(1);

  expect(names(await health(mcp.client, { unpaired: true }))).toEqual([
    { status: 'up', system: 'server-1' },
    { status: 'unpaired', system: 'laptop-1' },
  ]);
  expect(names(await health(mcp.client, { system: 'laptop-1' }))).toEqual([
    { status: 'unpaired', system: 'laptop-1' },
  ]);
});

test.each([
  ['a key the tool does not declare', { sql: 'SELECT 1' }, 'sql'],
  ['a value of another type', { unpaired: 'yes' }, 'unpaired'],
  ['an empty System name', { system: '' }, 'system'],
  ['a System the Hub does not hold', { system: 'server-9' }, 'no System named "server-9"'],
])('%s is refused as a tool error that names it', async (_case, input, named) => {
  await using h = await startHub();
  await using mcp = await connectTo(h);

  const result = await mcp.client.callTool({ arguments: input, name: 'fleet_health' });

  expect(result.isError).toBe(true);
  expect(result.structuredContent).toBeUndefined();
  expect(textOf(result)).toContain(named);
  expect(mcp.errors).toEqual([]);
});

test('a database that cannot be read is a tool error, never an empty fleet', async () => {
  const down = new Error('connection refused');
  await using mcp = await connect(() => Promise.reject(down));

  const result = await mcp.client.callTool({ arguments: {}, name: 'fleet_health' });

  expect(result.isError).toBe(true);
  expect(result.structuredContent).toBeUndefined();
  expect(textOf(result)).toBe('The dashboard cannot answer right now; try again later.');
  expect(mcp.errors).toEqual([down]);
});

test('the /mcp route answers an MCP client, and answers GET with 405', async () => {
  const handlers = Route.options.server?.handlers;
  const any = typeof handlers === 'object' ? handlers.ANY : undefined;
  expect(any).toBeDefined();
  const route = any as (context: { request: Request }) => Promise<Response>;
  await using mcp = await connectThrough((request) => route({ request }));

  expect((await mcp.client.listTools()).tools.map(({ name }) => name)).toEqual(['fleet_health']);
  expect((await fetch(mcp.url)).status).toBe(405);
});

// What a client on the 2026-07-28 revision sends with every request, where an
// earlier one opens with a handshake instead.
const CURRENT = {
  headers: { 'mcp-method': 'tools/list', 'mcp-protocol-version': '2026-07-28' },
  params: {
    _meta: {
      'io.modelcontextprotocol/clientCapabilities': {},
      'io.modelcontextprotocol/clientInfo': { name: 'heimdall-test', version: '0.0.0' },
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    },
  },
};

test.each([
  ['a 2025 revision', {}, undefined],
  ['the 2026-07-28 revision', CURRENT.headers, CURRENT.params],
])(
  'a request on %s gets one JSON body, never an event stream',
  async (_revision, headers, params) => {
    await using h = await startHub();
    await using mcp = await connectTo(h);

    const listed = await fetch(mcp.url, {
      body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'tools/list', params }),
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        ...headers,
      },
      method: 'POST',
    });

    expect(listed.status).toBe(200);
    expect(listed.headers.get('content-type')).toStartWith('application/json');
    expect(await listed.json()).toMatchObject({
      id: 1,
      result: { tools: [{ name: 'fleet_health' }] },
    });
  },
);

test('a notification gets 202 with no body', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h);

  const notified = await fetch(mcp.url, {
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
    },
    method: 'POST',
  });

  expect(notified.status).toBe(202);
  expect(await notified.text()).toBe('');
});

test('a request to listen for changes is refused with a JSON body, and the server offers none', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h);

  const listening = await fetch(mcp.url, {
    body: JSON.stringify({
      id: 1,
      jsonrpc: '2.0',
      method: 'subscriptions/listen',
      params: { ...CURRENT.params, notifications: { toolsListChanged: true } },
    }),
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      ...CURRENT.headers,
      'mcp-method': 'subscriptions/listen',
    },
    method: 'POST',
    signal: AbortSignal.timeout(2000),
  });

  expect(listening.headers.get('content-type')).toStartWith('application/json');
  expect(await listening.json()).toMatchObject({ error: { code: -32_601 }, id: 1 });
  expect(mcp.client.getServerCapabilities()).toEqual({ tools: { listChanged: false } });
});
