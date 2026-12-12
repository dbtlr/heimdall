import { beforeAll, expect, test } from 'bun:test';

import type { SQL } from 'bun';

import { migratedDatabase, startTestServer } from './testing/postgres.ts';
import { CWD, timeline } from './testing/timeline.ts';

// A test run on its own would otherwise pay for `initdb` within its timeout.
beforeAll(startTestServer, 60_000);

// Times are seconds after T0, so a fixture reads as a timeline.
const T0 = Date.parse('2026-10-01T12:00:00Z');
const { addProcess, addSession, addVitals, at } = timeline(T0);

type Db = { sql: SQL } & AsyncDisposable;

// A migrated database with two Systems.
const database = async (): Promise<Db> => {
  const db = await migratedDatabase();
  await db.sql`
    INSERT INTO systems (name, last_seen_at) VALUES ('laptop-1', now()), ('server-1', now())
  `;
  return db;
};

// Each stretch as one line: Session, its first and last request in seconds,
// its link, the linked process's pid or '-', and how many processes may have
// run it.
const stretches = async (sql: SQL): Promise<string[]> => {
  const rows: {
    candidates: number;
    ended: number;
    link: string;
    pid: number | null;
    session_id: string;
    started: number;
  }[] = await sql`
    SELECT session_id, link, pid, candidates::integer,
           extract(epoch FROM started_at - ${at(0)}::timestamptz)::float8 AS started,
           extract(epoch FROM ended_at - ${at(0)}::timestamptz)::float8 AS ended
    FROM insight.session_stretches ORDER BY system, session_id, started_at
  `;
  return rows.map(
    (row) =>
      `${row.session_id} ${String(row.started)}-${String(row.ended)} ${row.link} ${row.pid === null ? '-' : String(row.pid)} ${String(row.candidates)}`,
  );
};

test('links sequential and resumed Sessions to their processes with request links and per-stretch request counts', async () => {
  await using db = await database();
  await addProcess(db.sql, { end: 600, pid: 100, start: 0 });
  await addProcess(db.sql, { end: 2000, pid: 200, start: 1000 });
  await addSession(db.sql, { id: 's1', requests: [10, 100, 290, 1010, 1500] });
  await addSession(db.sql, { id: 's2', requests: [320, 590] });

  expect(await stretches(db.sql)).toEqual([
    's1 10-290 linked 100 1',
    's1 1010-1500 linked 200 1',
    's2 320-590 linked 100 1',
  ]);
  expect(
    await db.sql`SELECT request_id, pid FROM insight.request_links WHERE session_id = 's1' ORDER BY at`,
  ).toEqual([
    { pid: 100, request_id: 's1-0' },
    { pid: 100, request_id: 's1-1' },
    { pid: 100, request_id: 's1-2' },
    { pid: 200, request_id: 's1-3' },
    { pid: 200, request_id: 's1-4' },
  ]);
  expect(
    await db.sql`
      SELECT requests::integer FROM insight.session_stretches
      WHERE session_id = 's1' ORDER BY started_at
    `,
  ).toEqual([{ requests: 3 }, { requests: 2 }]);
});

test('overlapping same-Harness processes stay ambiguous and split Sessions at overlap boundaries', async () => {
  await using db = await database();
  await addProcess(db.sql, { end: 300, pid: 100, start: 0 });
  await addProcess(db.sql, { end: 1000, pid: 200, start: 150 });
  await addSession(db.sql, { id: 's1', requests: [20, 100, 200, 250, 400, 500] });
  await addSession(db.sql, { id: 's2', requests: [180, 280] });

  expect(await stretches(db.sql)).toEqual([
    's1 20-100 linked 100 1',
    's1 200-250 ambiguous - 2',
    's1 400-500 linked 200 1',
    's2 180-280 ambiguous - 2',
  ]);
});

test('processes outside time bounds or on other Systems, Harnesses, or directories never link', async () => {
  await using db = await database();
  await addProcess(db.sql, { end: 100, pid: 100, start: 0 });
  await addProcess(db.sql, { end: 900, pid: 200, start: 500 });
  await addProcess(db.sql, { end: 1000, pid: 300, start: 0, system: 'server-1' });
  await addProcess(db.sql, { end: 1000, harness: 'codex', pid: 400, start: 0 });
  await addProcess(db.sql, { cwd: '/home/someone/work/other', end: 1000, pid: 500, start: 0 });
  await addSession(db.sql, { id: 's1', requests: [200, 400] });

  expect(await stretches(db.sql)).toEqual(['s1 200-400 unmatched - 0']);
});

