import { expect, test } from 'bun:test';

import {
  approveDevice,
  createClient,
  deliverySectionTo,
  NOW,
  operate,
  push,
  redeem,
  report,
  startHub,
  stubNtfy,
  TOPIC,
  unpair,
} from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import {
  CollectorsReadSchema,
  ConditionLimitsChangedSchema,
  DeliverySettingsChangedSchema,
  DeliveryTestedSchema,
  DocumentAppliedSchema,
  FleetHealthReadSchema,
  HubSettingsReadSchema,
  OPERATOR_PATH,
  PairingCodeIssuedSchema,
  PairingCodeWithdrawnSchema,
  PricesChangedSchema,
  PricesReadSchema,
  RetentionChangedSchema,
  RetentionPreviewSchema,
  SilenceClearedSchema,
  SilenceSetSchema,
  SystemPurgePreviewSchema,
  SystemPurgeStartedSchema,
  SystemUnpairedSchema,
  SystemVitalsReadSchema,
} from '@heimdall/schema';
import type { Client } from '@modelcontextprotocol/client';

import { readAccess } from './access.ts';
import { connect, textOf } from './mcp-testing.ts';

const HOUR = 3_600_000;

const iso = (ms: number) => new Date(ms).toISOString();

// Serves `answer` as a Hub's address, with every request it got.
const serveHub = (answer: (request: Request) => Promise<Response> | Response) => {
  const reached: { authorization: string | null; method: string; path: string }[] = [];
  const server = Bun.serve({
    fetch: (request) => {
      reached.push({
        authorization: request.headers.get('authorization'),
        method: request.method,
        path: new URL(request.url).pathname.slice(OPERATOR_PATH.length),
      });
      return answer(request);
    },
    hostname: '127.0.0.1',
    port: 0,
  });
  return { reached, url: server.url, [Symbol.asyncDispose]: () => server.stop(true) };
};

