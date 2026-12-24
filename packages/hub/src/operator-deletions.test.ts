import { expect, test } from 'bun:test';

import { SystemPurgePreviewSchema, SystemPurgeStartedSchema } from '@heimdall/schema';
import type { PurgeScope } from '@heimdall/schema';

import { prunePass } from './prune-pass.ts';
import { holdPurges } from './purge-run.ts';
import { changeSettings } from './stored-settings.ts';
import {
  answerOf,
  approveDevice,
  createClient,
  issue,
  lockWaits,
  NOW,
  openGeneration,
  operate,
  push,
  redeem,
  refusalOf,
  report,
  sendChunk,
  startHub,
  unpair,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';
import { plainRows } from './testing/postgres.ts';

// What a client may delete without a browser (docs/reference/http.md#grants).

const DAY = 86_400_000;
const SYSTEM = 'laptop-1';

// The nine grants there were before the three that delete history.
const ORDINARY = [
  'silence',
  'delivery_test',
  'pairing_codes',
  'unpair',
  'condition_limits',
  'configuration_document',
  'delivery_settings',
  'prices',
  'retention',
];
const DELETING = ['shorten_retention', 'purge_monitoring', 'purge_transcripts'];

const upload = async (h: Hub, path: string, token: string) => {
  const opened = await openGeneration(h.hub, { path, source: 'claude-code' }, { token });
  const { generation } = (await opened.json()) as { generation: number };
  await sendChunk(h.hub, generation, { content: 'hello', offset: 0, token });
};

// A Hub with two Systems that each hold a sample of ten days ago and one of now. laptop-1
// also has a transcript and a limit of its own, and is unpaired.
const startHistory = async () => {
  const h = await startHub();
  const { sql } = h.db;
  await sql`
    INSERT INTO hub_status (version, started_at, delivery_configured, last_runs)
    VALUES ('test', ${new Date(NOW)}, false, '{}')`;
  await h.limits.start();
  await h.retention.start();
  const desk = await approveDevice(h, 'Desk Firefox');
  const times = [NOW - 10 * DAY, NOW];
  await push(h.hub, report('server-1', times), { token: 'server-token' });
  await push(h.hub, report(SYSTEM, times), { token: 'laptop-token' });
  await upload(h, 'my-project/a.jsonl', 'laptop-token');
  await sql.begin((tx) =>
    changeSettings(tx, h.limits.area, {
      actor: { id: null, kind: 'cli', name: null },
      edits: [{ field: 'disk.alert', system: SYSTEM, value: 95 }],
      now: NOW,
      operation: 'change_condition_limits',
      section: h.limits.section,
    }),
  );
  await unpair(sql, SYSTEM);
  return { ...h, desk, [Symbol.asyncDispose]: () => h[Symbol.asyncDispose]() };
};
type History = Awaited<ReturnType<typeof startHistory>>;

const grant = async (h: History, id: string, grants: readonly string[]) => {
  const { status } = await operate(h.hub, ['PUT', `/clients/${id}/grants`], {
    body: { grants },
    token: h.desk.token,
  });
  expect(status).toBe(200);
};

const clientWith = async (h: History, grants: readonly string[]) => {
  const client = await createClient(h, h.desk, 'cleaner');
  await grant(h, client.id, grants);
  return client;
};

const reviewOf = async (h: Hub) => {
  const { body } = await answerOf(
    operate(h.hub, ['GET', `/system-purge-preview?system=${SYSTEM}`]),
  );
  return SystemPurgePreviewSchema.parse(body).review;
};

const keep = (h: Hub, token: string | undefined, edits: Record<string, number | null>) =>
  operate(h.hub, ['PUT', '/retention'], {
    body: {
      edits: Object.entries(edits).map(([field, value]) => ({ field, value })),
      version: 1,
    },
    ...(token === undefined ? {} : { token }),
  });

const purge = (
  h: Hub,
  token: string | undefined,
  { review, scope }: { review: string; scope: readonly PurgeScope[] },
) =>
  operate(h.hub, ['POST', '/system-purges'], {
    body: { review, scope, system: SYSTEM },
    ...(token === undefined ? {} : { token }),
  });

// What is left once whatever was asked for has ended and the Hub has pruned.
const left = async (h: Hub) => {
  await h.hub.purges.settled();
  await prunePass({
    now: () => h.clock.now,
    retention: h.retention,
    signal: new AbortController().signal,
    sql: h.db.sql,
    status: {
      pass: async (_name, task) => {
        await task();
      },
    },
  }).run();
  const [row]: Record<string, number>[] = await h.db.sql`
    SELECT (SELECT count(*)::int FROM vitals_samples WHERE system = ${SYSTEM}) AS samples,
      (SELECT count(*)::int FROM hub_settings WHERE system = ${SYSTEM}) AS limits,
      (SELECT count(*)::int FROM transcript_chunks) AS chunks,
      (SELECT count(*)::int FROM vitals_samples WHERE system = 'server-1') AS others`;
  return row;
};
const ALL = { chunks: 1, limits: 1, others: 2, samples: 2 };
// The ten-day-old sample of each System goes with a seven-day window.
const PRUNED = { ...ALL, others: 1, samples: 1 };

// Each request, the same whoever sends it, and what is left when the Hub allows it.
const REQUESTS = {
  document: {
    left: PRUNED,
    send: (h: Hub, token?: string) =>
      operate(h.hub, ['PUT', '/configuration-document'], {
        body: { managed: { retention: { rawVitalsDays: 7 } } },
        ...(token === undefined ? {} : { token }),
      }),
  },
  lengthen: {
    left: ALL,
    send: (h: Hub, token?: string) => keep(h, token, { rollupDays: 730 }),
  },
  mixed: {
    left: PRUNED,
    send: (h: Hub, token?: string) => keep(h, token, { rawVitalsDays: 7, rollupDays: 730 }),
  },
  purge_both: {
    left: { ...ALL, chunks: 0, limits: 0, samples: 0 },
    send: async (h: Hub, token?: string) =>
      purge(h, token, { review: await reviewOf(h), scope: ['monitoring', 'transcripts'] }),
  },
  purge_monitoring: {
    left: { ...ALL, limits: 0, samples: 0 },
    send: async (h: Hub, token?: string) =>
      purge(h, token, { review: await reviewOf(h), scope: ['monitoring'] }),
  },
  purge_transcripts: {
    left: { ...ALL, chunks: 0 },
    send: async (h: Hub, token?: string) =>
      purge(h, token, { review: await reviewOf(h), scope: ['transcripts'] }),
  },
  shorten: {
    left: PRUNED,
    send: (h: Hub, token?: string) => keep(h, token, { rawVitalsDays: 7 }),
  },
} as const;
type RequestName = keyof typeof REQUESTS;

const CLIENTS: { allowed: RequestName[]; grants: string[]; who: string }[] = [
  { allowed: [], grants: [], who: 'no grants' },
  { allowed: ['lengthen'], grants: ORDINARY, who: 'every ordinary grant' },
  { allowed: ['shorten'], grants: ['shorten_retention'], who: 'shorten_retention alone' },
  { allowed: ['purge_monitoring'], grants: ['purge_monitoring'], who: 'purge_monitoring alone' },
  { allowed: ['purge_transcripts'], grants: ['purge_transcripts'], who: 'purge_transcripts alone' },
  {
    allowed: ['shorten', 'purge_monitoring', 'purge_transcripts', 'purge_both'],
    grants: DELETING,
    who: 'the three that delete history',
  },
  {
    allowed: ['document', 'lengthen', 'mixed', 'shorten'],
    grants: [...ORDINARY, 'shorten_retention'],
    who: 'every ordinary grant and shorten_retention',
  },
];

test.each(
  CLIENTS.flatMap(({ allowed, grants, who }) =>
    (Object.keys(REQUESTS) as RequestName[]).map((name) => ({
      grants,
      isAllowed: allowed.includes(name),
      name,
      who,
    })),
  ),
)('a client with $who sends $name, allowed: $isAllowed', async ({ grants, isAllowed, name }) => {
  await using h = await startHistory();
  const { token } = await clientWith(h, grants);
  const { body, status } = await answerOf(REQUESTS[name].send(h, token));
  expect([status, body.code]).toEqual(isAllowed ? [200, undefined] : [403, 'forbidden']);
  expect(await left(h)).toEqual(isAllowed ? REQUESTS[name].left : ALL);
  expect(h.errors).toEqual([]);
});

test('a request without a credential, or with a revoked one, deletes nothing', async () => {
  await using h = await startHistory();
  const { id, token } = await clientWith(h, [...ORDINARY, ...DELETING]);
  await operate(h.hub, ['DELETE', `/clients/${id}`], { token: h.desk.token });
  for (const { send } of Object.values(REQUESTS)) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await refusalOf(send(h))).toEqual([401, 'unauthorized']);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    expect(await refusalOf(send(h, token))).toEqual([401, 'unauthorized']);
  }
  expect(await left(h)).toEqual(ALL);
});