test('matches start or end directory, stays ambiguous across two matched directories, and treats null-cwd processes as non-linkable competitors', async () => {
  await using db = await database();
  await addProcess(db.sql, { cwd: `${CWD}/sub`, end: 1000, pid: 100, start: 0 });
  await addSession(db.sql, { id: 'moved-in', lastCwd: `${CWD}/sub`, requests: [20, 500] });

  await addProcess(db.sql, { cwd: '/srv/a', end: 1000, pid: 200, start: 0 });
  await addProcess(db.sql, { cwd: '/srv/b', end: 1000, pid: 300, start: 0 });
  await addSession(db.sql, {
    firstCwd: '/srv/a',
    id: 'two-dirs',
    lastCwd: '/srv/b',
    requests: [20, 500],
  });
  expect(await stretches(db.sql)).toEqual([
    'moved-in 20-500 linked 100 1',
    'two-dirs 20-500 ambiguous - 2',
  ]);

  // A process with null cwd never links alone, and competes with a known-cwd process.
  await using unknownCwd = await database();
  await addProcess(unknownCwd.sql, { cwd: null, end: 1000, pid: 100, start: 0 });
  await addSession(unknownCwd.sql, { id: 's1', requests: [20, 500] });
  expect(await stretches(unknownCwd.sql)).toEqual(['s1 20-500 unmatched - 1']);

  await addProcess(unknownCwd.sql, { end: 1000, pid: 200, start: 0 });
  expect(await stretches(unknownCwd.sql)).toEqual(['s1 20-500 ambiguous - 2']);
});

test('enforces the 2-second process-start slack for both linking and ambiguity', async () => {
  await using db = await database();
  await addProcess(db.sql, { end: 1000, pid: 100, start: 100 });
  await addSession(db.sql, { id: 'at-edge', requests: [98, 500] });
  await addSession(db.sql, { id: 'past-edge', requests: [97.999, 500] });
  expect(await stretches(db.sql)).toEqual([
    'at-edge 98-500 linked 100 1',
    'past-edge 97.999-97.999 unmatched - 0',
    'past-edge 500-500 unmatched - 1',
  ]);

  await using second = await database();
  await addProcess(second.sql, { end: 110, pid: 100, start: 0 });
  await addProcess(second.sql, { end: 1000, pid: 200, start: 102 });
  await addSession(second.sql, { id: 'before', requests: [10, 99.999] });
  await addSession(second.sql, { id: 'within', requests: [10, 100] });
  expect(await stretches(second.sql)).toEqual([
    'before 10-99.999 linked 100 1',
    'within 10-10 unmatched - 1',
    'within 100-100 ambiguous - 2',
  ]);
});

test('requires an in-stretch process reading (excluding short unseen runs and pre-sighting spans), while linking resumed stretches', async () => {
  await using db = await database();
  await addProcess(db.sql, { pid: 100, seenFrom: 1000, start: 0 });
  await addSession(db.sql, { id: 'before-sighting', requests: [110, 390] });
  // Readings at 1090 and 1105; 1092-1103 falls between readings.
  await addSession(db.sql, { id: 'between-readings', requests: [1092, 1103] });
  await addSession(db.sql, { id: 'across-a-reading', requests: [1092, 1106] });
  await addSession(db.sql, { id: 'resumed-seen', requests: [1092, 1103, 1200, 1300] });

  expect(await stretches(db.sql)).toEqual([
    'across-a-reading 1092-1106 linked 100 1',
    'before-sighting 110-390 unmatched - 1',
    'between-readings 1092-1103 unmatched - 1',
    'resumed-seen 1092-1300 linked 100 1',
  ]);
});

test('a running process extends only 60 seconds after its last sighting', async () => {
  await using db = await database();
  await addProcess(db.sql, { pid: 100, seenTo: 100, start: 0 });
  await addSession(db.sql, { id: 'at-edge', requests: [50, 160] });
  await addSession(db.sql, { id: 'past-edge', requests: [50, 160.001] });

  expect(await stretches(db.sql)).toEqual([
    'at-edge 50-160 linked 100 1',
    'past-edge 50-160.001 unmatched - 1',
  ]);
});

