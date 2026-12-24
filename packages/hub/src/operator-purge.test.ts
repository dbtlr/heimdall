import { expect, test } from 'bun:test';

import { SystemPurgePreviewSchema, SystemPurgeStartedSchema } from '@heimdall/schema';
import type { PurgeScope } from '@heimdall/schema';

import { changeSettings } from './stored-settings.ts';
import {
  answerOf,
  approveDevice,
  createClient,
  issue,
  issueCode,
  lockWaits,
  NOW,
  openGeneration,
  operate,
  push,
  redeem,
  refusalOf,
  report,
  sendChunk,
  settleLostPurges,
  startHub,
  timeline,
  unpair,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';
import { plainRows } from './testing/postgres.ts';

const MINUTE = 60_000;
const SYSTEM = 'laptop-1';

const upload = async (h: Hub, path: string, token = 'laptop-token') => {
  const opened = await openGeneration(h.hub, { path, source: 'claude-code' }, { token });
  const { generation } = (await opened.json()) as { generation: number };
  await sendChunk(h.hub, generation, { content: 'hello', offset: 0, token });
};

// A Hub where laptop-1 reported, archived a transcript, set a limit of its own, and
// was then unpaired.
const retired = async () => {
  const h = await startHub();
  await h.limits.start();
  const desk = await approveDevice(h, 'Desk Firefox');
  expect((await push(h.hub, report(SYSTEM, [NOW]), { token: 'laptop-token' })).status).toBe(200);
  await upload(h, 'my-project/a.jsonl');
  await ownLimit(h, 95);
  await unpair(h.db.sql, SYSTEM);
  return { ...h, desk, [Symbol.asyncDispose]: () => h[Symbol.asyncDispose]() };
};
type Retired = Awaited<ReturnType<typeof retired>>;

const ownLimit = (h: Hub, value: number | null) =>
  h.db.sql.begin(async (tx) => {
    const [row]: { version: number }[] =
      await tx`SELECT version FROM hub_settings_areas WHERE area = 'conditions'`;
    return changeSettings(tx, h.limits.area, {
      actor: { id: null, kind: 'cli', name: null },
      edits: [{ field: 'disk.alert', system: SYSTEM, value }],
      now: NOW,
      operation: 'change_condition_limits',
      readVersion: row?.version ?? 0,
      section: h.limits.section,
    });
  });

const preview = async (h: Hub, system = SYSTEM) => {
  const { body, status } = await answerOf(
    operate(h.hub, ['GET', `/system-purge-preview?system=${system}`]),
  );
  expect(status).toBe(200);
  return SystemPurgePreviewSchema.parse(body);
};

const ask = (
  h: Retired,
  scope: PurgeScope[],
  { review, token = h.desk.token }: { review?: string; token?: string } = {},
) =>
  operate(h.hub, ['POST', '/system-purges'], {
    body: { scope, system: SYSTEM, ...(review === undefined ? {} : { review }) },
    token,
  });

// Reviews and starts a purge, and gives its record.
const start = async (h: Retired, scope: PurgeScope[]) => {
  const { review } = await preview(h);
  const { body, status } = await answerOf(ask(h, scope, { review }));
  expect(status).toBe(200);
  return SystemPurgeStartedSchema.parse(body).change;
};

const records = (h: Hub) =>
  plainRows(
    h.db.sql<{ actor_kind: string; detail: unknown; outcome: string; reason: string | null }[]>`
      SELECT actor_kind, detail, outcome, reason FROM change_records
      WHERE operation = 'purge_system' ORDER BY id`,
  );

const held = async (h: Hub) => {
  const [row]: Record<string, number>[] = await h.db.sql`
    SELECT (SELECT count(*)::int FROM systems WHERE name = ${SYSTEM}) AS systems,
      (SELECT count(*)::int FROM vitals_samples WHERE system = ${SYSTEM}) AS samples,
      (SELECT count(*)::int FROM hub_settings WHERE system = ${SYSTEM}) AS settings,
      (SELECT count(*)::int FROM transcript_chunks) AS chunks`;
  return row;
};
const ALL = { chunks: 1, samples: 1, settings: 1, systems: 1 };
const NONE = { chunks: 0, samples: 0, settings: 0, systems: 0 };

// Holds a row that a purge deletes, runs `during` once the purge waits for it, and
// lets it go.
const whilePurging = async <T>(h: Retired, scope: PurgeScope[], during: () => Promise<T>) => {
  const lock = await h.db.sql.reserve();
  await lock`BEGIN`;
  await lock`SELECT 1 FROM systems WHERE name = ${SYSTEM} FOR UPDATE`;
  try {
    const change = await start(h, scope);
    await lockWaits(h.db.sql, 1);
    return { change, result: await during() };
  } finally {
    await lock`ROLLBACK`;
    await lock.release();
    await h.hub.purges.settled();
  }
};

test('an approved browser purges the monitoring history it reviewed, and later the transcripts', async () => {
  await using h = await retired();
  const { change } = await whilePurging(h, ['monitoring'], async () => {
    expect(await records(h)).toMatchObject([{ outcome: 'unknown' }]);
  });

  expect(change).toMatchObject({
    actor: { id: h.desk.id, kind: 'device', name: 'Desk Firefox' },
    detail: {
      scope: ['monitoring'],
      settings: [{ area: 'conditions', field: 'disk.alert', manager: null }],
    },
    operation: 'purge_system',
    outcome: 'unknown',
    target: { id: null, kind: 'system', name: SYSTEM },
  });
  expect(await records(h)).toMatchObject([{ outcome: 'applied', reason: null }]);
  expect(await held(h)).toEqual({ ...NONE, chunks: 1 });
  const kept = await preview(h);
  expect(kept).toMatchObject({ monitoring: null, transcripts: { files: 1 } });

  await start(h, ['transcripts']);
  await h.hub.purges.settled();
  expect(await held(h)).toEqual(NONE);
  expect(await preview(h)).toMatchObject({ monitoring: null, transcripts: null });
  expect(await records(h)).toMatchObject([{ outcome: 'applied' }, { outcome: 'applied' }]);
  expect(h.errors).toEqual([]);
});

test('a purge of transcripts alone leaves the monitoring history and the settings', async () => {
  await using h = await retired();
  await start(h, ['transcripts']);
  await h.hub.purges.settled();
  expect(await held(h)).toEqual({ ...ALL, chunks: 0 });
});

test('a repeat after a lost answer starts nothing more', async () => {
  await using h = await retired();
  const { review } = await preview(h);
  await ask(h, ['monitoring'], { review });
  await h.hub.purges.settled();
  const again = await answerOf(ask(h, ['monitoring'], { review }));
  expect([again.status, again.body]).toEqual([200, { change: null }]);
  expect(await records(h)).toHaveLength(1);
});

test('only an approved device purges, after a review, and a refusal deletes nothing', async () => {
  await using h = await retired();
  const { review } = await preview(h);
  const agent = await createClient(h, h.desk, 'agent');
  await operate(h.hub, ['PUT', `/clients/${agent.id}/grants`], {
    body: { grants: ['unpair', 'retention'] },
    token: h.desk.token,
  });

  expect(await refusalOf(ask(h, ['monitoring'], { review, token: agent.token }))).toEqual([
    403,
    'forbidden',
  ]);
  expect(await refusalOf(ask(h, ['monitoring'], { review, token: 'guess' }))).toEqual([
    401,
    'unauthorized',
  ]);
  expect(await refusalOf(ask(h, ['monitoring']))).toEqual([409, 'review_required']);
  expect(await refusalOf(ask(h, []))).toEqual([400, 'invalid_request']);
  expect(await held(h)).toEqual(ALL);
  expect(await records(h)).toMatchObject([{ actor_kind: 'client', outcome: 'refused' }]);
});

test('a paired System and one whose code waits are refused, and the preview says why', async () => {
  await using h = await retired();
  const { review } = await preview(h);
  const issued = await answerOf(
    operate(h.hub, ['POST', '/pairing-codes'], {
      body: { system: SYSTEM },
      token: h.desk.token,
    }),
  );
  const { pairingCode } = issued.body as { pairingCode: { code: string; id: string } };

  expect(await refusalOf(ask(h, ['monitoring'], { review }))).toEqual([409, 'conflict']);
  expect((await preview(h)).refusal).toEqual({
    issued: {
      at: new Date(NOW).toISOString(),
      by: { id: h.desk.id, kind: 'device', name: 'Desk Firefox' },
    },
    kind: 'code_waiting',
    pairingCodeId: pairingCode.id,
  });

  expect((await redeem(h.hub, { code: pairingCode.code })).status).toBe(200);
  expect(await refusalOf(ask(h, ['monitoring'], { review }))).toEqual([409, 'conflict']);
  expect((await preview(h)).refusal).toEqual({ kind: 'paired' });
  expect(await held(h)).toEqual(ALL);
  expect(await records(h)).toEqual([]);
});

test('an expired Pairing code does not hold a purge back', async () => {
  await using h = await retired();
  await issue(h, SYSTEM);
  h.clock.now = NOW + 11 * MINUTE;
  expect((await preview(h)).refusal).toBeNull();
  await start(h, ['monitoring']);
  await h.hub.purges.settled();
  expect(await held(h)).toEqual({ ...NONE, chunks: 1 });
});

test('a purge is refused if the scope it names holds something new, and only then', async () => {
  await using h = await retired();
  const { review } = await preview(h);
  // Paired again, it uploads a transcript and is unpaired.
  const paired = await redeem(h.hub, { code: await issue(h, SYSTEM) });
  const { token } = (await paired.json()) as { token: string };
  await upload(h, 'my-project/b.jsonl', token);
  await unpair(h.db.sql, SYSTEM);
  for (const scope of ['monitoring', 'transcripts'] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await refusalOf(ask(h, [scope], { review }))).toEqual([409, 'review_required']);
  }

  const second = await preview(h);
  await ownLimit(h, 96);
  const changed = [
    await refusalOf(ask(h, ['monitoring'], { review: second.review })),
    await refusalOf(ask(h, ['monitoring', 'transcripts'], { review: second.review })),
  ];
  expect(changed).toEqual([
    [409, 'review_required'],
    [409, 'review_required'],
  ]);
  expect(await records(h)).toEqual([]);

  const only = await answerOf(ask(h, ['transcripts'], { review: second.review }));
  expect(only.status).toBe(200);
});

