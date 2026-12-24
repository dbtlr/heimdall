import { expect, test } from 'bun:test';

import {
  DocumentAppliedSchema,
  RetentionChangedSchema,
  RetentionPreviewSchema,
} from '@heimdall/schema';

import { recordListening } from './listening.ts';
import { MIGRATION_LOCK } from './migrations.ts';
import { prunePass } from './prune-pass.ts';
import { readSettingsVersion } from './stored-settings.ts';
import {
  answerOf,
  approveDevice,
  createClient,
  failure,
  lockWaits,
  NOW,
  operate,
  push,
  refusalOf,
  report,
  startHub,
  testRetention,
  whileLocked,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';
import { plainRows } from './testing/postgres.ts';

const DAY = 86_400_000;
const MINUTE = 60_000;

const startedHub = async () => {
  const h = await startHub();
  await h.db.sql`
    INSERT INTO hub_status (version, started_at, delivery_configured, last_runs)
    VALUES ('test', ${new Date(NOW)}, false, '{}')`;
  await h.limits.start();
  await h.retention.start();
  const desk = await approveDevice(h, 'Desk Firefox');
  return { ...h, desk, [Symbol.asyncDispose]: () => h[Symbol.asyncDispose]() };
};
type Started = Hub & { desk: { id: string; name: string; token: string } };

const clientOf = async (h: Started, grants: string[]) => {
  const created = await createClient(h, h.desk, 'fleet-1');
  await operate(h.hub, ['PUT', `/clients/${created.id}/grants`], {
    body: { grants },
    token: h.desk.token,
  });
  return created;
};

const keep = (h: Hub, token: string | undefined, body: Record<string, unknown>) =>
  operate(h.hub, ['PUT', '/retention'], {
    body,
    ...(token === undefined ? {} : { token }),
  });

const raw = (value: number | null) => ({ field: 'rawVitalsDays', value });
const rollup = (value: number | null) => ({ field: 'rollupDays', value });
const reviewed = (ago = 0) => new Date(NOW - ago).toISOString();

const limit = (h: Hub, token: string, version: number, days: number, system: string | null) =>
  operate(h.hub, ['PUT', '/condition-limits'], {
    body: {
      edits: [{ field: 'cpu.warningWindowMinutes', system, value: days * 1440 }],
      version,
    },
    token,
  });

const apply = (h: Hub, token: string, document: unknown) =>
  operate(h.hub, ['PUT', '/configuration-document'], { body: document, token });

const samples = async (h: Hub) => {
  const rows: { t: Date }[] = await h.db.sql`SELECT t FROM vitals_samples ORDER BY t`;
  return rows.map((row) => row.t.getTime());
};

// Runs the Hub's prune until it is done, and answers how many runs that took.
const prune = async (
  h: Hub,
  { retention = h.retention, ...rest }: Partial<Parameters<typeof prunePass>[0]> = {},
) => {
  let runs = 0;
  await prunePass({
    now: () => h.clock.now,
    retention,
    signal: new AbortController().signal,
    sql: h.db.sql,
    status: {
      pass: async (_name, task) => {
        runs += 1;
        await task();
      },
    },
    ...rest,
  }).run();
  return runs;
};

test('a reviewed shortening is active before its answer, and only the next prune deletes', async () => {
  await using h = await startedHub();
  const cutoff = NOW - 7 * DAY;
  const times = [cutoff - DAY, cutoff - 1, cutoff, NOW];
  await push(h.hub, report('laptop-1', times), { token: 'laptop-token' });

  const seen = await answerOf(operate(h.hub, ['GET', '/retention-preview?rawVitalsDays=7']));
  expect(seen.status).toBe(200);
  const preview = RetentionPreviewSchema.parse(seen.body);
  expect(preview).toMatchObject({ rawVitals: { samples: 2 }, shortens: true, version: 1 });
  const { body, status } = await answerOf(
    keep(h, h.desk.token, {
      edits: [raw(7)],
      reviewedAt: preview.reviewedAt,
      version: preview.version,
    }),
  );

  expect(status).toBe(200);
  const answer = RetentionChangedSchema.parse(body);
  expect(answer.retention).toEqual({ active: true, problem: null, version: 2 });
  expect(answer.change).toMatchObject({
    actor: { kind: 'device', name: 'Desk Firefox' },
    detail: {
      edits: [{ field: 'rawVitalsDays', previous: null, system: null, value: 7 }],
      shortened: ['rawVitalsDays'],
      version: 2,
    },
    operation: 'change_retention',
    target: { kind: 'hub_settings', name: 'retention windows' },
  });
  expect(h.retention.current()).toEqual({ rawVitalsDays: 7, rollupDays: 365 });
  expect(await samples(h)).toEqual(times);

  expect(await prune(h)).toBe(1);
  expect(await samples(h)).toEqual([cutoff, NOW]);
});

test('restoring the longer window before the prune keeps the data, and lengthening needs no review', async () => {
  await using h = await startedHub();
  const times = [NOW - 10 * DAY, NOW];
  await push(h.hub, report('laptop-1', times), { token: 'laptop-token' });
  await answerOf(keep(h, h.desk.token, { edits: [raw(7)], reviewedAt: reviewed(), version: 1 }));

  const restored = await answerOf(keep(h, h.desk.token, { edits: [raw(null)], version: 2 }));

  expect(restored.body).toMatchObject({ change: { detail: { shortened: [] } } });
  await prune(h);
  expect(await samples(h)).toEqual(times);
});

test('a shortening without a preview, or with one too old or from the future, changes nothing', async () => {
  await using h = await startedHub();
  const { token } = h.desk;
  const send = (reviewedAt?: string) =>
    refusalOf(keep(h, token, { edits: [raw(7)], reviewedAt, version: 1 }));
  for (const at of [undefined, reviewed(10 * MINUTE + 1), reviewed(-1)]) {
    // oxlint-disable-next-line no-await-in-loop -- one refusal after another.
    expect(await send(at)).toEqual([409, 'review_required']);
  }
  expect(h.retention.current().rawVitalsDays).toBe(14);
  const inTime = await answerOf(
    keep(h, token, { edits: [raw(7)], reviewedAt: reviewed(10 * MINUTE), version: 1 }),
  );
  expect(inTime.status).toBe(200);
});

test('a preview made stale by any change is refused with the version stored now', async () => {
  await using h = await startedHub();
  const { token } = h.desk;
  await answerOf(keep(h, token, { edits: [rollup(730)], version: 1 }));

  const stale = await answerOf(
    keep(h, token, { edits: [raw(7)], reviewedAt: reviewed(), version: 1 }),
  );

  expect([stale.status, stale.body.code, stale.body.storedVersion]).toEqual([
    409,
    'stale_version',
    2,
  ]);
  expect(h.retention.current()).toEqual({ rawVitalsDays: 14, rollupDays: 730 });
});

test('a client lengthens with its grant, and shortens by no route without the one for that', async () => {
  await using h = await startedHub();
  const client = await clientOf(h, ['silence', 'configuration_document']);
  const longer = { edits: [raw(30)], version: 1 };
  expect(await refusalOf(keep(h, undefined, longer))).toEqual([401, 'unauthorized']);
  expect(await refusalOf(keep(h, client.token, longer))).toEqual([403, 'forbidden']);

  await operate(h.hub, ['PUT', `/clients/${client.id}/grants`], {
    body: { grants: ['retention', 'configuration_document'] },
    token: h.desk.token,
  });
  expect((await answerOf(keep(h, client.token, longer))).status).toBe(200);

  const reviewedAt = reviewed();
  for (const edits of [[raw(20)], [raw(null)], [raw(20), rollup(730)]]) {
    // oxlint-disable-next-line no-await-in-loop -- one refusal after another.
    expect(await refusalOf(keep(h, client.token, { edits, reviewedAt, version: 2 }))).toEqual([
      403,
      'forbidden',
    ]);
  }
  for (const part of ['initial', 'managed']) {
    const document = {
      [part]: { conditions: { disk: { alert: 95 } }, retention: { rollupDays: 90 } },
    };
    // oxlint-disable-next-line no-await-in-loop -- as above.
    expect(await refusalOf(apply(h, client.token, document))).toEqual([403, 'forbidden']);
  }
  expect(h.retention.current()).toEqual({ rawVitalsDays: 30, rollupDays: 365 });
  expect(h.limits.current().disk.alert).toBe(90);
  const [refused]: { reason: string }[] = await h.db.sql`
    SELECT reason FROM change_records
    WHERE operation = 'change_retention' AND outcome = 'refused'`;
  expect(refused?.reason).toContain('cannot shorten a retention window');
});

test('a document that lengthens and locks applies, and the same one again changes nothing', async () => {
  await using h = await startedHub();
  const client = await clientOf(h, ['configuration_document']);
  const document = { managed: { retention: { rawVitalsDays: 21 } } };

  const first = DocumentAppliedSchema.parse(
    (await answerOf(apply(h, client.token, document))).body,
  );
  expect(first.retention).toMatchObject({
    active: true,
    settings: [{ changed: true, field: 'rawVitalsDays', manager: 'fleet-1', value: 21 }],
    version: 2,
  });
  const again = DocumentAppliedSchema.parse(
    (await answerOf(apply(h, client.token, document))).body,
  );
  expect(again).toMatchObject({ change: null, retention: { version: 2 } });

  const { token } = h.desk;
  expect(await refusalOf(keep(h, token, { edits: [raw(30)], version: 2 }))).toEqual([
    409,
    'locked',
  ]);
  const released = await answerOf(
    operate(h.hub, ['POST', '/setting-releases'], {
      body: { area: 'retention', field: 'rawVitalsDays', system: null, version: 2 },
      token,
    }),
  );
  expect(released.body).toMatchObject({ retention: { active: true, version: 3 } });
  expect((await answerOf(keep(h, token, { edits: [raw(30)], version: 3 }))).status).toBe(200);
});

test('neither side can break the rule between retention and a limit, by any route', async () => {
  await using h = await startedHub();
  const { token } = h.desk;
  expect((await answerOf(limit(h, token, 1, 4, 'server-1'))).status).toBe(200);

  const tooShort = await answerOf(
    keep(h, token, { edits: [raw(4)], reviewedAt: reviewed(), version: 1 }),
  );
  const problem = {
    kind: 'window',
    leastDays: 5,
    limit: 'cpu.warningWindowMinutes',
    minutes: 4 * 1440,
    system: 'server-1',
  };
  expect([tooShort.status, tooShort.body.code]).toEqual([400, 'invalid_settings']);
  expect(tooShort.body.problems).toEqual([problem]);
  expect(tooShort.body.error).toBe(
    'cpu.warningWindowMinutes for server-1 needs raw Vitals kept for 5 days or more.',
  );
  const five = await answerOf(
    keep(h, token, { edits: [raw(5)], reviewedAt: reviewed(), version: 1 }),
  );
  expect(five.status).toBe(200);

  const tooLong = await answerOf(limit(h, token, 2, 6, null));
  expect(tooLong.body).toMatchObject({
    code: 'invalid_settings',
    problems: [{ kind: 'window', leastDays: 7, system: null }],
  });
  const client = await clientOf(h, ['configuration_document']);
  const windows = { cpu: { warningWindowMinutes: 6 * 1440 } };
  expect(await refusalOf(apply(h, client.token, { managed: { conditions: windows } }))).toEqual([
    400,
    'invalid_settings',
  ]);
  // One document that brings both sides holds together as a whole.
  const both = await answerOf(
    apply(h, client.token, {
      managed: { conditions: windows, retention: { rawVitalsDays: 7 } },
    }),
  );
  expect(both.status).toBe(200);
});

test('a change to one area waits for one under way in the other, so together they cannot break the rule', async () => {
  await using h = await startedHub();
  const { token } = h.desk;
  const holder = await h.db.sql.reserve();
  await holder`BEGIN`;
  await holder`SELECT 1 FROM hub_settings_areas WHERE area = 'conditions' FOR UPDATE`;
  const shortened = answerOf(
    keep(h, token, { edits: [raw(4)], reviewedAt: reviewed(), version: 1 }),
  );
  await lockWaits(h.db.sql, 1);
  await holder`
    INSERT INTO hub_settings (area, system, field, value, origin, set_at)
    VALUES ('conditions', '', 'cpu.warningWindowMinutes', '7200', 'imported', now())`;
  await holder`COMMIT`;
  await holder.release();
  expect((await shortened).body).toMatchObject({ code: 'invalid_settings' });
});

test('a restart keeps the stored windows, and a Hub that can load none prunes no Vitals', async () => {
  await using h = await startedHub();
  await answerOf(keep(h, h.desk.token, { edits: [raw(30)], version: 1 }));
  const old = NOW - 20 * DAY;
  await push(h.hub, report('laptop-1', [old, NOW]), { token: 'laptop-token' });
  await prune(h);
  expect(await samples(h)).toEqual([old, NOW]);

  const restarted = testRetention(h.db.sql, { startedAt: NOW + 1 });
  await restarted.start();
  expect(restarted.current()).toEqual({ rawVitalsDays: 30, rollupDays: 365 });

  await h.db.sql`UPDATE hub_settings SET value = '"soon"' WHERE area = 'retention'`;
  const broken = testRetention(h.db.sql, { startedAt: NOW + 2 });
  await broken.start();
  h.clock.now = NOW + 40 * DAY;
  expect(String(await failure(prune(h, { retention: broken })))).toContain('No Vitals were pruned');
  expect(await samples(h)).toEqual([old, NOW]);
});

test('a prune that cannot tell it has the newest stored windows deletes no Vitals', async () => {
  await using h = await startedHub();
  const { sql } = h.db;
  const { token } = h.desk;
  const times = [NOW - 20 * DAY, NOW];
  await push(h.hub, report('laptop-1', times), { token: 'laptop-token' });
  await answerOf(keep(h, token, { edits: [raw(60)], version: 1 }));
  await answerOf(keep(h, token, { edits: [raw(7)], reviewedAt: reviewed(), version: 2 }));
  // The longer window is back, and the Hub cannot read it: first for a lock, then at all.
  await sql`UPDATE hub_settings SET value = '60' WHERE area = 'retention'`;
  await sql`UPDATE hub_settings_areas SET version = 4 WHERE area = 'retention'`;

  const failed = await whileLocked(
    h,
    MIGRATION_LOCK,
    () => failure(prune(h)),
    () => Bun.sleep(2500),
  );
  expect(String(failed)).toContain('No Vitals were pruned');
  expect(await samples(h)).toEqual(times);

  await sql`UPDATE hub_settings SET value = '"soon"' WHERE area = 'retention'`;
  expect(String(await failure(prune(h)))).toContain('No Vitals were pruned');
  expect(await samples(h)).toEqual(times);

  await sql`UPDATE hub_settings SET value = '60' WHERE area = 'retention'`;
  await sql`UPDATE hub_settings_areas SET version = 5 WHERE area = 'retention'`;
  await prune(h);
  expect(await samples(h)).toEqual(times);
});

test('an older Hub leaves the stored windows as they are, and a newer one takes them up again', async () => {
  await using h = await startedHub();
  await answerOf(keep(h, h.desk.token, { edits: [raw(30)], version: 1 }));
  const stored = () => plainRows(h.db.sql`SELECT * FROM hub_settings WHERE area = 'retention'`);
  const before = await stored();

  // What a Hub from before these windows records as it starts.
  const older = { jobRunDays: 90, rawVitalsDays: 14, rollupDays: 365, serviceStopDays: 90 };
  await h.db.sql`UPDATE hub_status SET started_at = ${new Date(NOW + 1)},
    settings = ${JSON.stringify({ retention: older })}::text::jsonb`;
  expect(await stored()).toEqual(before);
  expect(await readSettingsVersion(h.db.sql, 'retention')).toMatchObject({ version: 2 });

  const upgraded = testRetention(h.db.sql, { startedAt: NOW + 2 });
  await upgraded.start();
  expect(upgraded.current().rawVitalsDays).toBe(30);
});

test('a prune that is out of time goes on at once until its backlog is gone', async () => {
  await using h = await startedHub();
  const cutoff = NOW - 14 * DAY;
  await push(h.hub, report('laptop-1', [cutoff - 1, cutoff]), { token: 'laptop-token' });
  const cut = new AbortController();
  let runs = 0;
  // Read once a run, so the third run is the last.
  const now = () => {
    runs += 1;
    if (runs === 3) {
      cut.abort();
    }
    return NOW;
  };
  expect(await prune(h, { budgetMs: 0, now, signal: cut.signal })).toBe(3);
  await prune(h);
  expect(await samples(h)).toEqual([cutoff]);
});

test('a preview takes whole days only, and says when the prune is due', async () => {
  await using h = await startedHub();
  for (const query of ['?rawVitalsDays=x', '?rawVitalsDays=0', '?days=7', '?rollupDays=1.5']) {
    // oxlint-disable-next-line no-await-in-loop -- one refusal after another.
    expect(await refusalOf(operate(h.hub, ['GET', `/retention-preview${query}`]))).toEqual([
      400,
      'invalid_request',
    ]);
  }
  await recordListening(h.db.sql, NOW);
  await h.db.sql`UPDATE hub_status SET last_runs = ${JSON.stringify({
    prune: { budget_ms: 1, finished_at: NOW, interval_ms: 60 * MINUTE, started_at: NOW - 1 },
  })}::text::jsonb`;
  const { body } = await answerOf(operate(h.hub, ['GET', '/retention-preview']));
  expect(body).toMatchObject({
    nextPruneBy: new Date(NOW + 60 * MINUTE).toISOString(),
    shortens: false,
  });
});

test('a shortened window leaves every other history as it was', async () => {
  await using h = await startedHub();
  const { sql } = h.db;
  const old = new Date(NOW - 80 * DAY);
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });
  await sql`
    INSERT INTO service_stops (system, service, stopped_at, ongoing, restarts, sent_at, received_at)
    VALUES ('laptop-1', 'web', ${old}, false, 0, ${old}, ${old})`;
  await sql`
    INSERT INTO job_runs (system, job, started_at, finished_at, exit_status, sent_at, received_at)
    VALUES ('laptop-1', 'backup', ${old}, ${old}, 0, ${old}, ${old})`;
  await sql`
    INSERT INTO conditions (system, kind, subject, level, raised_at, raised_reason, latest_at,
      latest_reason, cleared_at)
    VALUES ('laptop-1', 'high_cpu', '', 'note', ${old}, 'Busy.', ${old}, 'Busy.', ${old})`;
  await sql`
    INSERT INTO transcript_generations (id, system, source, path, opened_at, last_upload_at)
    VALUES (1, 'laptop-1', 'claude-code', 's.jsonl', ${old}, ${old})`;
  await sql`
    INSERT INTO scale_daily (day, statistic, observed_at, value, quality)
    VALUES (${old}, 'sessions', ${old}, 5, 'complete')`;
  const counts = async () => {
    const [row]: Record<string, number>[] = await sql`
      SELECT (SELECT count(*)::int FROM scale_daily) AS capacity,
        (SELECT count(*)::int FROM service_stops) AS stops,
        (SELECT count(*)::int FROM job_runs) AS runs,
        (SELECT count(*)::int FROM conditions) AS conditions,
        (SELECT count(*)::int FROM transcript_generations) AS transcripts`;
    return row;
  };
  await answerOf(
    keep(h, h.desk.token, {
      edits: [raw(2), rollup(90)],
      reviewedAt: reviewed(),
      version: 1,
    }),
  );

  await prune(h);

  expect(await counts()).toEqual({
    capacity: 1,
    conditions: 1,
    runs: 1,
    stops: 1,
    transcripts: 1,
  });
});
