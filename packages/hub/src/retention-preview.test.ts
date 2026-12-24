import { expect, test } from 'bun:test';

import type { SQL } from 'bun';

import { CLI_ACTOR } from './change-records.ts';
import { LIMITS_AREA } from './limit-settings.ts';
import { recordListening } from './listening.ts';
import { previewRetention } from './retention-preview.ts';
import { RETENTION_AREA } from './retention-settings.ts';
import { pruneVitals } from './retention.ts';
import { changeSettings } from './stored-settings.ts';
import { NOW, push, refreshSessionInsight, report, startHub, timeline } from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';
import { plainRows } from './testing/postgres.ts';

const DAY = 86_400_000;
const DAY_S = 86_400;

// How many Systems the comparison with the prune arranges by chance.
const ARRANGEMENTS = 40;

const linkedSessions = async (sql: SQL) => {
  const rows: { session_id: string }[] = await sql`
    SELECT DISTINCT session_id FROM insight.session_stretches WHERE link = 'linked' ORDER BY 1
  `;
  return rows.map((row) => row.session_id);
};

const store = async (h: Hub, system: 'laptop-1' | 'server-1', times: number[]) => {
  const token = system === 'laptop-1' ? 'laptop-token' : 'server-token';
  expect((await push(h.hub, report(system, times), { token })).status).toBe(200);
};

test('counts rows before each cutoff and not those exactly at it, as the next prune then deletes', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  const [raw, rollup] = [NOW - 7 * DAY, NOW - 90 * DAY];
  await store(h, 'laptop-1', [rollup - DAY, rollup - 1, rollup, raw - DAY, raw - 1, raw, raw + 1]);
  await store(h, 'server-1', [raw - 60_000, raw, NOW]);
  const at = timeline(NOW);
  await at.addProcess(sql, {
    end: -7 * DAY_S + 30,
    pid: 100,
    readings: 'both',
    start: -7 * DAY_S - 30,
  });
  await at.addProcess(sql, {
    end: -90 * DAY_S + 600,
    pid: 200,
    readings: 'both',
    start: -90 * DAY_S - 600,
  });
  const windows = { rawVitalsDays: 7, rollupDays: 90 };

  const preview = await previewRetention(sql, { now: NOW, windows });
  const { pruned } = await pruneVitals(sql, { now: NOW, windows: () => windows });

  expect(preview).toMatchObject({
    problems: [],
    rawVitals: { cutoff: new Date(raw).toISOString(), days: 7, samples: 6, systems: 2 },
    reviewedAt: new Date(NOW).toISOString(),
    rollups: { cutoff: new Date(rollup).toISOString(), days: 90, systems: 1, vitals: 2 },
    shortens: true,
    version: 1,
  });
  const { rawVitals, rollups } = preview;
  expect(rawVitals.processReadings).toBeGreaterThan(0);
  expect(rollups.processes).toBeGreaterThan(0);
  expect(pruned).toEqual({
    diskRollups: rollups.disk,
    processRollups: rollups.processes,
    processSamples: rawVitals.processReadings,
    samples: rawVitals.samples,
    vitalsRollups: rollups.vitals,
  });
  const after = await previewRetention(sql, { now: NOW, windows });
  expect(after.rawVitals).toMatchObject({ processReadings: 0, samples: 0, systems: 0 });
  expect(after.rollups).toMatchObject({ disk: 0, processes: 0, systems: 0, vitals: 0 });
});