test('missed-end processes stay unlinked past last sighting, compete until the next Vitals bucket end (or forever without Vitals), and keep 2s start slack', async () => {
  // Without Vitals since missed end, pid 100 stays unlinked alone and competes forever with pid 200.
  await using noVitals = await database();
  await addProcess(noVitals.sql, { end: 100, endMissed: true, pid: 100, start: 0 });
  await addSession(noVitals.sql, { id: 'past-missed', requests: [50, 200] });
  expect(await stretches(noVitals.sql)).toEqual(['past-missed 50-200 unmatched - 1']);

  await addProcess(noVitals.sql, { pid: 200, start: 150 });
  await addSession(noVitals.sql, { id: 'far-later', requests: [8000, 9000] });
  expect(await stretches(noVitals.sql)).toContain('far-later 8000-9000 ambiguous - 2');

  // With Vitals back in the 300-600 s bucket, pid 100 competes up to 600 s and not after.
  await using bounded = await database();
  await addProcess(bounded.sql, { end: 100, endMissed: true, pid: 100, start: 0 });
  await addVitals(bounded.sql, 'laptop-1', 90);
  await addVitals(bounded.sql, 'laptop-1', 310);
  await addProcess(bounded.sql, { pid: 200, start: 150 });
  await addSession(bounded.sql, { id: 'seen', requests: [10, 90] });
  await addSession(bounded.sql, { id: 'boundary', requests: [599, 601, 1000, 1100] });
  expect(await stretches(bounded.sql)).toEqual([
    'boundary 599-599 ambiguous - 2',
    'boundary 601-1100 linked 200 1',
    'seen 10-90 linked 100 1',
  ]);

  // Missed-end process still applies 2-second start slack.
  await using slack = await database();
  await addProcess(slack.sql, { pid: 100, start: 0 });
  await addProcess(slack.sql, { end: 200, endMissed: true, pid: 200, start: 100 });
  await addSession(slack.sql, { id: 's1', requests: [98.5, 99.5] });
  expect(await stretches(slack.sql)).toEqual(['s1 98.5-99.5 ambiguous - 2']);
});

test('after its samples are pruned, a stretch stays linked through a whole 5-minute rollup or the last sighting inside it', async () => {
  await using db = await database();
  await addProcess(db.sql, { end: 1500, pid: 100, readings: 'rollups', start: 0 });
  // Buckets start every 300 s from T0.
  await addSession(db.sql, { id: 'whole-bucket', requests: [290, 610] });
  await addSession(db.sql, { id: 'part-bucket', requests: [310, 590] });
  await addSession(db.sql, { id: 'last-sighting', requests: [1490, 1500] });
  await addSession(db.sql, { id: 'bucket-start', requests: [590, 650] });

  expect(await stretches(db.sql)).toEqual([
    'bucket-start 590-650 unmatched - 1',
    'last-sighting 1490-1500 linked 100 1',
    'part-bucket 310-590 unmatched - 1',
    'whole-bucket 290-610 linked 100 1',
  ]);
});

const setReading = async (
  sql: SQL,
  process: number,
  t: number,
  cpuSeconds: number,
  rssBytes: number,
) => {
  await sql`
    INSERT INTO harness_process_samples (process, t, cpu_micros, rss_bytes)
    VALUES (${process}, ${at(t)}, ${cpuSeconds * 1_000_000}, ${rssBytes})
    ON CONFLICT (process, t) DO UPDATE SET cpu_micros = excluded.cpu_micros,
      rss_bytes = excluded.rss_bytes
  `;
};

