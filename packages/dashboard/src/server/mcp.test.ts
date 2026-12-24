import { expect, test } from 'bun:test';

import {
  approveDevice,
  createClient,
  issueCode,
  NOW,
  push,
  redeemCode,
  report,
  startHub,
  storeToken,
  timeline,
  unpair,
} from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import {
  COLLECTOR_USAGE_MAX_POINTS,
  COLLECTORS_MAX_CODES,
  CollectorUsageReadSchema,
  CollectorsReadSchema,
  FleetHealthReadSchema,
  HUB_SETTINGS_MAX_SYSTEMS,
  HubSettingsReadSchema,
} from '@heimdall/schema';
import { sample } from '@heimdall/schema/testing';
import type { Client } from '@modelcontextprotocol/client';

import { Route } from '../routes/mcp.ts';
import { readCollectorUsageSnapshot } from './collector-usage.ts';
import { readFleetGlance } from './fleet-overview.ts';
import { SECRET_URL, started, startOf } from './hub-settings-testing.ts';
import { readHubSettings } from './hub-settings.ts';
import { connect, connectThrough, connectTo, textOf } from './mcp-testing.ts';

const READ_TOOLS = [
  'fleet_health',
  'collectors',
  'collector_usage',
  'system_vitals',
  'system_services',
  'system_jobs',
  'hub_statistics',
  'hub_statistics_daily',
  'hub_refresh_passes',
  'hub_settings',
  'model_prices',
  'preview_retention',
  'preview_system_purge',
  'session_costs',
];
const CHANGE_TOOLS = [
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
  'apply_configuration_document',
  'purge_system',
];
const TOOL_NAMES = [...READ_TOOLS, ...CHANGE_TOOLS];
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
    silence: null,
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

test('the server offers tools that say whether they change anything, and no resource or prompt', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h);

  const { tools } = await mcp.client.listTools();

  expect(tools.map(({ name }) => name)).toEqual(TOOL_NAMES);
  const vitals = tools.find(({ name }) => name === 'system_vitals');
  expect(vitals?.inputSchema.properties?.range).toMatchObject({
    description:
      'Window width, by default 12h. A window that ends before now must start within the rollups’ retention window, which hub_settings gives as rollupDays.',
  });
  for (const tool of tools) {
    const changes = CHANGE_TOOLS.includes(tool.name);
    // Only the test message leaves the Hub, and it takes nothing away.
    const sends = tool.name === 'test_delivery';
    expect(tool.annotations).toMatchObject({
      destructiveHint: changes && !sends,
      openWorldHint: sends,
      readOnlyHint: !changes,
    });
    expect(tool.inputSchema.additionalProperties).toBe(false);
    expect(tool.outputSchema?.additionalProperties).toBe(false);
  }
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
      silence: null,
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

// The Hub works this one out, so the database is not the dashboard's to read.
const FROM_DATABASE = READ_TOOLS.filter((name) => !name.startsWith('preview_'));
test.each(FROM_DATABASE)(
  '%s returns a tool error when the database cannot be read',
  async (name) => {
    const down = new Error('connection refused');
    await using mcp = await connect(() => Promise.reject(down));

    const args = name.startsWith('hub_') || name === 'model_prices' ? {} : { system: 'laptop-1' };
    const result = await mcp.client.callTool({
      arguments:
        name === 'hub_refresh_passes'
          ? { from: '2026-12-12T12:00Z', to: '2026-12-12T13:00Z' }
          : args,
      name,
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(textOf(result)).toBe('The dashboard cannot answer right now; try again later.');
    expect(mcp.errors).toEqual([down]);
  },
);

test('the /mcp route answers an MCP client, and answers GET with 405', async () => {
  const handlers = Route.options.server?.handlers;
  const any = typeof handlers === 'object' ? handlers.ANY : undefined;
  expect(any).toBeDefined();
  const route = any as (context: { request: Request }) => Promise<Response>;
  await using mcp = await connectThrough((request) => route({ request }));

  expect((await mcp.client.listTools()).tools.map(({ name }) => name)).toEqual(TOOL_NAMES);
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
      result: { tools: TOOL_NAMES.map((name) => ({ name })) },
    });
  },
);