test('counts the Sessions whose link to their process goes, and no other', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await store(h, 'laptop-1', [NOW]);
  const { addProcess, addSession, addVitals } = timeline(NOW);
  const [old, mid] = [-100 * DAY_S, -20 * DAY_S];
  const seenAfter = (start: number, pid: number, cwd: string) =>
    addProcess(sql, { cwd, end: start + 1200, pid, readings: 'both', seenTo: start + 1200, start });
  // Rollups show the first one's process, and only raw readings the second's.
  await seenAfter(old, 100, '/work/a');
  await addSession(sql, { firstCwd: '/work/a', id: 'old', requests: [old + 10, old + 1000] });
  await seenAfter(mid, 200, '/work/b');
  await addSession(sql, { firstCwd: '/work/b', id: 'short', requests: [mid + 10, mid + 100] });
  await addSession(sql, { firstCwd: '/work/b', id: 'long', requests: [mid + 110, mid + 1000] });
  await seenAfter(-600, 300, '/work/c');
  await addSession(sql, { firstCwd: '/work/c', id: 'new', requests: [-500, -300] });
  // Its process's end was missed, and Vitals after it are what rules it out for the next.
  await addVitals(sql, 'laptop-1', old - 4000);
  await addProcess(sql, {
    cwd: '/work/d',
    end: old - 5000,
    endMissed: true,
    pid: 400,
    start: old - 6000,
  });
  await addProcess(sql, {
    cwd: '/work/d',
    end: old + 1000,
    pid: 500,
    readings: 'both',
    seenTo: old + 900,
    start: old,
  });
  await addSession(sql, { firstCwd: '/work/d', id: 'rival', requests: [old + 10, old + 950] });
  const before = await linkedSessions(sql);
  expect(before).toEqual(['long', 'new', 'old', 'rival', 'short']);
  const windows = { rawVitalsDays: 14, rollupDays: 90 };

  const totals = () =>
    plainRows(sql`
      SELECT session_id, requests::int, input_tokens::int, output_tokens::int, cost_usd
      FROM stored_session_totals ORDER BY session_id`);
  const spent = await totals();
  expect(spent).toHaveLength(5);

  const { sessions } = await previewRetention(sql, { now: NOW, windows });
  await pruneVitals(sql, { now: NOW, windows: () => windows });
  await refreshSessionInsight(sql);

  // What a Session did and cost does not come from Vitals.
  expect(await totals()).toEqual(spent);

  expect(await linkedSessions(sql)).toEqual(['long', 'new']);
  expect(sessions).toBe(3);
});

// Numbers from 0 up to 1, the same for one seed every time.
const numbers = (seed: number) => {
  let state = seed;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
};

// Requests linked to their process, by Session.
const linkedRequests = async (sql: SQL) => {
  const rows: { requests: number; session_id: string }[] = await sql`
    SELECT session_id, sum(requests)::int AS requests FROM insight.session_stretches
    WHERE link = 'linked' GROUP BY 1`;
  return new Map(rows.map((row) => [row.session_id, row.requests]));
};

test('counts exactly the Sessions that lose a link in the prune, over many arrangements', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  const { addProcess, addSession, addVitals } = timeline(NOW);
  const windows = { rawVitalsDays: 14, rollupDays: 90 };
  const addSystem = (name: string) => sql`INSERT INTO systems (name) VALUES (${name})`;
  const old = -100 * DAY_S;

  // A resumed Session whose later request is past its process's missed end.
  await addSystem('resumed');
  const at = { cwd: '/work/a', system: 'resumed' };
  await addProcess(sql, {
    ...at,
    end: old + 1000,
    endMissed: true,
    pid: 100,
    readings: 'both',
    seenTo: old + 900,
    start: old,
  });
  await addVitals(sql, 'resumed', old + 2000);
  await addSession(sql, {
    firstCwd: '/work/a',
    id: 'resumed',
    requests: [old + 10, old + 950, old + 9000],
    system: 'resumed',
  });
  // A recent Session that only an old average keeps an earlier process away from.
  await addSystem('recent');
  const recent = { cwd: '/work/a', system: 'recent' };
  await addProcess(sql, {
    ...recent,
    end: old + 600,
    endMissed: true,
    pid: 100,
    start: old,
  });
  await addVitals(sql, 'recent', -95 * DAY_S);
  await addProcess(sql, { ...recent, end: -DAY_S + 1200, pid: 200, start: -DAY_S });
  await addSession(sql, {
    firstCwd: '/work/a',
    id: 'recent',
    requests: [-DAY_S + 10, -DAY_S + 1000],
    system: 'recent',
  });
  // And others around both cutoffs, in every order that chance gives.
  for (let seed = 1; seed <= ARRANGEMENTS; seed += 1) {
    const system = `arranged-${String(seed)}`;
    const chance = numbers(seed * 7919);
    const between = (from: number, to: number) => Math.floor(from + chance() * (to - from));
    const cutoff = () => (chance() < 0.5 ? -14 * DAY_S : -90 * DAY_S);
    /* oxlint-disable no-await-in-loop -- one connection seeds one row at a time. */
    await addSystem(system);
    for (let pid = 100; pid < 106; pid += 1) {
      const start = cutoff() + between(-3000, 1500);
      const end = start + between(100, 2500);
      const endMissed = chance() < 0.4;
      await addProcess(sql, {
        cwd: chance() < 0.15 ? null : `/work/${String(between(0, 2))}`,
        end,
        endMissed,
        pid,
        readings: (['both', 'rollups', 'samples', 'both'] as const)[between(0, 4)] ?? 'both',
        seenTo: endMissed ? end : end - between(0, 20),
        start,
        system,
      });
    }
    for (let n = 0; n < 5; n += 1) {
      await addVitals(sql, system, cutoff() + between(-6000, 4000));
    }
    for (let n = 0; n < 6; n += 1) {
      const from = cutoff() + between(-3000, 3000);
      const requests = Array.from({ length: between(1, 5) }, () => from + between(0, 1500));
      await addSession(sql, {
        firstCwd: `/work/${String(between(0, 2))}`,
        id: `${system}-${String(n)}`,
        requests: requests.toSorted((a, b) => a - b),
        system,
      });
    }
    /* oxlint-enable no-await-in-loop */
  }
  const before = await linkedRequests(sql);

  const { sessions } = await previewRetention(sql, { now: NOW, windows });
  await pruneVitals(sql, { now: NOW, windows: () => windows });
  await refreshSessionInsight(sql, { budgetMs: Number.POSITIVE_INFINITY });

  const after = await linkedRequests(sql);
  const lost = [...before].flatMap(([id, requests]) =>
    (after.get(id) ?? 0) < requests ? [id] : [],
  );
  expect(lost).toContainValues(['recent', 'resumed']);
  expect(sessions).toBe(lost.length);
}, 20_000);

