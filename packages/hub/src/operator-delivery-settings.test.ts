import { expect, test } from 'bun:test';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  DeliveryReleasedSchema,
  DeliverySettingsChangedSchema,
  DocumentAppliedSchema,
} from '@heimdall/schema';

import { conditionOverrides } from './applied-settings.ts';
import { parseConditionLimits, storeConditionLimits } from './condition-limits.ts';
import { clear, raise } from './conditions.ts';
import { deliveryPass } from './delivery-pass.ts';
import { secretKeyPath } from './secret-box.ts';
import {
  answerOf,
  approveDevice,
  createClient,
  deliverySectionTo,
  failure,
  NOW,
  operate,
  refusalOf,
  startHub,
  stubNtfy,
  TOPIC,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';

// Secrets nothing may show. Neither is a part of any other word here.
const TOKEN = 'tk_s3cretOne';
const NEW_TOKEN = 'tk_s3cretTwo';
const NEW_TOPIC = 'phone-Zq81';
const DASHBOARD = 'https://dashboard.example/';

type Caller = { token: string };

const startedHub = async (options: Parameters<typeof startHub>[0] = {}) => {
  const h = await startHub(options);
  await h.db.sql`
    INSERT INTO hub_status (version, started_at, delivery_configured, last_runs)
    VALUES ('test', ${new Date(NOW)}, false, '{}')`;
  await h.db.sql`INSERT INTO systems (name, last_seen_at) VALUES ('server-1', now())`;
  await h.limits.start();
  await h.delivery.start();
  const desk = await approveDevice(h, 'Desk Firefox');
  return { ...h, desk, [Symbol.asyncDispose]: () => h[Symbol.asyncDispose]() };
};
type Started = Awaited<ReturnType<typeof startedHub>>;

const clientOf = async (h: Started, name: string, grants: string[]) => {
  const created = await createClient(h, h.desk, name);
  await operate(h.hub, ['PUT', `/clients/${created.id}/grants`], {
    body: { grants },
    token: h.desk.token,
  });
  return created;
};

const send = (h: Hub, { token }: Caller, body: Record<string, unknown>) =>
  operate(h.hub, ['PUT', '/delivery-settings'], { body, token });

// Makes a change the Hub must take, and answers its version.
const changed = async (h: Hub, caller: Caller, body: Record<string, unknown>) => {
  const { body: answer, status } = await answerOf(send(h, caller, body));
  expect([status, answer.error]).toEqual([200, undefined]);
  const { delivery } = DeliverySettingsChangedSchema.parse(answer);
  expect(delivery).toMatchObject({ active: true, problem: null });
  return delivery.version;
};

const setUp = (server: { url: URL }, version = 1) => ({
  channel: { server: server.url.href, token: TOKEN, topic: TOPIC },
  dashboard: DASHBOARD,
  on: true,
  version,
});

const testDelivery = (h: Hub, { token }: Caller) =>
  operate(h.hub, ['POST', '/delivery-tests'], { body: {}, token });

const down = (h: Hub, subject: string) =>
  h.db.sql.begin((tx) =>
    raise(tx, {
      kind: 'service_down',
      now: new Date(h.clock.now),
      reason: `${subject}: inactive (dead).`,
      subject,
      system: 'server-1',
    }),
  );

const sentTo = ({ received }: ReturnType<typeof stubNtfy>) =>
  received.map(({ authorization, body }) => ({
    authorization,
    title: (body as { title: string }).title,
    topic: (body as { topic: string }).topic,
  }));

const statusRow = async (h: Hub) => {
  const [row]: { delivery_configured: boolean; settings: Record<string, unknown> }[] = await h.db
    .sql`SELECT delivery_configured, settings FROM hub_status`;
  return row;
};

const settingsIn = (h: Hub): Promise<Record<string, unknown>[]> =>
  h.db.sql`SELECT * FROM hub_settings ORDER BY area, system, field`;

const lastRecord = async (h: Hub) => {
  const [row]: { detail: Record<string, unknown>; outcome: string; reason: string | null }[] =
    await h.db.sql`SELECT outcome, reason, detail FROM change_records ORDER BY id DESC LIMIT 1`;
  return row;
};

test('a Hub without [delivery] gets a channel through the API, and the next pass and a test both use it', async () => {
  using ntfy = stubNtfy();
  await using h = await startedHub();
  await down(h, 'nginx');
  await h.deliveryPass.run();
  expect((await statusRow(h))?.delivery_configured).toBe(false);
  expect(await refusalOf(testDelivery(h, h.desk))).toEqual([409, 'conflict']);

  expect(await changed(h, h.desk, setUp(ntfy.server))).toBe(2);

  await h.deliveryPass.run();
  expect((await answerOf(testDelivery(h, h.desk))).body.change).toMatchObject({
    outcome: 'applied',
  });
  const channel = { authorization: `Bearer ${TOKEN}`, topic: TOPIC };
  expect(sentTo(ntfy)).toEqual([
    { ...channel, title: 'Service down on server-1: nginx' },
    { ...channel, title: 'Heimdall test' },
  ]);
  expect(await statusRow(h)).toMatchObject({
    delivery_configured: true,
    settings: {
      delivery: {
        inUse: { on: true, server: ntfy.server.url.origin, token: 'set', topic: 'set' },
        version: 2,
      },
    },
  });
});

test('an import keeps a user name and password in the address as a sealed secret, and leaves no digest to search', async () => {
  using ntfy = stubNtfy();
  const { host } = ntfy.server.url;
  await using h = await startedHub({
    delivery: { ...deliverySectionTo(ntfy.server), url: `http://me:pa55-Zq83@${host}/${TOPIC}` },
  });
  await testDelivery(h, h.desk);
  expect(ntfy.received.map(({ authorization }) => authorization)).toEqual([
    `Basic ${Buffer.from('me:pa55-Zq83').toString('base64')}`,
  ]);
  const text = await everyText(h);
  for (const form of written(['pa55-Zq83', 'me:pa55-Zq83', TOPIC])) {
    expect(text).not.toContain(form);
  }
  const [area] = await h.db.sql`
    SELECT startup_digest AS digest FROM hub_settings_areas WHERE area = 'delivery'`;
  expect(area?.digest).toStartWith('v1.');
});

test('a new token is one change that names its field, the next message carries it, and the old one is gone', async () => {
  using ntfy = stubNtfy();
  await using h = await startedHub({ delivery: deliverySectionTo(ntfy.server, TOKEN) });
  const before = await settingsIn(h);

  await changed(h, h.desk, { channel: { token: NEW_TOKEN }, version: 1 });

  await testDelivery(h, h.desk);
  expect(sentTo(ntfy)).toMatchObject([{ authorization: `Bearer ${NEW_TOKEN}`, topic: TOPIC }]);
  const [record] = await h.db.sql`
    SELECT detail FROM change_records WHERE operation = 'change_delivery_settings'`;
  expect(record?.detail).toEqual({
    edits: [{ field: 'channel.token', previous: 'set', system: null, value: 'set' }],
    version: 2,
  });
  const held = before.find(({ field }) => field === 'channel.token')?.value;
  expect(held).toEqual({ sealed: expect.any(String) });
  expect((await settingsIn(h)).map(({ value }) => value)).not.toContainEqual(held);

  await changed(h, h.desk, { channel: { token: null }, version: 2 });
  await testDelivery(h, h.desk);
  expect(sentTo(ntfy).at(-1)?.authorization).toBeNull();
});

test('a new server needs the topic and token in the same change, and no stored secret reaches it', async () => {
  using first = stubNtfy();
  using second = stubNtfy();
  await using h = await startedHub({ delivery: deliverySectionTo(first.server, TOKEN) });
  const server = second.server.url.href;

  const refused = await answerOf(
    send(h, h.desk, { channel: { server, topic: NEW_TOPIC }, version: 1 }),
  );
  expect(refused.status).toBe(400);
  expect(refused.body).toMatchObject({
    code: 'invalid_settings',
    problems: [{ field: 'channel.token', kind: 'value', system: null }],
  });
  expect(refused.body.error).toContain('Enter the access token again');
  await testDelivery(h, h.desk);
  expect(second.received).toEqual([]);

  await changed(h, h.desk, {
    channel: { server, token: NEW_TOKEN, topic: NEW_TOPIC },
    version: 1,
  });
  await testDelivery(h, h.desk);
  expect(sentTo(second)).toMatchObject([
    { authorization: `Bearer ${NEW_TOKEN}`, topic: NEW_TOPIC },
  ]);
  expect(first.received).toHaveLength(1);

  // Even a server written straight into the database gets no secret of another.
  await h.db.sql`
    UPDATE hub_settings SET value = to_jsonb(${first.server.url.href}::text)
    WHERE field = 'channel.server'`;
  await h.db.sql`UPDATE hub_settings_areas SET version = 9 WHERE area = 'delivery'`;
  expect(String(await failure(h.deliveryPass.run()))).toContain('Enter them again');
  expect(first.received).toHaveLength(1);
});

test('only a device or a client with the delivery_settings grant changes delivery, from the version it read', async () => {
  using ntfy = stubNtfy();
  await using h = await startedHub();
  const others = ['silence', 'delivery_test', 'condition_limits', 'configuration_document'];
  const other = await clientOf(h, 'other', others);
  const agent = await clientOf(h, 'agent', ['delivery_settings']);

  expect(await refusalOf(send(h, other, setUp(ntfy.server)))).toEqual([403, 'forbidden']);
  expect(await changed(h, agent, setUp(ntfy.server))).toBe(2);
  expect(await refusalOf(send(h, h.desk, { on: false, version: 1 }))).toEqual([
    409,
    'stale_version',
  ]);
});

test('delivery that is off sends nothing and keeps the channel, and an alert that came and went is never pushed', async () => {
  using ntfy = stubNtfy();
  await using h = await startedHub({ delivery: deliverySectionTo(ntfy.server, TOKEN) });
  await h.db.sql`UPDATE delivery_status SET failing_since = now()`;

  await changed(h, h.desk, { on: false, version: 1 });
  await down(h, 'nginx');
  await down(h, 'postgres');
  await h.deliveryPass.run();
  expect(await refusalOf(testDelivery(h, h.desk))).toEqual([409, 'conflict']);
  expect(ntfy.received).toEqual([]);
  expect((await statusRow(h))?.delivery_configured).toBe(false);
  expect(await h.db.sql`SELECT failing_since FROM delivery_status`).toEqual([
    { failing_since: null },
  ]);
  h.clock.now += 60_000;
  await h.db.sql.begin((tx) =>
    clear(tx, {
      kind: 'service_down',
      now: new Date(h.clock.now),
      subject: 'nginx',
      system: 'server-1',
    }),
  );

  await changed(h, h.desk, { on: true, version: 2 });
  await h.deliveryPass.run();
  expect(sentTo(ntfy)).toEqual([
    {
      authorization: `Bearer ${TOKEN}`,
      title: 'Service down on server-1: postgres',
      topic: TOPIC,
    },
  ]);
});

const managed = (server: { url: URL }, extra: Record<string, unknown> = {}) => ({
  managed: {
    delivery: { channel: { server: server.url.href, token: TOKEN, topic: TOPIC } },
    ...extra,
  },
});
const apply = (h: Hub, { token }: Caller, body: unknown) =>
  operate(h.hub, ['PUT', '/configuration-document'], { body, token });

test('a managed channel refuses everyone by its manager’s name, leaves the rest editable, and still sends a test', async () => {
  using ntfy = stubNtfy();
  using elsewhere = stubNtfy();
  await using h = await startedHub();
  await changed(h, h.desk, { dashboard: DASHBOARD, version: 1 });
  const fleet = await clientOf(h, 'fleet-1', ['configuration_document', 'delivery_settings']);
  const document = managed(ntfy.server);
  const applied = DocumentAppliedSchema.parse((await answerOf(apply(h, fleet, document))).body);
  expect(applied.delivery).toMatchObject({ active: true, version: 3 });
  expect(
    applied.delivery.settings.map(({ field, manager, value }) => [field, manager, value]),
  ).toEqual([
    ['channel.server', 'fleet-1', ntfy.server.url.origin],
    ['channel.topic', 'fleet-1', 'set'],
    ['channel.token', 'fleet-1', 'set'],
  ]);
  // The same document again changes nothing, though it holds the secrets.
  expect((await answerOf(apply(h, fleet, document))).body).toMatchObject({ change: null });

  for (const caller of [h.desk, fleet]) {
    for (const channel of [
      { server: elsewhere.server.url.href, token: NEW_TOKEN, topic: NEW_TOPIC },
      { topic: NEW_TOPIC },
      { token: null },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one request at a time.
      const refused = await answerOf(send(h, caller, { channel, version: 3 }));
      expect([refused.status, refused.body.code, refused.body.error]).toEqual([
        409,
        'locked',
        'The delivery channel is managed by fleet-1.',
      ]);
    }
  }
  const limit = await answerOf(
    operate(h.hub, ['PUT', '/condition-limits'], {
      body: { edits: [{ field: 'disk.alert', system: null, value: 92 }], version: 1 },
      token: h.desk.token,
    }),
  );
  expect(limit.status).toBe(200);
  await changed(h, h.desk, { dashboard: 'https://other.example', on: true, version: 3 });
  await testDelivery(h, h.desk);
  expect(ntfy.received).toHaveLength(1);
  expect(ntfy.received[0]?.body).toMatchObject({ click: 'https://other.example/' });

  const release = await answerOf(
    operate(h.hub, ['POST', '/setting-releases'], {
      body: { area: 'delivery', field: 'channel', system: null, version: 4 },
      token: h.desk.token,
    }),
  );
  expect(DeliveryReleasedSchema.parse(release.body)).toMatchObject({
    change: { detail: { field: 'channel', manager: 'fleet-1' } },
    delivery: { active: true, version: 5 },
  });
  await changed(h, h.desk, { channel: { topic: NEW_TOPIC }, version: 5 });
});

test('a document cannot tell whether a secret is the one that a device of its manager’s name set', async () => {
  using ntfy = stubNtfy();
  await using h = await startedHub();
  const twin = await approveDevice(h, 'fleet-1');
  await changed(h, twin, setUp(ntfy.server));
  const fleet = await clientOf(h, 'fleet-1', ['configuration_document']);
  const { body } = await answerOf(
    apply(h, fleet, {
      initial: {
        delivery: { channel: { server: ntfy.server.url.href, token: TOKEN, topic: TOPIC } },
      },
    }),
  );
  const { settings } = DocumentAppliedSchema.parse(body).delivery;
  expect(settings.map(({ field, left }) => [field, left])).toEqual([
    ['channel.server', 'equal'],
    ['channel.topic', 'edited'],
    ['channel.token', 'edited'],
  ]);
});

test('a managed channel without a token locks out a token too', async () => {
  using ntfy = stubNtfy();
  await using h = await startedHub();
  const fleet = await clientOf(h, 'fleet-1', ['configuration_document']);
  await apply(h, fleet, {
    managed: { delivery: { channel: { server: ntfy.server.url.href, topic: TOPIC } } },
  });
  expect(await refusalOf(send(h, h.desk, { channel: { token: TOKEN }, version: 2 }))).toEqual([
    409,
    'locked',
  ]);
});

test('a document whose delivery part is not valid changes neither area, and leaves one refusal', async () => {
  using ntfy = stubNtfy();
  await using h = await startedHub();
  const fleet = await clientOf(h, 'fleet-1', ['configuration_document']);
  const before = await settingsIn(h);
  const limits = { conditions: { disk: { alert: 92 } } };
  for (const topic of ['not a topic', { localFile: true }]) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    const refused = await answerOf(
      apply(h, fleet, {
        managed: { ...limits, delivery: { channel: { server: ntfy.server.url.href, topic } } },
      }),
    );
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({
      code: 'invalid_settings',
      problems: [{ field: 'channel.topic' }],
    });
    expect(JSON.stringify(refused.body)).not.toContain('not a topic');
  }
  expect(await settingsIn(h)).toEqual(before);
  expect(await h.db.sql`SELECT version FROM hub_settings_areas`).toEqual([
    { version: 1 },
    { version: 1 },
    { version: 1 },
    { version: 1 },
  ]);
  expect(
    await h.db
      .sql`SELECT count FROM change_records WHERE operation = 'apply_configuration_document'`,
  ).toEqual([{ count: 2 }]);

  // One that is valid is one record with a section for each area.
  await apply(h, fleet, managed(ntfy.server, limits));
  expect((await lastRecord(h))?.detail).toMatchObject({
    areas: { conditions: { version: 2 }, delivery: { version: 2 } },
    manager: 'fleet-1',
  });
});

test('a secret in a local file is read for each message, stored nowhere, and kept from any other server', async () => {
  using ntfy = stubNtfy();
  using elsewhere = stubNtfy();
  await using files = await startHub();
  const path = join(files.home, 'topic');
  await writeFile(path, `${NEW_TOPIC}\n`);
  await using h = await startedHub({
    local: { files: { topic: path }, server: ntfy.server.url.href },
  });
  const channel = { server: ntfy.server.url.href, topic: { localFile: true } };
  await changed(h, h.desk, { channel, dashboard: DASHBOARD, on: true, version: 1 });
  await testDelivery(h, h.desk);
  expect(sentTo(ntfy)).toMatchObject([{ topic: NEW_TOPIC }]);
  expect(JSON.stringify(await settingsIn(h))).not.toContain(NEW_TOPIC);

  const moved = await answerOf(
    send(h, h.desk, { channel: { server: elsewhere.server.url.href }, version: 2 }),
  );
  expect(moved.body.error).toContain('is for another ntfy server');
  const token = await answerOf(
    send(h, h.desk, { channel: { token: { localFile: true } }, version: 2 }),
  );
  expect(token.body.error).toContain('names no file for the access token');

  await rm(path);
  await down(h, 'nginx');
  const failed = String(await failure(h.deliveryPass.run()));
  const change = (await answerOf(testDelivery(h, h.desk))).body.change as {
    outcome: string;
    reason: string;
  };
  expect(change.outcome).toBe('failed');
  for (const reason of [failed, change.reason]) {
    expect(reason).toContain('topic_file under [delivery_secrets]');
    expect(reason).not.toContain(path);
  }
  await writeFile(path, 'two words');
  const wrong = String(await failure(h.deliveryPass.run()));
  expect(wrong).toContain('does not hold one topic');
  expect(wrong).not.toContain('two words');
  expect(ntfy.received).toHaveLength(1);
});

test('a Hub whose key is gone starts, sends nothing, asks for the secrets again, and sends once it has them', async () => {
  using ntfy = stubNtfy();
  await using h = await startedHub({ delivery: deliverySectionTo(ntfy.server, TOKEN) });
  await down(h, 'nginx');
  await rm(secretKeyPath(h.home));

  await h.delivery.start();
  expect(h.warnings.join(' ')).toContain('cannot read the stored topic and access token');
  expect(String(await failure(h.deliveryPass.run()))).toContain('Enter them again');
  expect(await refusalOf(testDelivery(h, h.desk))).toEqual([409, 'conflict']);
  expect(ntfy.received).toEqual([]);
  expect(await statusRow(h)).toMatchObject({
    settings: { delivery: { inUse: { unreadable: ['topic', 'token'] } } },
  });

  await changed(h, h.desk, { channel: { token: NEW_TOKEN, topic: NEW_TOPIC }, version: 1 });
  await h.deliveryPass.run();
  expect(sentTo(ntfy)).toMatchObject([{ authorization: `Bearer ${NEW_TOKEN}`, topic: NEW_TOPIC }]);
  const said = h.warnings.length;
  await h.delivery.refresh();
  expect(h.warnings).toHaveLength(said);
});

test('a key file that cannot be used refuses a new secret, and says so without a path', async () => {
  using ntfy = stubNtfy();
  await using h = await startedHub({ delivery: deliverySectionTo(ntfy.server) });
  await writeFile(secretKeyPath(h.home), 'broken');
  const refused = await answerOf(send(h, h.desk, { channel: { topic: NEW_TOPIC }, version: 1 }));
  expect([refused.status, refused.body.code]).toEqual([409, 'conflict']);
  expect(refused.body.error).toContain('key file');
  expect(refused.body.error).not.toContain(h.home);
});

test('an older Hub on the upgraded database changes no stored delivery setting', async () => {
  using ntfy = stubNtfy();
  await using h = await startedHub({ delivery: deliverySectionTo(ntfy.server, TOKEN) });
  const before = await settingsIn(h);
  // What a Hub before stored delivery does as it starts, with its own hub.toml.
  await h.db.sql.begin((tx) =>
    storeConditionLimits(tx, parseConditionLimits(undefined), conditionOverrides(undefined)),
  );
  await h.db.sql`UPDATE hub_status SET started_at = now(), delivery_configured = true`;
  expect(await settingsIn(h)).toEqual(before);
  await h.db.sql`UPDATE hub_status SET started_at = ${new Date(NOW)}`;
  await h.delivery.start();
  await testDelivery(h, h.desk);
  expect(sentTo(ntfy)).toMatchObject([{ authorization: `Bearer ${TOKEN}`, topic: TOPIC }]);
});

// Answers once `change` is answered, or waits for the delivery lock.
const answeredOrWaiting = async (h: Hub, change: Promise<unknown>) => {
  let state: 'answered' | 'pending' | 'waiting' = 'pending';
  const note = async () => {
    await change;
    state = 'answered';
  };
  void note();
  while (state === 'pending') {
    // oxlint-disable-next-line no-await-in-loop -- polls for the wait to begin.
    const [row]: { n: number }[] = await h.db.sql`
      SELECT count(*)::int AS n FROM pg_locks l JOIN pg_database d ON d.oid = l.database
      WHERE l.locktype = 'advisory' AND NOT l.granted AND d.datname = current_database()`;
    if (row?.n === 1) {
      state = 'waiting';
    }
  }
  return state;
};

const channelOf = (server: { url: URL }) => ({
  channel: { server: server.url.href, token: NEW_TOKEN, topic: NEW_TOPIC },
});

test('a change of the channel waits for a pass that is sending, and no message starts on the old one after its answer', async () => {
  for (const change of [
    (h: Started, _: Caller, to: { url: URL }) => send(h, h.desk, { ...channelOf(to), version: 1 }),
    (h: Started, fleet: Caller, to: { url: URL }) =>
      apply(h, fleet, { managed: { delivery: channelOf(to) } }),
  ]) {
    const accepted = Promise.withResolvers<void>();
    using old = stubNtfy(200, accepted.promise);
    using next = stubNtfy();
    // oxlint-disable no-await-in-loop -- one Hub at a time.
    await using h = await startedHub({ delivery: deliverySectionTo(old.server, TOKEN) });
    const fleet = await clientOf(h, 'fleet-1', ['configuration_document']);
    await down(h, 'nginx');
    const pass = h.deliveryPass.run();
    while (old.received.length === 0) {
      await Bun.sleep(5);
    }

    const answer = answerOf(change(h, fleet, next.server));
    expect(await answeredOrWaiting(h, answer)).toBe('waiting');
    accepted.resolve();
    await pass;
    expect((await answer).body.delivery).toMatchObject({ active: true, version: 2 });

    await down(h, 'postgres');
    await h.deliveryPass.run();
    expect(old.received).toHaveLength(1);
    expect(sentTo(next)).toMatchObject([{ title: 'Service down on server-1: postgres' }]);
    // oxlint-enable no-await-in-loop
  }
});

test('a pass takes its settings once it keeps changes waiting, so none comes in between', async () => {
  using ntfy = stubNtfy();
  await using h = await startedHub({ delivery: deliverySectionTo(ntfy.server, TOKEN) });
  await down(h, 'nginx');
  let off: Promise<Response> | undefined;
  let state: string | undefined;
  const pass = deliveryPass({
    log: () => {},
    now: () => h.clock.now,
    open: h.openDelivery,
    running: {
      ...h.delivery,
      refresh: async () => {
        const isNewest = await h.delivery.refresh();
        off = send(h, h.desk, { on: false, version: 1 });
        state = await answeredOrWaiting(h, off);
        return isNewest;
      },
    },
    sql: h.db.sql,
  });
  await pass.run();
  expect(state).toBe('waiting');
  expect((await off)?.status).toBe(200);
  expect(ntfy.received).toHaveLength(1);
});

// Every way a value could be written down.
const written = (secrets: readonly string[]) =>
  secrets.flatMap((secret) => {
    const bytes = Buffer.from(secret);
    return [
      secret,
      encodeURIComponent(secret),
      bytes.toString('hex'),
      bytes.toString('base64').replace(/=+$/u, ''),
      bytes.toString('base64url'),
    ];
  });

const everyText = async (h: Hub): Promise<string> => {
  const columns: { column_name: string; table_name: string }[] = await h.db.sql`
    SELECT c.table_name, c.column_name FROM information_schema.columns c
    JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
      AND c.data_type IN ('text', 'json', 'jsonb', 'bytea', 'ARRAY')`;
  const parts: string[] = [];
  for (const { column_name: column, table_name: table } of columns) {
    // oxlint-disable-next-line no-await-in-loop -- one column at a time.
    const rows: { text: string | null }[] = await h.db.sql.unsafe(
      `SELECT string_agg("${column}"::text, ' ') AS text FROM "${table}"`,
    );
    parts.push(rows[0]?.text ?? '');
  }
  return parts.join('\n');
};

test('a dashboard address that holds the topic is refused however the two arrive, and its path is in no record', async () => {
  using ntfy = stubNtfy();
  await using h = await startedHub();
  const server = ntfy.server.url.href;
  const holding = `https://ntfy.example/${TOPIC}`;
  const refused = async (sent: Promise<Response>) => {
    const { body } = await answerOf(sent);
    expect(body).toMatchObject({
      error: 'Give this address without the topic.',
      problems: [{ field: 'dashboard' }],
    });
    const records = JSON.stringify(
      await h.db.sql`SELECT detail FROM change_records WHERE outcome = 'refused'`,
    );
    expect(records).toContain('https://ntfy.example/…');
    expect(records).not.toContain(TOPIC.slice(1));
  };
  await refused(send(h, h.desk, { ...setUp(ntfy.server), dashboard: holding }));

  // One part of a document gives the topic, and another the address.
  const fleet = await clientOf(h, 'fleet-1', ['configuration_document']);
  await refused(
    apply(h, fleet, {
      initial: { delivery: { dashboard: holding } },
      managed: { delivery: { channel: { server, topic: TOPIC } } },
    }),
  );

  await changed(h, h.desk, setUp(ntfy.server));
  await refused(send(h, h.desk, { dashboard: `${holding}/json`, version: 2 }));
  await refused(
    send(h, h.desk, { dashboard: holding.replace(TOPIC, `%68${TOPIC.slice(1)}`), version: 2 }),
  );

  // A new topic is held against the address that is stored.
  await changed(h, h.desk, { dashboard: `https://ntfy.example/${NEW_TOPIC}`, version: 2 });
  const late = await answerOf(send(h, h.desk, { channel: { topic: NEW_TOPIC }, version: 3 }));
  expect(late.body).toMatchObject({ problems: [{ field: 'dashboard' }] });
  // No other change is refused for it.
  await changed(h, h.desk, { on: false, version: 3 });
});

test('no answer, record, log line, or column holds a secret after it was entered, nor after a refusal', async () => {
  using ntfy = stubNtfy();
  await using h = await startedHub();
  const fleet = await clientOf(h, 'fleet-1', ['configuration_document']);
  const secrets = [TOPIC, TOKEN, NEW_TOPIC, NEW_TOKEN, 'typo-Zq82', 'spaced s3cret'];
  const said: string[] = [];
  const expectNoSecret = async () => {
    const everywhere = [
      ...said,
      await everyText(h),
      ...h.warnings,
      ...h.logged,
      ...h.errors.map((error) => Bun.inspect(error)),
    ].join('\n');
    for (const form of written(secrets)) {
      expect(everywhere).not.toContain(form);
    }
  };
  const say = async (sent: Promise<Response>) => {
    const { body } = await answerOf(sent);
    said.push(JSON.stringify(body));
  };
  const server = ntfy.server.url.href;

  await say(send(h, h.desk, setUp(ntfy.server)));
  await say(send(h, h.desk, { channel: { token: NEW_TOKEN, topic: NEW_TOPIC }, version: 2 }));
  // Refused: stale, malformed in every place, not one a server takes, and a topic
  // pasted into the address.
  await say(send(h, h.desk, { channel: { token: TOKEN }, version: 1 }));
  await say(send(h, h.desk, { channel: { token: 'spaced s3cret' }, version: 3 }));
  await say(send(h, h.desk, { channel: { 'typo-Zq82': 1 }, version: 3 }));
  await say(send(h, h.desk, { channel: { token: { 'typo-Zq82': true } }, version: 3 }));
  await say(
    send(h, h.desk, {
      channel: { server: `${server}${NEW_TOPIC}`, token: TOKEN, topic: NEW_TOPIC },
      version: 3,
    }),
  );
  await say(
    send(h, h.desk, {
      channel: { server: server.replace('//', `//me:${TOKEN}@`), token: TOKEN, topic: TOPIC },
      version: 3,
    }),
  );
  await say(
    operate(h.hub, ['PUT', '/delivery-settings'], { body: `{"x": ${TOKEN}`, token: h.desk.token }),
  );
  await say(
    send(h, h.desk, {
      channel: { topic: NEW_TOPIC },
      dashboard: `${server}${NEW_TOPIC}`,
      version: 3,
    }),
  );
  // Now, because this caller's next refusal replaces the record.
  await expectNoSecret();
  await say(apply(h, fleet, managed(ntfy.server)));
  await say(apply(h, fleet, { managed: { delivery: { channel: { [TOKEN]: TOPIC } } } }));
  await say(send(h, h.desk, { channel: { topic: NEW_TOPIC }, version: 4 }));
  await say(testDelivery(h, h.desk));
  await down(h, 'nginx');
  await h.deliveryPass.run();

  expect(ntfy.received).toHaveLength(2);
  await expectNoSecret();
});