test('a read answers a client’s token, a revoked one, and none alike, and is no use of the operator API', async () => {
  await using h = await startHub();
  const { token } = await createClient(h, await approveDevice(h, 'Desk Firefox'), 'agent');
  await using c = await connectTo(h);
  const readWith = async (headers: Record<string, string>) => {
    const response = await fetch(c.url, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { arguments: {}, name: 'fleet_health' },
      }),
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        ...headers,
      },
      method: 'POST',
    });
    expect(response.status).toBe(200);
    return response.text();
  };
  const anonymous = await readWith({});
  expect(anonymous).toContain('laptop-1');
  expect(await readWith({ authorization: `Bearer ${token}` })).toBe(anonymous);
  expect(await readWith({ authorization: 'Bearer revoked' })).toBe(anonymous);
  expect(await h.db.sql`SELECT last_used_at FROM clients`).toEqual([{ last_used_at: null }]);
});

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

const settingsOf = async (client: Client, input: Record<string, unknown> = {}) => {
  const result = await client.callTool({ arguments: input, name: 'hub_settings' });
  expect(result.isError ?? false).toBe(false);
  const answer = HubSettingsReadSchema.parse(result.structuredContent);
  expect(JSON.parse(textOf(result))).toEqual(answer);
  return { answer, text: textOf(result) };
};

// The `collectors` answer to `input`, which must be one the contract's schema takes.
const collectors = async (client: Client, input: Record<string, unknown> = {}) => {
  const result = await client.callTool({ arguments: input, name: 'collectors' });
  if (result.isError === true) {
    throw new Error(textOf(result));
  }
  const answer = CollectorsReadSchema.parse(result.structuredContent);
  expect(JSON.parse(textOf(result))).toEqual(answer);
  return { answer, text: textOf(result) };
};

test('hub_settings answers what the Hub settings page reads, and never a secret or path', async () => {
  await using h = await startHub();
  await started(h, {
    delivery: {
      dashboard: 'https://dashboard.example/',
      token: 'tk_s3cret',
      topic: 'heimdall-x7Qp',
      url: 'https://ntfy.example.net/',
    },
    section: { disk: { alert: 92 }, systems: { 'laptop-1': { clock: { warning: 150 } } } },
    start: startOf({
      argv: ['serve', '--port', '9000'],
      config: { database: { url: SECRET_URL }, delivery: {}, prices: { overrides: '/srv/p.json' } },
      env: {},
      options: { ...startOf().options, port: '9000' },
    }),
  });
  await using mcp = await connectTo(h);

  const { answer, text } = await settingsOf(mcp.client);

  expect(answer).toEqual(
    HubSettingsReadSchema.parse(await readHubSettings(h.db.sql, { now: NOW, query: {} })),
  );
  expect(answer.startup.port).toEqual({ source: 'flag', value: '9000' });
  expect(answer.conditionLimits.fleet.set).toEqual(['disk.alert']);
  for (const secret of ['db-s3cret', 'db.example', 'tk_s3cret', 'x7Qp', '/srv/p.json']) {
    expect(text).not.toContain(secret);
  }
  const laptop = await settingsOf(mcp.client, { system: 'laptop-1' });
  expect(laptop.answer.conditionLimits.systems.map((s) => s.system)).toEqual(['laptop-1']);
});

test('hub_settings refuses a System the Hub does not know, by name', async () => {
  await using h = await startHub();
  await started(h);
  await using mcp = await connectTo(h);
  const result = await mcp.client.callTool({
    arguments: { system: 'nowhere-1' },
    name: 'hub_settings',
  });
  expect(result.isError).toBe(true);
  expect(textOf(result)).toBe('The Hub holds no System named "nowhere-1".');
});

test('hub_settings lists at most its cap of Systems that set their own and counts the rest', async () => {
  await using h = await startHub();
  const many = HUB_SETTINGS_MAX_SYSTEMS + 3;
  const systems = Object.fromEntries(
    Array.from({ length: many }, (_, i) => [`server-${String(i + 10)}`, { disk: { alert: 95 } }]),
  );
  await started(h, { section: { systems } });
  await using mcp = await connectTo(h);
  const { answer } = await settingsOf(mcp.client);
  expect(answer.conditionLimits.systems).toHaveLength(HUB_SETTINGS_MAX_SYSTEMS);
  expect(answer.conditionLimits.omitted).toEqual({ systems: 3 });
  expect(answer.conditionLimits.systemsSettingOwn).toBe(many);
});