test('a client revoked, or without its grant, between the check and the change deletes nothing', async () => {
  await using h = await startHistory();
  const client = await clientWith(h, DELETING);
  const { id, token } = client;
  // Used within the hour, so the first check writes nothing and waits for nobody.
  await operate(h.hub, ['GET', '/self'], { token });
  const review = await reviewOf(h);

  // It passed its first check and waits for another purge while it loses one grant.
  const hold = await holdPurges(h.db.sql, 0);
  const purging = refusalOf(purge(h, token, { review, scope: ['monitoring', 'transcripts'] }));
  await lockWaits(h.db.sql, 1);
  await grant(h, id, ['shorten_retention', 'purge_monitoring']);
  await hold?.release();
  expect(await purging).toEqual([403, 'forbidden']);

  // And it waits for its own row while that is deleted.
  let shortening: Promise<unknown> | undefined;
  await h.db.sql.begin(async (tx) => {
    await tx`DELETE FROM clients WHERE id = ${id}::bigint`;
    shortening = refusalOf(keep(h, token, { rawVitalsDays: 7 }));
    await lockWaits(h.db.sql, 1);
  });
  expect(await shortening).toEqual([401, 'unauthorized']);
  expect(await left(h)).toEqual(ALL);
});

test('a purge whose client loses the grant for one part while it runs deletes neither part', async () => {
  await using h = await startHistory();
  const { id, token } = await clientWith(h, DELETING);
  const review = await reviewOf(h);
  await h.db.sql.begin(async (tx) => {
    await tx`SELECT 1 FROM systems WHERE name = ${SYSTEM} FOR UPDATE`;
    const { status } = await purge(h, token, { review, scope: ['monitoring', 'transcripts'] });
    expect(status).toBe(200);
    await lockWaits(h.db.sql, 1);
    await grant(h, id, ['purge_monitoring']);
  });
  expect(await left(h)).toEqual(ALL);
  const records = await plainRows(
    h.db.sql`SELECT outcome, reason FROM change_records WHERE operation = 'purge_system'`,
  );
  expect(records).toEqual([
    {
      outcome: 'failed',
      reason:
        'The caller was revoked or lost its permission while the purge ran. Nothing was deleted.',
    },
  ]);
});