test('a review ends with what it described, although the same is uploaded again', async () => {
  await using h = await retired();
  const { review } = await preview(h);
  await start(h, ['transcripts']);
  await h.hub.purges.settled();
  const paired = await redeem(h.hub, { code: await issue(h, SYSTEM) });
  const { token } = (await paired.json()) as { token: string };
  await upload(h, 'my-project/a.jsonl', token);
  await unpair(h.db.sql, SYSTEM);
  expect(await refusalOf(ask(h, ['transcripts'], { review }))).toEqual([409, 'review_required']);
});

test('a purge records the settings it deletes, as its preview names them, without one that was reset', async () => {
  await using h = await retired();
  await ownLimit(h, null);
  expect((await preview(h)).monitoring?.settings).toEqual([]);
  await start(h, ['monitoring']);
  await h.hub.purges.settled();
  expect(await records(h)).toMatchObject([{ detail: { settings: [] }, outcome: 'applied' }]);
});

test('Sessions parsed after the review, and rows a prune took, do not make it stale', async () => {
  await using h = await retired();
  const { review } = await preview(h);
  await timeline(NOW)
    .addSession(h.db.sql, { id: 's1', requests: [1, 2] })
    .then(() => h.db.sql`DELETE FROM transcript_generations WHERE path LIKE 'projects/p/%'`);
  await h.db.sql`DELETE FROM vitals_samples WHERE system = ${SYSTEM}`;
  expect((await answerOf(ask(h, ['monitoring', 'transcripts'], { review }))).status).toBe(200);
});