test('hub_settings keeps a database error, and the URL it names, out of its answer', async () => {
  const down = new Error(`connection to ${SECRET_URL} refused`);
  await using mcp = await connect(() => Promise.reject(down));
  const result = await mcp.client.callTool({ arguments: {}, name: 'hub_settings' });
  expect(result.isError).toBe(true);
  expect(textOf(result)).toBe('The dashboard cannot answer right now; try again later.');
  expect(textOf(result)).not.toContain('db-s3cret');
});

test('collectors reads each pairing, its first accepted Report and waiting codes by System, expiry and id, never a code or token', async () => {
  await using h = await startHub();
  await hear(h, 'server-1', NOW + MINUTE);
  const secrets = ['server-token', 'laptop-token'];
  const replacement = await issueCode(h.db.sql, { now: NOW + 2 * MINUTE, system: 'server-1' });
  const fresh = await issueCode(h.db.sql, { now: NOW + 2 * MINUTE, system: 'nas-1' });
  const pi = await issueCode(h.db.sql, { now: NOW, system: 'pi-1' });
  const pairing = await redeemCode(h.db.sql, { code: pi.code, now: NOW + MINUTE });
  secrets.push(replacement.code, fresh.code, pi.code, pairing?.token ?? 'missing');
  await using mcp = await connectTo(h, NOW + 4 * MINUTE);

  const { answer, text } = await collectors(mcp.client);

  expect(answer.newSystemCodes).toEqual([
    { expiresAt: iso(NOW + 12 * MINUTE), id: fresh.id, system: 'nas-1' },
  ]);
  expect(answer.omitted).toEqual({ newSystemCodes: 0, purged: 0, purges: 0, systems: 0 });
  expect(answer.systems.map((s) => [s.system, s.state, s.firstAcceptedReport])).toEqual([
    ['laptop-1', 'awaiting', 'none_yet'],
    ['pi-1', 'awaiting', 'none_yet'],
    ['server-1', 'quiet', 'recorded'],
  ]);
  expect(answer.systems.find((s) => s.system === 'server-1')).toMatchObject({
    firstAcceptedReportAt: iso(NOW + MINUTE),
    lastAcceptedReportAt: iso(NOW + MINUTE),
    lastSeenAt: iso(NOW + MINUTE),
    replacementCodeExpiresAt: iso(NOW + 12 * MINUTE),
    replacementCodeId: replacement.id,
    stale: null,
  });
  for (const secret of secrets) {
    expect(text).not.toContain(secret);
  }
});

test('collectors caps its lists and counts what it left out, also when narrowed to one System', async () => {
  await using h = await startHub();
  await storeToken(h.db.sql, { pairedAt: NOW - MINUTE, system: 'old-1', token: 'old' });
  await unpair(h.db.sql, 'old-1');
  for (let i = 0; i <= COLLECTORS_MAX_CODES; i += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one code per System.
    await issueCode(h.db.sql, { now: NOW, system: `new-${String(i).padStart(3, '0')}` });
  }
  await using mcp = await connectTo(h);

  const all = await collectors(mcp.client);
  expect(all.answer.newSystemCodes).toHaveLength(COLLECTORS_MAX_CODES);
  expect(all.answer.omitted).toEqual({ newSystemCodes: 1, purged: 0, purges: 0, systems: 0 });

  const one = await collectors(mcp.client, { system: 'new-007' });
  expect(one.answer.systems).toEqual([]);
  expect(one.answer.newSystemCodes.map((c) => c.system)).toEqual(['new-007']);
  expect(one.answer.omitted).toEqual({ newSystemCodes: 0, purged: 0, purges: 0, systems: 0 });

  const refused = await mcp.client.callTool({
    arguments: { system: 'server-9' },
    name: 'collectors',
  });
  expect(refused.isError).toBe(true);
  expect(textOf(refused)).toContain('no System named "server-9"');
});