test('an obsolete purge by a client is refused: without a review, for a System paired again, and for one that holds something new', async () => {
  await using h = await startHistory();
  const { token } = await clientWith(h, DELETING);
  const scope = ['monitoring', 'transcripts'] as const;
  const bare = operate(h.hub, ['POST', '/system-purges'], {
    body: { scope, system: SYSTEM },
    token,
  });
  expect(await refusalOf(bare)).toEqual([409, 'review_required']);

  const review = await reviewOf(h);
  const paired = await redeem(h.hub, { code: await issue(h, SYSTEM) });
  const collector = (await paired.json()) as { token: string };
  expect(await refusalOf(purge(h, token, { review, scope }))).toEqual([409, 'conflict']);

  await upload(h, 'my-project/b.jsonl', collector.token);
  await unpair(h.db.sql, SYSTEM);
  expect(await refusalOf(purge(h, token, { review, scope }))).toEqual([409, 'review_required']);
  expect(await left(h)).toEqual({ ...ALL, chunks: 2 });
});

test('a client that only shortens is judged by what is stored when it asks, and not by a review', async () => {
  await using h = await startHistory();
  const { token } = await clientWith(h, ['shorten_retention']);
  const send = (version: number, value: number | null, reviewedAt?: string) =>
    answerOf(
      operate(h.hub, ['PUT', '/retention'], {
        body: { edits: [{ field: 'rawVitalsDays', value }], reviewedAt, version },
        token,
      }),
    );
  const old = new Date(NOW - DAY).toISOString();
  expect((await send(1, 7, old)).status).toBe(200);
  // Seven days are stored now, so the same request changes nothing and ten would lengthen.
  expect((await send(2, 7)).body).toMatchObject({ change: null, retention: { version: 2 } });
  const longer = await send(2, 10);
  expect([longer.status, longer.body.error]).toEqual([
    403,
    'This client can shorten a retention window but not change one otherwise, so nothing changed. That needs the retention grant.',
  ]);
  expect((await send(2, null)).status).toBe(403);
  expect((await send(1, 5)).body).toMatchObject({ code: 'stale_version', storedVersion: 2 });
  expect(h.retention.current().rawVitalsDays).toBe(7);
});