test('a System cannot be paired while its purge runs, and the wait is bounded', async () => {
  await using h = await retired();
  const { result } = await whilePurging(h, ['monitoring'], () =>
    refusalOf(
      operate(h.hub, ['POST', '/pairing-codes'], {
        body: { system: SYSTEM },
        token: h.desk.token,
      }),
    ),
  );
  expect(result).toEqual([503, 'unavailable']);
  expect(await records(h)).toMatchObject([{ outcome: 'applied' }]);
  expect((await issueCode(h.db.sql, { now: NOW, system: SYSTEM })).paired).toBe(false);
});

test('one purge runs at a time', async () => {
  await using h = await retired();
  const { review } = await preview(h);
  const { result } = await whilePurging(h, ['monitoring'], async () => [
    await refusalOf(ask(h, ['monitoring'], { review })),
    (await preview(h, 'server-9')).refusal,
  ]);
  expect(result).toEqual([
    [409, 'conflict'],
    { kind: 'purge_running', startedAt: new Date(NOW).toISOString(), system: SYSTEM },
  ]);
  expect(await records(h)).toHaveLength(1);
});

test('a purge whose caller is revoked while it runs deletes nothing', async () => {
  await using h = await retired();
  const other = await approveDevice(h, 'Laptop Safari');
  const { result } = await whilePurging(h, ['monitoring'], async () => {
    const revoked = await operate(h.hub, ['DELETE', `/devices/${h.desk.id}`], {
      token: other.token,
    });
    return revoked.status;
  });
  expect(result).toBe(200);
  expect(await records(h)).toEqual([
    expect.objectContaining({
      outcome: 'failed',
      reason:
        'The caller was revoked or lost its permission while the purge ran. Nothing was deleted.',
    }),
  ]);
  expect(await held(h)).toEqual(ALL);
});