test('a Vitals sample shows each process running then once, with the reading its interval holds', async () => {
  await using db = await database();
  const busy = await addProcess(db.sql, { pid: 100, seenTo: 1000, start: 0 });
  await setReading(db.sql, busy, 985, 100, 4000);
  await setReading(db.sql, busy, 1000, 115, 6000);
  await setReading(db.sql, busy, 1015, 145, 8000);
  await addProcess(db.sql, { cwd: '/srv/quiet', pid: 200, seenFrom: 995, seenTo: 995, start: 0 });
  await addProcess(db.sql, { cwd: '/srv/edge', pid: 300, seenFrom: 1003, seenTo: 1003, start: 0 });
  await addProcess(db.sql, { cwd: '/srv/gone', end: 900, pid: 400, start: 0 });
  await addProcess(db.sql, { cwd: '/srv/later', pid: 500, start: 1100 });
  await addProcess(db.sql, { cwd: '/srv/missed', end: 950, endMissed: true, pid: 600, start: 0 });
  await addSession(db.sql, { id: 'first', requests: [900, 1010, 1020] });
  await addSession(db.sql, { id: 'second', requests: [1005, 1012, 1030] });
  await addVitals(db.sql, 'laptop-1', 1003);
  await addVitals(db.sql, 'laptop-1', 1015, 90);

  expect(
    await db.sql`
      SELECT pid, read_at, cpu_cores, rss_bytes
      FROM insight.vitals_processes WHERE system = 'laptop-1' AND t = ${at(1015)}
      ORDER BY pid
    `,
  ).toEqual([
    { cpu_cores: 2, pid: 100, read_at: at(1015), rss_bytes: '8000' },
    { cpu_cores: null, pid: 200, read_at: null, rss_bytes: null },
    { cpu_cores: null, pid: 300, read_at: null, rss_bytes: null },
  ]);
  expect(
    await db.sql`
      SELECT pid, session_id FROM insight.vitals_sessions
      WHERE system = 'laptop-1' AND t = ${at(1015)} ORDER BY session_id
    `,
  ).toEqual([
    { pid: 100, session_id: 'first' },
    { pid: 100, session_id: 'second' },
  ]);
  expect(
    (
      await db.sql`
        SELECT cpu_busy_percent FROM insight.vitals WHERE system = 'laptop-1' AND t = ${at(1015)}
      `
    )[0],
  ).toEqual({ cpu_busy_percent: 90 });
});

test('each request lands in the one Vitals sample whose interval holds it, with the process its stretch links to', async () => {
  await using db = await database();
  await addProcess(db.sql, { end: 300, pid: 100, start: 0 });
  await addProcess(db.sql, { end: 2000, pid: 200, start: 1000 });
  await addSession(db.sql, { id: 'resumed', requests: [10, 30, 290, 1010, 1031, 1500] });
  await addSession(db.sql, { id: 'early', requests: [-20, -10] });
  await addVitals(db.sql, 'laptop-1', 0);
  await addVitals(db.sql, 'laptop-1', 31);
  await addVitals(db.sql, 'laptop-1', 1000);
  await addVitals(db.sql, 'laptop-1', 1031);

  const rows: { request_id: string; pid: number | null; t: Date }[] = await db.sql`
    SELECT t, request_id, pid FROM insight.vitals_requests
    WHERE system = 'laptop-1' ORDER BY t, request_id
  `;
  expect(rows).toEqual([
    { pid: null, request_id: 'early-1', t: at(0) },
    { pid: 100, request_id: 'resumed-0', t: at(31) },
    { pid: 100, request_id: 'resumed-1', t: at(31) },
    { pid: 100, request_id: 'resumed-2', t: at(1000) },
    { pid: 200, request_id: 'resumed-3', t: at(1031) },
    { pid: 200, request_id: 'resumed-4', t: at(1031) },
  ]);
});

test('vitals_sessions tracks linked stretches across ambiguity splits, subagent-only spans, and widened request timestamps', async () => {
  await using db = await database();
  await addProcess(db.sql, { pid: 100, start: 0 });
  await addProcess(db.sql, { pid: 200, start: 1013 });
  // Linked to 100 for 5-250 (subagent continues 150-250) and 900-1010; ambiguous from 1020.
  await addSession(db.sql, { id: 'sub', requests: [5, 100], subagentRequests: [150, 250] });
  await addSession(db.sql, { id: 'split', requests: [900, 1010, 1020, 1040] });
  await addSession(db.sql, { id: 'widened', requests: [305, 400] });
  for (const t of [90, 200, 260, 500, 1005, 1015, 1030]) {
    // oxlint-disable-next-line no-await-in-loop -- a handful of fixture rows.
    await addVitals(db.sql, 'laptop-1', t);
  }

  // Re-storing a request at a later time widens its Session's request span to cover t=500.
  await db.sql`
    INSERT INTO projected_requests (
      harness, parser_version, system, source, session_id, request_id, at, model,
      input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, generation, byte_offset
    )
    SELECT harness, parser_version, system, source, session_id, request_id, ${at(550)}, model,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, generation, byte_offset
    FROM projected_requests WHERE request_id = 'widened-1'
    ON CONFLICT (harness, parser_version, system, source, request_id) DO UPDATE SET at = excluded.at
  `;

  expect(
    await db.sql`SELECT t, pid, session_id FROM insight.vitals_sessions ORDER BY t, session_id`,
  ).toEqual([
    { pid: 100, session_id: 'sub', t: at(90) },
    { pid: 100, session_id: 'sub', t: at(200) },
    { pid: 100, session_id: 'widened', t: at(500) },
    { pid: 100, session_id: 'split', t: at(1005) },
  ]);
});