// The `collector_usage` answer to `input`, which its schema must take.
const usage = async (client: Client, input: Record<string, unknown>) => {
  const result = await client.callTool({ arguments: input, name: 'collector_usage' });
  expect(result.isError ?? false).toBe(false);
  const answer = CollectorUsageReadSchema.parse(result.structuredContent);
  expect(JSON.parse(textOf(result))).toEqual(answer);
  return answer;
};

// server-1's Collector sampled every 15 s over the last 40 minutes but for
// 20 minutes offline, with one short spike.
const sendUsage = async (h: Hub) => {
  const samples = [];
  for (let t = NOW - 40 * MINUTE; t < NOW; t += 15_000) {
    if (t < NOW - 30 * MINUTE || t >= NOW - 10 * MINUTE) {
      const spike = t === NOW - 38 * MINUTE;
      samples.push({
        ...sample(t),
        collector: { cpuPercent: spike ? 40 : 0.5, rssBytes: spike ? 90_000_000 : 50_000_000 },
      });
    }
  }
  h.clock.now = NOW;
  const response = await push(
    h.hub,
    { ...report('server-1', []), samples },
    { token: 'server-token' },
  );
  expect(response.status).toBe(200);
};

test('collector_usage answers what the Collectors page reads, the spike as the highest sample and the offline interval as a gap', async () => {
  await using h = await startHub();
  await sendUsage(h);
  await using mcp = await connectTo(h);

  const answer = await usage(mcp.client, { range: '12h', system: 'server-1' });
  const page = await readCollectorUsageSnapshot(h.db.sql, {
    name: 'server-1',
    now: NOW,
    range: '12h',
  });

  expect(answer.window).toEqual({
    bucketMs: 5 * MINUTE,
    from: iso(NOW - 720 * MINUTE),
    range: '12h',
    to: iso(NOW),
  });
  expect(answer.points).toEqual(
    page.buckets.map((bucket) => ({
      at: iso(bucket.t),
      cpuPercent: { average: bucket.cpuAverage, highest: bucket.cpuHigh },
      rssBytes: { average: bucket.rssAverage, highest: bucket.rssHigh },
      samples: bucket.samples,
    })),
  );
  expect(answer.points[0]?.cpuPercent.highest).toBe(40);
  expect(answer.gaps).toEqual(page.gaps.map((gap) => ({ from: iso(gap.from), to: iso(gap.to) })));
  expect(answer.gaps.at(-1)).toEqual({ from: iso(NOW - 30 * MINUTE), to: iso(NOW - 10 * MINUTE) });
  expect(answer.latest).toEqual({ at: iso(NOW - 15_000), cpuPercent: 0.5, rssBytes: 50_000_000 });
  expect(answer.omitted).toEqual({ gaps: 0 });
});

test('collector_usage keeps every range within its point cap by widening buckets, and keeps missing readings null', async () => {
  await using h = await startHub();
  await sendUsage(h);
  await using mcp = await connectTo(h);

  const widths: Record<string, number> = {};
  for (const range of ['6h', '24h', '7d', '30d', '1y']) {
    // oxlint-disable-next-line no-await-in-loop -- one range after another.
    const answer = await usage(mcp.client, { range, system: 'server-1' });
    expect(answer.points.length).toBeLessThanOrEqual(COLLECTOR_USAGE_MAX_POINTS);
    widths[range] = answer.window.bucketMs / MINUTE;
  }
  expect(widths).toEqual({ '1y': 3 * 24 * 60, '24h': 10, '30d': 360, '6h': 5, '7d': 60 });

  // A day's buckets still hold the spike as their highest sample.
  const day = await usage(mcp.client, { range: '24h', system: 'server-1' });
  expect(day.points.map((point) => point.cpuPercent.highest)).toContain(40);

  await storeToken(h.db.sql, { pairedAt: NOW, system: 'pi-1', token: 'pi-token' });
  const silent = await usage(mcp.client, { system: 'pi-1' });
  expect(silent).toMatchObject({ cpuCores: null, latest: null, points: [] });
  expect(silent.gaps).toEqual([{ from: iso(NOW - 720 * MINUTE), to: iso(NOW) }]);

  const refused = await mcp.client.callTool({
    arguments: { system: 'server-9' },
    name: 'collector_usage',
  });
  expect(refused.isError).toBe(true);
  expect(textOf(refused)).toContain('no System named "server-9"');
});