test('a limit set for the System while its purge runs stops the purge', async () => {
  await using h = await retired();
  await whilePurging(h, ['monitoring'], () => ownLimit(h, 97));
  expect(await records(h)).toMatchObject([{ outcome: 'failed' }]);
  expect(await held(h)).toEqual(ALL);
});

test('a purge that fails in the middle rolls back whole and is recorded', async () => {
  await using h = await retired();
  const { result: pid } = await whilePurging(h, ['monitoring', 'transcripts'], async () => {
    const [row]: { pid: number }[] = await h.db.sql`
      SELECT pid FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    await h.db.sql`SELECT pg_cancel_backend(${row?.pid ?? null}::int)`;
    return row?.pid;
  });
  expect(pid).toBeNumber();
  expect(await records(h)).toMatchObject([
    {
      outcome: 'failed',
      reason: 'The purge failed, so nothing was deleted. The Hub’s log says why.',
    },
  ]);
  expect(h.errors).toHaveLength(1);
  expect(await held(h)).toEqual(ALL);
});

test('a purge that lost its Hub is recorded as failed, and one that still runs is left alone', async () => {
  await using h = await retired();
  const { result } = await whilePurging(h, ['monitoring'], async () => {
    const early = await settleLostPurges(h.db.sql);
    const [row]: { pid: number }[] = await h.db.sql`
      SELECT pid FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    await h.db.sql`SELECT pg_terminate_backend(${row?.pid ?? null}::int)`;
    return early;
  });
  expect(result).toBe(0);
  expect(await records(h)).toMatchObject([{ outcome: 'unknown' }]);

  expect(await settleLostPurges(h.db.sql)).toBe(1);
  expect(await records(h)).toMatchObject([
    {
      outcome: 'failed',
      reason: 'The purge stopped before it finished, so nothing was deleted.',
    },
  ]);
  expect(await held(h)).toEqual(ALL);
});

test('a Hub that stops ends its purge, which is recorded as failed', async () => {
  await using h = await retired();
  await whilePurging(h, ['monitoring'], () => h.hub.purges.stop());
  expect(await records(h)).toMatchObject([
    {
      outcome: 'failed',
      reason: 'The purge stopped before it finished, so nothing was deleted.',
    },
  ]);
  expect(await held(h)).toEqual(ALL);
});