test('no grant shortens a window that a manager holds', async () => {
  await using h = await startHistory();
  const { token } = await clientWith(h, [...ORDINARY, ...DELETING]);
  await h.db.sql`
    INSERT INTO hub_settings (area, system, field, value, origin, manager, set_at)
    VALUES ('retention', '', 'rawVitalsDays', '30', 'set', 'fleet-1', now())`;
  expect(await refusalOf(keep(h, token, { rawVitalsDays: 7 }))).toEqual([409, 'locked']);
});

test('the record of a deletion names the client, what it covered and how it ended, and no secret', async () => {
  await using h = await startHistory();
  const { id, token } = await clientWith(h, DELETING);
  await keep(h, token, { rawVitalsDays: 7 });
  const review = await reviewOf(h);
  const { body } = await answerOf(purge(h, token, { review, scope: ['transcripts'] }));
  expect(SystemPurgeStartedSchema.parse(body).change).toMatchObject({
    actor: { id, kind: 'client', name: 'cleaner' },
    outcome: 'unknown',
  });
  await h.hub.purges.settled();
  await grant(h, id, ['purge_monitoring']);
  await refusalOf(purge(h, token, { review, scope: ['monitoring', 'transcripts'] }));

  const records = await plainRows(h.db.sql<Record<string, unknown>[]>`
    SELECT actor_name, operation, target_name, detail, outcome, reason FROM change_records
    WHERE actor_kind = 'client' ORDER BY id`);
  expect(records).toMatchObject([
    {
      actor_name: 'cleaner',
      detail: { shortened: ['rawVitalsDays'] },
      operation: 'change_retention',
      outcome: 'applied',
    },
    {
      actor_name: 'cleaner',
      detail: { scope: ['transcripts'], settings: [] },
      operation: 'purge_system',
      outcome: 'applied',
      target_name: SYSTEM,
    },
    {
      actor_name: 'cleaner',
      detail: null,
      operation: 'purge_system',
      outcome: 'refused',
      reason: 'This client cannot make that change without the purge_transcripts grant.',
      target_name: null,
    },
  ]);
  const text = JSON.stringify(records);
  expect(text).not.toContain(token);
  expect(text).not.toContain(review);
});