// An MCP client that sends `token` with every request, connected over loopback
// to the dashboard's MCP server in front of `hub`.
const connectAs = (h: Hub, hub: URL | undefined, token?: string, timeoutMs?: number) =>
  connect(() => Promise.resolve(h.db.sql), NOW, {
    ...(hub === undefined ? {} : { hub }),
    ...(token === undefined ? {} : { headers: { authorization: `Bearer ${token}` } }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });

const call = (client: Client, name: string, input: Record<string, unknown>) =>
  client.callTool({ arguments: input, name });

const setFor = (client: Client, duration: string, system = 'laptop-1') =>
  call(client, 'set_silence', { for: duration, system });

const failureOf = async (called: ReturnType<typeof call>) => {
  const result = await called;
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toBeUndefined();
  return JSON.parse(textOf(result)) as { code: string; error: string };
};

const createAgent = async (h: Hub, name: string, grants: string[]) => {
  const desk = await approveDevice(h, `Desk of ${name}`);
  const client = await createClient(h, desk, name);
  await operate(h.hub, ['PUT', `/clients/${client.id}/grants`], {
    body: { grants },
    token: desk.token,
  });
  return client;
};

test('a client with the silence grant sets a silence for a duration, reads it back, and clears it by id', async () => {
  await using h = await startHub();
  await using hub = serveHub((request) => h.hub.fetch(request));
  const agent = await createAgent(h, 'agent', ['silence']);
  await using mcp = await connectAs(h, hub.url, agent.token);

  const result = await setFor(mcp.client, '1d12h');

  const { change, silence } = SilenceSetSchema.parse(result.structuredContent);
  const setBy = { id: agent.id, kind: 'client' as const, name: 'agent' };
  expect(JSON.parse(textOf(result))).toEqual({ change, silence });
  expect(change).toMatchObject({ actor: setBy, operation: 'set_silence' });
  expect(silence).toEqual({
    id: silence.id,
    setAt: iso(NOW),
    setBy,
    system: 'laptop-1',
    until: iso(NOW + 36 * HOUR),
  });

  const health = await call(mcp.client, 'fleet_health', { system: 'laptop-1' });
  const { system: _system, ...held } = silence;
  expect(FleetHealthReadSchema.parse(health.structuredContent).systems[0]?.silence).toEqual(held);

  const clear = async () =>
    SilenceClearedSchema.parse(
      (await call(mcp.client, 'clear_silence', { id: silence.id })).structuredContent,
    ).change;
  expect(await clear()).toMatchObject({ actor: setBy, operation: 'clear_silence' });
  expect(await clear()).toBeNull();
  // Reading reached the database, not the Hub.
  const authorization = `Bearer ${agent.token}`;
  expect(hub.reached).toEqual([
    { authorization, method: 'PUT', path: '/systems/laptop-1/silence' },
    { authorization, method: 'DELETE', path: `/silences/${silence.id}` },
    { authorization, method: 'DELETE', path: `/silences/${silence.id}` },
  ]);
});

test("a request on the 2026-07-28 revision carries the client's token to the Hub too", async () => {
  await using h = await startHub();
  await using hub = serveHub((request) => h.hub.fetch(request));
  const agent = await createAgent(h, 'agent', ['silence']);
  await using mcp = await connectAs(h, hub.url);

  const response = await fetch(mcp.url, {
    body: JSON.stringify({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        _meta: {
          'io.modelcontextprotocol/clientCapabilities': {},
          'io.modelcontextprotocol/clientInfo': { name: 'heimdall-test', version: '0.0.0' },
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        },
        arguments: { for: '2h', system: 'laptop-1' },
        name: 'set_silence',
      },
    }),
    headers: {
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${agent.token}`,
      'content-type': 'application/json',
      'mcp-method': 'tools/call',
      'mcp-name': 'set_silence',
      'mcp-protocol-version': '2026-07-28',
    },
    method: 'POST',
  });

  const { result } = (await response.json()) as { result: { structuredContent: unknown } };
  expect(SilenceSetSchema.parse(result.structuredContent).silence.setBy.name).toBe('agent');
});

test('each refusal of the Hub is a tool error with its code and sentence', async () => {
  await using h = await startHub();
  await using hub = serveHub((request) => h.hub.fetch(request));
  const reader = await createAgent(h, 'reader', []);
  const agent = await createAgent(h, 'agent', ['silence']);
  await using asReader = await connectAs(h, hub.url, reader.token);
  await using anonymous = await connectAs(h, hub.url);
  await using asAgent = await connectAs(h, hub.url, agent.token);

  expect(await failureOf(setFor(asReader.client, '2h'))).toEqual({
    code: 'forbidden',
    error: 'This caller cannot make that change.',
  });
  expect(await failureOf(setFor(anonymous.client, '2h'))).toMatchObject({ code: 'unauthorized' });
  expect(await failureOf(call(anonymous.client, 'clear_silence', { id: '1' }))).toMatchObject({
    code: 'unauthorized',
  });
  expect(await failureOf(setFor(asAgent.client, '2h', 'desktop-1'))).toMatchObject({
    code: 'not_found',
  });
  await h.db.sql`INSERT INTO systems (name) VALUES ('server-1')`;
  await unpair(h.db.sql, 'server-1');
  expect(await failureOf(setFor(asAgent.client, '2h', 'server-1'))).toMatchObject({
    code: 'conflict',
  });
  expect(await h.db.sql`SELECT id FROM silences`).toHaveLength(0);
});

test('a duration the CLI refuses, or a target of another shape, never reaches the Hub', async () => {
  await using h = await startHub();
  await using hub = serveHub((request) => h.hub.fetch(request));
  await using mcp = await connectAs(h, hub.url, 'token');

  for (const duration of ['soon', '0m', '366d', '30m1h']) {
    // oxlint-disable-next-line no-await-in-loop -- one call at a time.
    const result = await setFor(mcp.client, duration);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Use a duration of up to 365 days, such as 30m, 2h, 1d');
  }
  for (const called of [
    setFor(mcp.client, '2h', '../silences'),
    call(mcp.client, 'clear_silence', { id: '1/..' }),
    call(mcp.client, 'clear_silence', { system: 'laptop-1' }),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one call at a time.
    expect((await called).isError).toBe(true);
  }
  expect(hub.reached).toEqual([]);
});

test('a Hub that is missing, stopped, silent, or answers nonsense is a tool error, and the token is told to nobody', async () => {
  await using h = await startHub();
  await using silent = serveHub(async () => {
    await Bun.sleep(1000);
    return new Response();
  });
  await using other = serveHub(() => new Response('<html>', { status: 200 }));
  await using odd = serveHub(() => Response.json({ change: 'yes' }));
  const said: string[] = [];
  for (const hub of [undefined, new URL('http://127.0.0.1:1/'), silent.url, other.url, odd.url]) {
    // oxlint-disable-next-line no-await-in-loop -- one Hub at a time.
    await using mcp = await connectAs(h, hub, 'secret-token', 200);
    // oxlint-disable-next-line no-await-in-loop -- one Hub at a time.
    const failure = await failureOf(setFor(mcp.client, '2h'));
    expect(failure.code).toBe('hub_unreachable');
    said.push(failure.error, ...mcp.errors.map(String));
  }
  expect(said.filter((text) => text.includes('read the current state'))).toHaveLength(4);
  expect(said.join('\n')).not.toContain('secret-token');
});

test.each([
  { outcome: 'applied', status: 200 },
  { outcome: 'failed', status: 403 },
  { outcome: 'unknown', status: 504 },
])(
  'test_delivery sends one message, and $outcome is a tool error unless it was applied',
  async ({ outcome, status }) => {
    using ntfy = stubNtfy(status);
    await using h = await startHub({ delivery: deliverySectionTo(ntfy.server, 'tk_s3cret') });
    await using hub = serveHub((request) => h.hub.fetch(request));
    const agent = await createAgent(h, 'agent', ['delivery_test']);
    await using mcp = await connectAs(h, hub.url, agent.token);

    const result = await call(mcp.client, 'test_delivery', {});

    expect(result.isError ?? false).toBe(outcome !== 'applied');
    const { change } = DeliveryTestedSchema.parse(JSON.parse(textOf(result)));
    expect(change).toMatchObject({ actor: { name: 'agent' }, outcome });
    expect(change.reason === null).toBe(outcome === 'applied');
    expect(JSON.stringify(result)).not.toContain(TOPIC);
    expect(JSON.stringify(result)).not.toContain('tk_s3cret');
    expect(ntfy.received).toHaveLength(1);
  },
);

test('a client without the delivery_test grant sends nothing over MCP', async () => {
  using ntfy = stubNtfy();
  await using h = await startHub({ delivery: deliverySectionTo(ntfy.server) });
  await using hub = serveHub((request) => h.hub.fetch(request));
  const agent = await createAgent(h, 'agent', ['silence']);
  await using mcp = await connectAs(h, hub.url, agent.token);
  await using anonymous = await connectAs(h, hub.url);

  expect(await failureOf(call(mcp.client, 'test_delivery', {}))).toMatchObject({
    code: 'forbidden',
  });
  expect(await failureOf(call(anonymous.client, 'test_delivery', {}))).toMatchObject({
    code: 'unauthorized',
  });
  expect(ntfy.received).toEqual([]);
});

test('a client with the pairing_codes grant issues a code it sees once, and withdraws it by the id collectors gives', async () => {
  await using h = await startHub();
  await using hub = serveHub((request) => h.hub.fetch(request));
  const agent = await createAgent(h, 'agent', ['pairing_codes']);
  const other = await createAgent(h, 'other', ['silence', 'unpair']);
  await using mcp = await connectAs(h, hub.url, agent.token);
  await using asOther = await connectAs(h, hub.url, other.token);

  const issued = await call(mcp.client, 'issue_pairing_code', { system: 'laptop-1' });
  const { change, pairingCode } = PairingCodeIssuedSchema.parse(issued.structuredContent);
  expect(change).toMatchObject({ actor: { name: 'agent' }, operation: 'issue_pairing_code' });
  expect(pairingCode).toMatchObject({ paired: true, system: 'laptop-1' });

  const read = await call(mcp.client, 'collectors', { system: 'laptop-1' });
  expect(textOf(read)).not.toContain(pairingCode.code);
  const id = CollectorsReadSchema.parse(read.structuredContent).systems[0]?.replacementCodeId;
  expect(id).toBe(pairingCode.id);

  const withdraw = () => call(mcp.client, 'withdraw_pairing_code', { id });
  for (const called of [
    call(asOther.client, 'issue_pairing_code', { system: 'laptop-1' }),
    call(asOther.client, 'withdraw_pairing_code', { id }),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one call at a time.
    expect(await failureOf(called)).toMatchObject({ code: 'forbidden' });
  }
  const { change: withdrawn } = PairingCodeWithdrawnSchema.parse(
    (await withdraw()).structuredContent,
  );
  expect(withdrawn).toMatchObject({ operation: 'withdraw_pairing_code' });
  expect((await withdraw()).structuredContent).toEqual({ change: null });
  expect((await redeem(h.hub, { code: pairingCode.code })).status).toBe(400);
});

test('a client with the unpair grant unpairs a System by the id collectors gives, which leaves monitoring and stays readable', async () => {
  await using h = await startHub();
  await using hub = serveHub((request) => h.hub.fetch(request));
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });
  const agent = await createAgent(h, 'agent', ['unpair']);
  const other = await createAgent(h, 'other', ['silence', 'delivery_test', 'pairing_codes']);
  await using mcp = await connectAs(h, hub.url, agent.token);
  await using asOther = await connectAs(h, hub.url, other.token);
  await using anonymous = await connectAs(h, hub.url);
  const laptop = async () => {
    const read = await call(mcp.client, 'collectors', { system: 'laptop-1' });
    return CollectorsReadSchema.parse(read.structuredContent).systems[0];
  };
  const id = (await laptop())?.pairingId;

  expect(await failureOf(call(asOther.client, 'unpair_system', { id }))).toMatchObject({
    code: 'forbidden',
  });
  expect(await failureOf(call(anonymous.client, 'unpair_system', { id }))).toMatchObject({
    code: 'unauthorized',
  });
  expect((await call(mcp.client, 'unpair_system', { id: 'laptop-1' })).isError).toBe(true);
  expect((await laptop())?.pairingId).toBe(id ?? 'none');

  const unpairIt = async () =>
    SystemUnpairedSchema.parse((await call(mcp.client, 'unpair_system', { id })).structuredContent)
      .change;
  expect(await unpairIt()).toMatchObject({
    actor: { name: 'agent' },
    operation: 'unpair_system',
    target: { id, kind: 'pairing', name: 'laptop-1' },
  });
  expect(await unpairIt()).toBeNull();

  const fleet = await call(mcp.client, 'fleet_health', {});
  expect(FleetHealthReadSchema.parse(fleet.structuredContent)).toMatchObject({
    systems: [{ system: 'server-1' }],
    unpairedSystems: 1,
  });
  expect(await laptop()).toMatchObject({ paired: false, pairingId: null, state: 'unpaired' });
  const vitals = await call(mcp.client, 'system_vitals', { system: 'laptop-1' });
  expect(SystemVitalsReadSchema.parse(vitals.structuredContent).latest).not.toBeNull();
});

test('an answer holding a Pairing code that this version cannot read is told to nobody', async () => {
  await using h = await startHub();
  await using odd = serveHub(() => Response.json({ change: 'yes', pairingCode: '7K3M-Q9XA' }));
  await using mcp = await connectAs(h, odd.url, 'token');

  const failed = await failureOf(call(mcp.client, 'issue_pairing_code', { system: 'laptop-1' }));

  expect(failed.code).toBe('hub_unreachable');
  expect(mcp.errors).toHaveLength(1);
  expect(JSON.stringify([failed, mcp.errors.map(String)])).not.toContain('7K3M');
});

test('a client with the condition_limits grant changes limits, and a refusal names what conflicts', async () => {
  await using h = await startHub();
  await using hub = serveHub((request) => h.hub.fetch(request));
  await h.limits.start();
  const agent = await createAgent(h, 'agent', ['condition_limits']);
  await using mcp = await connectAs(h, hub.url, agent.token);
  const set = (version: number, value: number, system: string | null, field: string) =>
    call(mcp.client, 'change_condition_limits', { edits: [{ field, system, value }], version });

  const result = await set(1, 84, 'server-2', 'disk.warning');
  const { change, conditionLimits } = ConditionLimitsChangedSchema.parse(result.structuredContent);
  expect(change).toMatchObject({ actor: { name: 'agent' }, outcome: 'applied' });
  expect(conditionLimits.version).toBe(2);

  expect(await failureOf(set(2, 88, null, 'disk.alert'))).toMatchObject({
    code: 'invalid_settings',
    problems: [{ system: 'server-2', upper: { field: 'disk.alert', value: 88 } }],
  });
  expect(await failureOf(set(1, 95, null, 'disk.alert'))).toMatchObject({
    code: 'stale_version',
    storedVersion: 2,
  });
});

test('a client previews and lengthens retention, and cannot shorten it without the grant for that', async () => {
  await using h = await startHub();
  await using hub = serveHub((request) => h.hub.fetch(request));
  await h.db.sql`
    INSERT INTO hub_status (version, started_at, delivery_configured, last_runs)
    VALUES ('test', ${new Date(NOW)}, false, '{}')`;
  await h.retention.start();
  const agent = await createAgent(h, 'agent', ['retention']);
  await using mcp = await connectAs(h, hub.url, agent.token);
  const keep = (value: number, version: number) =>
    call(mcp.client, 'change_retention', { edits: [{ field: 'rawVitalsDays', value }], version });

  const seen = await call(mcp.client, 'preview_retention', { rawVitalsDays: 7 });
  expect(RetentionPreviewSchema.parse(seen.structuredContent)).toMatchObject({
    rawVitals: { days: 7, samples: 0 },
    shortens: true,
    version: 1,
  });
  const longer = await keep(30, 1);
  expect(RetentionChangedSchema.parse(longer.structuredContent).retention).toEqual({
    active: true,
    problem: null,
    version: 2,
  });
  expect(await failureOf(keep(7, 2))).toMatchObject({ code: 'forbidden' });

  const read = await call(mcp.client, 'hub_settings', {});
  expect(HubSettingsReadSchema.parse(read.structuredContent).retention).toMatchObject({
    rawVitalsDays: { source: 'stored', value: 30 },
    rollupDays: { source: 'builtin', value: 365 },
    stored: [{ field: 'rawVitalsDays', manager: null, setBy: { name: 'agent' }, value: 30 }],
    version: { state: 'active', storedVersion: 2 },
  });
});

test('a client with the shorten_retention grant shortens a window, and nothing else', async () => {
  await using h = await startHub();
  await using hub = serveHub((request) => h.hub.fetch(request));
  await h.retention.start();
  const agent = await createAgent(h, 'agent', ['shorten_retention']);
  await using mcp = await connectAs(h, hub.url, agent.token);
  const keep = (field: string, value: number, version: number) =>
    call(mcp.client, 'change_retention', { edits: [{ field, value }], version });

  const shorter = RetentionChangedSchema.parse(
    (await keep('rawVitalsDays', 7, 1)).structuredContent,
  );
  expect(shorter).toMatchObject({
    change: { actor: { name: 'agent' }, detail: { shortened: ['rawVitalsDays'] } },
    retention: { version: 2 },
  });
  expect(await failureOf(keep('rollupDays', 730, 2))).toMatchObject({ code: 'forbidden' });
  expect(await failureOf(keep('rawVitalsDays', 5, 1))).toMatchObject({
    code: 'stale_version',
    storedVersion: 2,
  });
});

test('a client previews a purge, starts it for the scope it is granted, and reads how it ended', async () => {
  await using h = await startHub();
  await using hub = serveHub((request) => h.hub.fetch(request));
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });
  await h.db.sql`
    INSERT INTO transcript_generations (id, system, source, path, opened_at, last_upload_at)
    VALUES (1, 'laptop-1', 'claude-code', 's.jsonl', ${new Date(NOW)}, ${new Date(NOW)})`;
  const agent = await createAgent(h, 'agent', ['purge_monitoring']);
  await using mcp = await connectAs(h, hub.url, agent.token);
  await using anonymous = await connectAs(h, hub.url);
  const preview = async () =>
    SystemPurgePreviewSchema.parse(
      (await call(anonymous.client, 'preview_system_purge', { system: 'laptop-1' }))
        .structuredContent,
    );
  const purge = (client: Client, scope: string[], review: string) =>
    call(client, 'purge_system', { review, scope, system: 'laptop-1' });

  const paired = await preview();
  expect(paired.refusal).toEqual({ kind: 'paired' });
  expect(await failureOf(purge(mcp.client, ['monitoring'], paired.review))).toMatchObject({
    code: 'conflict',
  });
  await unpair(h.db.sql, 'laptop-1');
  const { monitoring, review } = await preview();
  expect(monitoring).toMatchObject({ rawVitals: { samples: 1 } });
  expect(await failureOf(purge(anonymous.client, ['monitoring'], review))).toMatchObject({
    code: 'unauthorized',
  });
  expect(await failureOf(purge(mcp.client, ['monitoring', 'transcripts'], review))).toMatchObject({
    code: 'forbidden',
    error: expect.stringContaining('purge_transcripts'),
  });
  expect(await failureOf(purge(mcp.client, ['monitoring'], 'old'))).toMatchObject({
    code: 'review_required',
  });
  // Without a review, or without a scope, it never reaches the Hub.
  const before = hub.reached.length;
  for (const input of [
    { scope: ['monitoring'], system: 'laptop-1' },
    { review, system: 'laptop-1' },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one call at a time.
    expect((await call(mcp.client, 'purge_system', input)).isError).toBe(true);
  }
  expect(hub.reached).toHaveLength(before);

  const started = await purge(mcp.client, ['monitoring'], review);
  expect(started.isError ?? false).toBe(false);
  const { change } = SystemPurgeStartedSchema.parse(started.structuredContent);
  expect(change).toMatchObject({ actor: { name: 'agent' }, outcome: 'unknown' });
  await h.hub.purges.settled();

  const read = await call(anonymous.client, 'collectors', { system: 'laptop-1' });
  const by = { kind: 'client' as const, name: 'agent' };
  expect(CollectorsReadSchema.parse(read.structuredContent)).toMatchObject({
    purged: [
      {
        purgedAt: iso(NOW),
        purgedBy: by,
        system: 'laptop-1',
        transcripts: { bytes: 0, files: 1, sessions: 0 },
      },
    ],
    purges: [
      {
        by,
        changeId: change?.id,
        outcome: 'applied',
        reason: null,
        startedAt: iso(NOW),
        system: 'laptop-1',
      },
    ],
    systems: [],
  });
  // Nothing of the scope is left, so a late repeat does nothing.
  expect((await purge(mcp.client, ['monitoring'], review)).structuredContent).toEqual({
    change: null,
  });
});

test('a client applies a configuration document as its manager, whose lock then refuses the limits tool by name', async () => {
  await using h = await startHub();
  await using hub = serveHub((request) => h.hub.fetch(request));
  await h.limits.start();
  const fleet = await createAgent(h, 'fleet-1', ['configuration_document']);
  const agent = await createAgent(h, 'agent', ['condition_limits']);
  await using asFleet = await connectAs(h, hub.url, fleet.token);
  await using asAgent = await connectAs(h, hub.url, agent.token);
  const document = { managed: { conditions: { disk: { alert: 92 } } } };

  expect(
    await failureOf(call(asAgent.client, 'apply_configuration_document', document)),
  ).toMatchObject({ code: 'forbidden' });
  const result = await call(asFleet.client, 'apply_configuration_document', document);
  expect(DocumentAppliedSchema.parse(result.structuredContent)).toMatchObject({
    conditions: { settings: [{ changed: true, manager: 'fleet-1', value: 92 }], version: 2 },
    manager: 'fleet-1',
  });
  const edits = [{ field: 'disk.alert', system: null, value: 93 }];
  expect(
    await failureOf(call(asAgent.client, 'change_condition_limits', { edits, version: 2 })),
  ).toMatchObject({
    code: 'locked',
    error: 'disk.alert for the fleet default is managed by fleet-1.',
    locked: [{ field: 'disk.alert', manager: 'fleet-1', system: null }],
  });
  const beside = [{ field: 'disk.note', system: null, value: 60 }];
  const changed = await call(asAgent.client, 'change_condition_limits', {
    edits: beside,
    version: 2,
  });
  expect(
    ConditionLimitsChangedSchema.parse(changed.structuredContent).conditionLimits,
  ).toMatchObject({ version: 3 });
});

test('a document that a Hub without retention windows applied is told as applied', async () => {
  await using h = await startHub();
  await using hub = serveHub(async (request) => {
    const answer = await h.hub.fetch(request);
    const { retention: _, ...older } = (await answer.json()) as Record<string, unknown>;
    return Response.json(older, { status: answer.status });
  });
  await h.limits.start();
  const fleet = await createAgent(h, 'fleet-1', ['configuration_document']);
  await using asFleet = await connectAs(h, hub.url, fleet.token);
  const result = await call(asFleet.client, 'apply_configuration_document', {
    managed: { conditions: { disk: { alert: 92 } } },
  });
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchObject({ manager: 'fleet-1' });
});

test('a client with the delivery_settings grant sets up delivery, and no answer or error repeats a secret', async () => {
  using ntfy = stubNtfy();
  await using h = await startHub();
  await using hub = serveHub((request) => h.hub.fetch(request));
  await h.db.sql`
    INSERT INTO hub_status (version, started_at, delivery_configured, last_runs)
    VALUES ('test', ${new Date(NOW)}, false, '{}')`;
  await h.limits.start();
  await h.delivery.start();
  const agent = await createAgent(h, 'agent', ['delivery_settings', 'delivery_test']);
  await using mcp = await connectAs(h, hub.url, agent.token);
  const said: unknown[] = [];
  const set = async (input: Record<string, unknown>) => {
    const result = await call(mcp.client, 'change_delivery_settings', input);
    said.push(result);
    return result;
  };
  const channel = { server: ntfy.server.url.href, token: 'tk_s3cret', topic: TOPIC };

  const made = await set({ channel, dashboard: 'https://dashboard.example', on: true, version: 1 });
  expect(DeliverySettingsChangedSchema.parse(made.structuredContent).delivery).toEqual({
    active: true,
    problem: null,
    version: 2,
  });
  said.push(
    await call(mcp.client, 'test_delivery', {}),
    await call(mcp.client, 'hub_settings', {}),
  );
  expect(ntfy.received).toMatchObject([{ authorization: 'Bearer tk_s3cret' }]);

  for (const input of [
    { channel: { token: 'tk_s3cret' }, version: 1 },
    { channel: { token: 'tk_s3cret here' }, version: 2 },
    { channel: { tk_s3cret: TOPIC }, version: 2 },
    { channel: { token: { tk_s3cret: true } }, version: 2 },
    { channel: 'tk_s3cret', version: TOPIC },
    { [TOPIC]: 'tk_s3cret', version: 2 },
    // Last, so the caller's one record of the day is of this refusal.
    { dashboard: `https://ntfy.example/${TOPIC}`, version: 2 },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one call at a time.
    expect((await set(input)).isError).toBe(true);
  }
  // What the Access page carries for any reader.
  const access = await readAccess(h.db.sql, { now: NOW });
  expect(access?.changes[0]).toMatchObject({
    detail: { edits: [{ field: 'dashboard', value: 'https://ntfy.example/…' }] },
    outcome: 'refused',
  });
  const text = JSON.stringify([said, mcp.errors.map(String), access]);
  expect(text).not.toContain('tk_s3cret');
  expect(text).not.toContain(TOPIC);
});

test('a client with the prices grant changes prices from the version it read, and a refusal names the part at fault', async () => {
  await using h = await startHub();
  await h.prices.start();
  await using server = serveHub(h.hub.fetch);
  const agent = await createAgent(h, 'pricer', ['prices']);
  await using mcp = await connectAs(h, server.url, agent.token);
  const readNow = async () =>
    PricesReadSchema.parse((await call(mcp.client, 'model_prices', {})).structuredContent);
  const entry = {
    contextWindow: 1000,
    input: 2,
    model: 'vendor/coder.30b',
    output: 9,
    validFrom: '2026-10-01',
  };
  const { version } = await readNow();

  const refused = await failureOf(
    call(mcp.client, 'change_prices', {
      add: [{ ...entry, input: -2 }],
      version: version.storedVersion ?? 0,
    }),
  );
  expect(refused).toMatchObject({
    code: 'invalid_settings',
    problems: [{ field: 'override.vendor/coder.30b@2026-10-01', part: 'input' }],
  });
  const changed = await call(mcp.client, 'change_prices', { add: [entry], version: 1 });
  expect(PricesChangedSchema.parse(changed.structuredContent).prices.version).toBe(2);
  expect((await readNow()).models).toMatchObject([
    { current: [{ input: 2, source: 'override' }], model: 'vendor/coder.30b', requests: 0 },
  ]);
  expect(
    await failureOf(call(mcp.client, 'change_prices', { source: 'off', version: 1 })),
  ).toMatchObject({ code: 'stale_version' });
});
