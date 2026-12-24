import { expect, test } from 'bun:test';

import type { PurgeScope } from '@heimdall/schema';
import type { SQL } from 'bun';

import { holdsAny, isReviewed, previewPurge, reviewOf } from './purge-preview.ts';
import {
  BUNDLED_PRICES,
  NOW,
  purgeSystem,
  push,
  redeem,
  issue,
  report,
  startHub,
  storeReport,
  syncPrices,
  timeline,
  unpair,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';
import { plainRows } from './testing/postgres.ts';
import { deleteTranscripts } from './transcripts.ts';

const SYSTEM = 'laptop-1';
const LINKED = '/trees/feature';
const MAIN = '/work/project';
const { addProcess, addSession } = timeline(NOW);

const marks = { monitoring: '7', settings: null, transcripts: '2 10 1' };

test('a review stands while what its scope holds is the same, and says nothing of the rest', () => {
  const review = reviewOf(marks);
  const both: PurgeScope[] = ['monitoring', 'transcripts'];
  expect(isReviewed(marks, { review, scope: both })).toBe(true);
  const uploaded = { ...marks, transcripts: '3 12 1' };
  expect(isReviewed(uploaded, { review, scope: ['monitoring'] })).toBe(true);
  expect(isReviewed(uploaded, { review, scope: both })).toBe(false);
  const limited = { ...marks, settings: 'conditions disk.alert 9' };
  expect(isReviewed(limited, { review, scope: ['monitoring'] })).toBe(false);
  expect(isReviewed(limited, { review, scope: ['transcripts'] })).toBe(true);
  expect(isReviewed(marks, { review: '', scope: ['transcripts'] })).toBe(false);
});

test('settings alone are monitoring history to purge, and transcripts are not', () => {
  const only = { monitoring: null, settings: 'x', transcripts: null };
  expect(holdsAny(only, ['monitoring'])).toBe(true);
  expect(holdsAny(only, ['transcripts'])).toBe(false);
  expect(holdsAny({ ...marks, monitoring: null }, ['monitoring'])).toBe(false);
});

// A Hub where laptop-1 and server-1 each hold a day of Vitals, a Harness process in a
// linked worktree, and a priced Session and an unpriced one there. laptop-1 is unpaired.
const archive = async () => {
  const h = await startHub();
  const { sql } = h.db;
  await syncPrices(sql, { bundled: BUNDLED_PRICES, configured: [] });
  const bytes = 700;
  for (const [index, system] of [SYSTEM, 'server-1'].entries()) {
    const token = system === SYSTEM ? 'laptop-token' : 'server-token';
    /* oxlint-disable no-await-in-loop -- two Systems. */
    const sent = await push(h.hub, report(system, [NOW - 86_400_000, NOW - 15_000, NOW]), {
      token,
    });
    expect(sent.status).toBe(200);
    await addProcess(sql, {
      cwd: LINKED,
      end: 300,
      pid: 100 + index,
      readings: 'both',
      repository: MAIN,
      start: 0,
      system,
    });
    await addSession(sql, {
      firstCwd: LINKED,
      id: `${system}-priced`,
      inputTokens: 1_000_000,
      requests: [3, 200],
      system,
    });
    await addSession(sql, {
      firstCwd: LINKED,
      id: `${system}-unpriced`,
      model: 'unheard-of',
      requests: [210],
      system,
    });
    await sql`
      INSERT INTO job_runs (system, job, started_at, finished_at, exit_status, sent_at, received_at)
      VALUES (${system}, 'backup', ${new Date(NOW)}, ${new Date(NOW)}, 0, now(), now())`;
    /* oxlint-enable no-await-in-loop */
  }
  await sql`UPDATE transcript_generations SET stored_bytes = ${bytes}, held = 900`;
  await sql`
    INSERT INTO scale_daily (day, statistic, observed_at, value, quality)
    VALUES ('2026-10-01', 'archive_requests', now(), 7, 'complete')`;
  await unpair(sql, SYSTEM);
  return h;
};

test('a review is of one System, although one transaction wrote them all, as a restore does', async () => {
  await using h = await archive();
  const { sql } = h.db;
  await sql`UPDATE systems SET last_seen_at = last_seen_at`;
  await sql`
    INSERT INTO hub_settings (area, system, field, value, origin, set_at)
    SELECT 'conditions', system, 'disk.alert', '95', 'imported', now()
    FROM unnest(ARRAY['gone-1', 'gone-2']) system`;
  const monitoring = await Promise.all(
    [SYSTEM, 'server-1', 'gone-1', 'gone-2'].map(async (system) => {
      const { review } = await previewPurge(sql, { now: NOW, system });
      return review.split('.')[0];
    }),
  );
  expect(new Set(monitoring).size).toBe(4);
});

// What is stored of the System, counted from the rows themselves.
const counted = async (sql: SQL) => {
  const [row]: Record<string, number>[] = await sql`
    SELECT (SELECT count(*)::int FROM vitals_samples WHERE system = ${SYSTEM}) AS samples,
      (SELECT count(*)::int FROM vitals_rollups WHERE system = ${SYSTEM}) AS vitals,
      (SELECT count(*)::int FROM disk_rollups WHERE system = ${SYSTEM}) AS disk,
      (SELECT count(*)::int FROM harness_process_samples s JOIN harness_processes p
        ON p.id = s.process WHERE p.system = ${SYSTEM}) AS readings,
      (SELECT count(*)::int FROM harness_process_rollups s JOIN harness_processes p
        ON p.id = s.process WHERE p.system = ${SYSTEM}) AS processes,
      (SELECT count(*)::int FROM job_runs WHERE system = ${SYSTEM}) AS runs,
      (SELECT count(*)::int FROM transcript_generations WHERE system = ${SYSTEM}) AS files,
      (SELECT coalesce(sum(stored_bytes), 0)::int FROM transcript_generations
        WHERE system = ${SYSTEM}) AS bytes`;
  return row;
};

// Every Session, with its project's repository and its cost, and the capacity history.
const facts = async (h: Hub) => ({
  capacity: await plainRows(h.db.sql<object[]>`SELECT * FROM scale_daily`),
  sessions: await plainRows(
    h.db.sql<Record<string, number | string | null>[]>`
      SELECT s.session_id, s.repository, t.priced_cost_usd::float8 AS cost, t.unpriced_requests
      FROM insight.sessions s JOIN insight.session_totals t
        USING (harness, system, source, session_id) ORDER BY 1`,
  ),
});

const previewed = (h: Hub) => previewPurge(h.db.sql, { now: NOW, system: SYSTEM });

test('a monitoring purge deletes what the preview counts and keeps Sessions, costs, and projects', async () => {
  await using h = await archive();
  const before = await facts(h);
  const rows = await counted(h.db.sql);
  const preview = await previewed(h);

  expect(preview).toMatchObject({
    monitoring: {
      from: new Date(NOW - 86_400_000).toISOString(),
      harnessProcesses: 1,
      jobRuns: 1,
      rawVitals: { processReadings: rows?.readings, samples: rows?.samples },
      rollups: { disk: rows?.disk, processes: rows?.processes, vitals: rows?.vitals },
      settings: [],
      to: new Date(NOW).toISOString(),
    },
    refusal: null,
    transcripts: { bytes: 1400, files: 2, sessions: 2, unpricedRequests: 1 },
  });
  expect(rows?.samples).toBe(3);
  expect(rows?.processes).toBeGreaterThan(0);
  expect(preview.transcripts?.costUsd).toBeGreaterThan(0);
  expect(before.sessions).toContainEqual({
    cost: preview.transcripts?.costUsd ?? null,
    repository: MAIN,
    session_id: 'laptop-1-priced',
    unpriced_requests: '0',
  });

  expect((await purgeSystem(h.db.sql, { system: SYSTEM, transcripts: false })).kind).toBe('purged');

  expect(await facts(h)).toEqual(before);
  expect(await counted(h.db.sql)).toEqual({
    bytes: 1400,
    disk: 0,
    files: 2,
    processes: 0,
    readings: 0,
    runs: 0,
    samples: 0,
    vitals: 0,
  });
  const after = await previewed(h);
  expect(after).toMatchObject({ monitoring: null, transcripts: preview.transcripts });
});

test('a later purge of the transcripts, or one of both, takes the Sessions and leaves every other System its own', async () => {
  for (const later of [true, false]) {
    // oxlint-disable-next-line no-await-in-loop -- one database at a time.
    await using h = await archive();
    // oxlint-disable-next-line no-await-in-loop -- one database at a time.
    const before = await facts(h);
    if (later) {
      // oxlint-disable-next-line no-await-in-loop -- one database at a time.
      await purgeSystem(h.db.sql, { system: SYSTEM, transcripts: false });
    }
    // oxlint-disable-next-line no-await-in-loop -- one database at a time.
    await purgeSystem(h.db.sql, { system: SYSTEM, transcripts: true });

    // oxlint-disable-next-line no-await-in-loop -- one database at a time.
    const after = await facts(h);
    expect(after.capacity).toEqual(before.capacity);
    expect(after.sessions).toEqual(
      before.sessions.filter(({ session_id: id }) => String(id).startsWith('server-1')),
    );
    // oxlint-disable-next-line no-await-in-loop -- one database at a time.
    expect(await previewed(h)).toMatchObject({ monitoring: null, transcripts: null });
    // oxlint-disable-next-line no-await-in-loop -- one database at a time.
    expect(await h.db.sql`SELECT 1 FROM kept_repositories`).toHaveLength(0);
  }
});

const repositoryOf = async (h: Hub, id: string) => {
  const [row]: { repository: string | null }[] = await h.db
    .sql`SELECT repository FROM insight.sessions WHERE session_id = ${id}`;
  return row?.repository;
};

test('a System paired again under the name goes by its new processes first', async () => {
  await using h = await archive();
  await purgeSystem(h.db.sql, { system: SYSTEM, transcripts: false });
  await redeem(h.hub, { code: await issue(h, SYSTEM) });
  await storeReport(h.db.sql, {
    onWarn: () => {},
    receivedAt: NOW,
    report: report(SYSTEM, [NOW]),
    token: 'new',
  });
  expect(await repositoryOf(h, 'laptop-1-priced')).toBe(MAIN);
  await addProcess(h.db.sql, {
    cwd: LINKED,
    end: 600,
    pid: 7,
    repository: '/work/new',
    start: 400,
  });
  expect(await repositoryOf(h, 'laptop-1-priced')).toBe('/work/new');

  // Purged once more, the newer answer is the one kept.
  await unpair(h.db.sql, SYSTEM);
  await purgeSystem(h.db.sql, { system: SYSTEM, transcripts: false });
  expect(await repositoryOf(h, 'laptop-1-priced')).toBe('/work/new');
});

test('kept repositories go once the last transcript of their System is deleted', async () => {
  await using h = await archive();
  await purgeSystem(h.db.sql, { system: SYSTEM, transcripts: false });
  await deleteTranscripts(h.db.sql, { now: NOW, system: 'server-1' });
  expect(await h.db.sql`SELECT 1 FROM kept_repositories`).toHaveLength(1);
  await deleteTranscripts(h.db.sql, { now: NOW, system: SYSTEM });
  expect(await h.db.sql`SELECT 1 FROM kept_repositories`).toHaveLength(0);
});