test('a window left out keeps its stored value, and a problem names the System and the limit', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql.begin((tx) =>
    changeSettings(tx, RETENTION_AREA, {
      actor: CLI_ACTOR,
      edits: [{ field: 'rollupDays', system: null, value: 730 }],
      now: NOW,
      operation: 'change_retention',
      section: undefined,
    }),
  );
  await sql.begin((tx) =>
    changeSettings(tx, LIMITS_AREA, {
      actor: CLI_ACTOR,
      edits: [{ field: 'cpu.warningWindowMinutes', system: 'server-1', value: 4 * 1440 }],
      now: NOW,
      operation: 'change_condition_limits',
      section: undefined,
    }),
  );

  const preview = await previewRetention(sql, { now: NOW, windows: { rawVitalsDays: 3 } });

  expect(preview).toMatchObject({ rollups: { days: 730 }, shortens: true, version: 2 });
  expect(preview.problems).toEqual([
    {
      kind: 'window',
      leastDays: 5,
      limit: 'cpu.warningWindowMinutes',
      minutes: 5760,
      system: 'server-1',
    },
  ]);
  const outside = await previewRetention(sql, { now: NOW, windows: { rawVitalsDays: 91 } });
  expect(outside).toMatchObject({
    problems: [{ field: 'rawVitalsDays', kind: 'value' }],
    shortens: false,
  });
});

test('says when the next prune is due only while a Hub listens', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  const due = async (now: number) =>
    (await previewRetention(sql, { now, windows: {} })).nextPruneBy;
  expect(await due(NOW)).toBeNull();
  const HOUR = 3_600_000;
  const runs = { budget_ms: 30_000, finished_at: NOW - 60_000, interval_ms: HOUR };
  await sql`
    INSERT INTO hub_status (version, started_at, delivery_configured, last_runs)
    VALUES ('test', ${new Date(NOW - HOUR)}, false,
      ${JSON.stringify({ prune: { ...runs, started_at: NOW - 61_000 } })}::text::jsonb)`;
  await recordListening(sql, NOW);
  expect(await due(NOW)).toBe(new Date(NOW - 60_000 + HOUR).toISOString());

  await sql`UPDATE hub_status SET last_runs = ${JSON.stringify({
    prune: { ...runs, started_at: NOW - 1000 },
  })}::text::jsonb`;
  expect(await due(NOW)).toBe(new Date(NOW - 1000 + 30_000 + HOUR).toISOString());
  expect(await due(NOW + 10 * 60_000)).toBeNull();
});
