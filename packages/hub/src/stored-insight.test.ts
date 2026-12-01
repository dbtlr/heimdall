import { beforeAll, describe, expect, test } from 'bun:test';

import { SQL } from 'bun';

import { MIGRATIONS, migrate } from './migrations.ts';
import { syncPrices } from './price-table.ts';
import type { PriceEntry } from './prices.ts';
import { pruneVitals, RAW_RETENTION_MS } from './retention.ts';
import { refreshSessionInsight } from './stored-insight.ts';
import { migratedDatabase, startTestServer, testDatabase } from './testing/postgres.ts';
import { CWD, timeline } from './testing/timeline.ts';
import { deleteTranscripts } from './transcripts.ts';

// A test run on its own would otherwise pay for `initdb` within its timeout.
beforeAll(startTestServer, 60_000);

// Times are seconds after T0, so a fixture reads as a timeline. The fixture
// helpers leave every Session refreshed; the changes below are written
// directly, as ingest and the parser write them, so they wait for a refresh.
const T0 = Date.parse('2026-10-01T12:00:00Z');
const { addProcess, addSession, at } = timeline(T0);

type Db = { sql: SQL; url: URL } & AsyncDisposable;

const database = async (): Promise<Db> => {
  const db = await migratedDatabase();
  await db.sql`
    INSERT INTO systems (name, last_seen_at) VALUES ('laptop-1', now()), ('server-1', now())
  `;
  return db;
};

const price = (sql: SQL, input = 1_000_000) => sql`
  INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
  VALUES ('priced-model', '2020-01-01', 'bundled', ${input}, 2000000, 100000)
  ON CONFLICT (model, valid_from, source, min_prompt_tokens) DO UPDATE SET input_per_mtok = ${input}
`;

// The rows each view shows and its computed_ view does not, or the other way
// round: none when the view reads exactly what is computed.
const differences = async (sql: SQL) => [
  ...(await sql`
    (SELECT 'stretch' AS kind, * FROM insight.session_stretches
     EXCEPT ALL SELECT 'stretch', * FROM computed_session_stretches)
    UNION ALL
    (SELECT 'stretch', * FROM computed_session_stretches
     EXCEPT ALL SELECT 'stretch', * FROM insight.session_stretches)
  `),
  ...(await sql`
    (SELECT 'totals' AS kind, * FROM insight.session_totals
     EXCEPT ALL SELECT 'totals', * FROM computed_session_totals)
    UNION ALL
    (SELECT 'totals', * FROM computed_session_totals
     EXCEPT ALL SELECT 'totals', * FROM insight.session_totals)
  `),
  ...(await sql`
    (SELECT 'model totals' AS kind, * FROM insight.session_model_totals
     EXCEPT ALL SELECT 'model totals', * FROM computed_session_model_totals)
    UNION ALL
    (SELECT 'model totals', * FROM computed_session_model_totals
     EXCEPT ALL SELECT 'model totals', * FROM insight.session_model_totals)
  `),
];

// A row of session_window_role_totals: `requests` priced requests at `usdEach`.
const roleTotals = (roleClass: string, requests: number, usdEach: number, seat?: string) => ({
  priced_cost_usd: requests * usdEach,
  requests,
  role_class: roleClass,
  seat: seat ?? null,
  unpriced_requests: 0,
});

// A row of session_windows_model_totals: `requests` priced requests at `usdEach`.
const windowTotals = (index: number, requests: number, usdEach: number) => ({
  priced_cost_usd: requests * usdEach,
  requests,
  window_index: index,
});

// The window role totals of the Session the window role test stores.
const windowSplit = (usdEach: number) => [
  roleTotals('delegated', 1, usdEach),
  roleTotals('main', 2, usdEach),
  roleTotals('review', 2, usdEach, 'security'),
];

// A Session's stored interval of `requests` requests in one class and seat.
const interval = (seconds: number, roleClass: string, requests: number, seat?: string) => ({
  interval_at: at(seconds),
  requests,
  role_class: roleClass,
  seat: seat ?? null,
});

// The Sessions marked stale, once the ranges marked are read as the next
// refresh reads them.
const stale = async (sql: SQL): Promise<string[]> => {
  await sql`SELECT expand_stale_ranges()`;
  return (
    await sql`
      SELECT session_id, stretches, totals FROM stale_sessions ORDER BY session_id
    `
  ).map(
    (row: { session_id: string; stretches: boolean; totals: boolean }) =>
      `${row.session_id}${row.stretches ? ' stretches' : ''}${row.totals ? ' totals' : ''}`,
  );
};

// What the rules give for every Session: its stretches and its totals.
const computed = async (sql: SQL) => [
  await sql`SELECT * FROM computed_session_stretches ORDER BY session_id, started_at`,
  await sql`SELECT * FROM computed_session_totals ORDER BY session_id`,
];

const addRequest = (sql: SQL, session: string, requestId: string, seconds: number) => sql`
  INSERT INTO projected_requests (
    harness, parser_version, system, source, session_id, agent_id, request_id, at, model,
    input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, generation, byte_offset
  )
  SELECT harness, parser_version, system, source, ${session}, NULL, ${requestId}, ${at(seconds)},
         model, 1, 1, 0, 0, generation, 0
  FROM projected_requests WHERE request_id = 's1-0'
`;

// Session s1's stored bursts, the main conversation's first.
const bursts = (sql: SQL) => sql`
  SELECT agent_id, started_at, ended_at FROM insight.session_bursts
  WHERE session_id = 's1' ORDER BY agent_id NULLS FIRST, started_at
`;

// One of a Session's stored bursts, a subagent's when it names one.
const burst = (agentId: string | null, start: number, end: number) => ({
  agent_id: agentId,
  ended_at: at(end),
  started_at: at(start),
});

// Every Session's key, in the order the keys were assigned.
const keys = (sql: SQL): Promise<{ id: string; session_id: string }[]> => sql`
  SELECT id, session_id FROM session_keys ORDER BY id
`;

// Each stored table holding rows of `session`, and whether every one of them
// carries the Session's key.
const keyedRows = (sql: SQL, session: string): Promise<{ keyed: boolean; table: string }[]> => sql`
  SELECT x.table_name AS table, bool_and(x.session_key = k.id) AS keyed
  FROM (
    SELECT 'stored_session_stretches' AS table_name, session_id, session_key FROM stored_session_stretches
    UNION ALL SELECT 'stored_session_spans', session_id, session_key FROM stored_session_spans
    UNION ALL SELECT 'stored_session_totals', session_id, session_key FROM stored_session_totals
    UNION ALL SELECT 'stored_session_model_totals', session_id, session_key FROM stored_session_model_totals
    UNION ALL SELECT 'stored_session_role_totals', session_id, session_key FROM stored_session_role_totals
    UNION ALL SELECT 'stored_session_request_intervals', session_id, session_key
              FROM stored_session_request_intervals
    UNION ALL SELECT 'stored_session_bursts', session_id, session_key FROM stored_session_bursts
    UNION ALL SELECT 'stored_session_tool_totals', session_id, session_key FROM stored_session_tool_totals
  ) x
  LEFT JOIN session_keys k ON k.session_id = x.session_id
  WHERE x.session_id = ${session}
  GROUP BY x.table_name
  ORDER BY x.table_name
`;

// What keyedRows gives for a Session with rows in every stored table.
const EVERY_STORED_TABLE = [
  'stored_session_bursts',
  'stored_session_model_totals',
  'stored_session_request_intervals',
  'stored_session_role_totals',
  'stored_session_spans',
  'stored_session_stretches',
  'stored_session_tool_totals',
  'stored_session_totals',
].map((table) => ({ keyed: true, table }));

// A process that ran Session s1, and a second Session no process ran.
const linkedSession = async (sql: SQL) => {
  await price(sql);
  const process = await addProcess(sql, { end: 600, pid: 100, start: 0 });
  await addSession(sql, { id: 's1', model: 'priced-model', requests: [10, 200, 590] });
  await addSession(sql, { id: 's2', requests: [5000, 5100] });
  return process;
};

describe('refreshing', () => {
  test('a Session’s stored bounds follow an earlier stretch when it is added and removed', async () => {
    await using db = await database();
    await addSession(db.sql, { id: 's1', requests: [60, 120] });
    const bounds = () => db.sql`
      SELECT first_request_at, last_request_at FROM insight.session_spans WHERE session_id = 's1'
    `;
    expect(await bounds()).toEqual([{ first_request_at: at(60), last_request_at: at(120) }]);

    await db.sql`
      INSERT INTO stored_session_stretches (harness, system, source, session_id, started_at,
                                            ended_at, requests, link, candidates, session_key)
      VALUES ('claude-code', 'laptop-1', 'claude-code', 's1', ${at(-120)}, ${at(-60)}, 1,
              'unmatched', 0, session_key('claude-code', 'laptop-1', 'claude-code', 's1'))
    `;
    expect(await bounds()).toEqual([{ first_request_at: at(-120), last_request_at: at(120) }]);
    await db.sql`DELETE FROM stored_session_stretches WHERE session_id = 's1' AND started_at = ${at(-120)}`;
    expect(await bounds()).toEqual([{ first_request_at: at(60), last_request_at: at(120) }]);
  });

  test('a Session’s stored bursts join requests at most 5 minutes apart, for it and each subagent, from the next refresh', async () => {
    await using db = await database();
    await addSession(db.sql, {
      id: 's1',
      requests: [0, 200, 600, 1000],
      subagents: [{ agentId: 'a1', requests: [100, 900] }],
    });
    // 600 follows 200 by more than 5 minutes; 900 follows 600 by exactly 5.
    const before = [
      burst(null, 0, 200),
      burst(null, 600, 1000),
      burst('a1', 100, 100),
      burst('a1', 900, 900),
    ];
    expect(await bursts(db.sql)).toEqual(before);

    await addRequest(db.sql, 's1', 's1-late', 400);
    expect(await bursts(db.sql)).toEqual(before);
    expect(await refreshSessionInsight(db.sql)).toBe(1);
    expect(await bursts(db.sql)).toEqual([
      burst(null, 0, 1000),
      burst('a1', 100, 100),
      burst('a1', 900, 900),
    ]);
  });

  test('a conversation the Hub holds no subagent for has no bursts of its own, while its requests join the Session’s', async () => {
    await using db = await database();
    await addSession(db.sql, {
      id: 's1',
      requests: [0],
      subagents: [{ agentId: 'a1', requests: [100] }],
    });
    await db.sql`
      INSERT INTO projected_requests (
        harness, parser_version, system, source, session_id, agent_id, request_id, at, model,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, generation, byte_offset
      )
      SELECT harness, parser_version, system, source, session_id, 'unheld', 's1-unheld', ${at(200)},
             model, 1, 1, 0, 0, generation, 0
      FROM projected_requests WHERE request_id = 's1-0'
    `;
    expect(await refreshSessionInsight(db.sql)).toBe(1);
    expect(await bursts(db.sql)).toEqual([burst(null, 0, 200), burst('a1', 100, 100)]);

    // Removing a subagent marks its Session stale, and the refresh drops its bursts.
    await db.sql`DELETE FROM projected_subagents WHERE agent_id = 'a1'`;
    expect(await refreshSessionInsight(db.sql)).toBe(1);
    expect(await bursts(db.sql)).toEqual([burst(null, 0, 200)]);
  });

  test('requests that share a time at the start of a burst share it', async () => {
    await using db = await database();
    await addSession(db.sql, {
      id: 's1',
      requests: [100, 100, 200],
      subagents: [{ agentId: 'a1', requests: [100, 100, 150] }],
    });
    expect(await stale(db.sql)).toEqual([]);
    expect(await bursts(db.sql)).toEqual([burst(null, 100, 200), burst('a1', 100, 150)]);
  });

  test('requests that share a time inside a Session share a burst, more than 5 minutes after the one before', async () => {
    await using db = await database();
    await addSession(db.sql, {
      id: 's1',
      requests: [0, 1000],
      subagents: [{ agentId: 'a1', requests: [10, 20, 1000, 1000, 1000, 1100] }],
    });
    expect(await stale(db.sql)).toEqual([]);
    expect(await bursts(db.sql)).toEqual([
      burst(null, 0, 20),
      burst(null, 1000, 1100),
      burst('a1', 10, 20),
      burst('a1', 1000, 1100),
    ]);
  });

  test('the upgrade stores the bursts of a Session whose requests share a time', async () => {
    await using db = await testDatabase();
    await migrate(
      db.sql,
      MIGRATIONS.filter(({ version }) => version < 56),
    );
    await db.sql`INSERT INTO systems (name) VALUES ('laptop-1')`;
    // a1's first two requests tie, inside the main conversation's first burst.
    await addSession(db.sql, {
      id: 's1',
      requests: [0, 900, 1201, 1501, 2101, 3001],
      subagents: [
        { agentId: 'a0', requests: [314] },
        { agentId: 'a1', requests: [88, 88] },
      ],
    });
    await migrate(db.sql);
    expect(await bursts(db.sql)).toEqual([
      burst(null, 0, 314),
      burst(null, 900, 900),
      burst(null, 1201, 1501),
      burst(null, 2101, 2101),
      burst(null, 3001, 3001),
      burst('a0', 314, 314),
      burst('a1', 88, 88),
    ]);
  });

  test('a Session’s totals hold its subagent count and the bounds of their bursts and its tool calls, from the next refresh', async () => {
    await using db = await database();
    await addSession(db.sql, {
      id: 's1',
      requests: [0, 1000],
      subagents: [
        { agentId: 'a1', requests: [100, 900] },
        { agentId: 'a2', requests: [500] },
      ],
      toolCalls: [
        { at: 50, name: 'Read' },
        { at: 950, name: 'Edit' },
      ],
    });
    await addSession(db.sql, { id: 's2', requests: [2000] });
    const summary = async (session: string) => {
      const [row]: Record<string, unknown>[] = await db.sql`
        SELECT t.subagents, t.subagents_first_at, t.subagents_last_at, t.tools_first_at,
               t.tools_last_at
        FROM stored_session_totals t WHERE t.session_id = ${session}
      `;
      return row;
    };
    const first = {
      subagents: 2,
      subagents_first_at: at(100),
      subagents_last_at: at(900),
      tools_first_at: at(50),
      tools_last_at: at(950),
    };
    expect(await summary('s1')).toEqual(first);
    // A Session with no subagent or tool call has none to bound.
    expect(await summary('s2')).toEqual({
      subagents: 0,
      subagents_first_at: null,
      subagents_last_at: null,
      tools_first_at: null,
      tools_last_at: null,
    });

    // A later tool call waits for the refresh, which stores the totals again.
    await db.sql`
      INSERT INTO projected_tool_calls (harness, parser_version, system, source, session_id,
                                        call_id, at, kind, name, generation, byte_offset)
      SELECT harness, parser_version, system, source, session_id, 's1-call-late', ${at(1200)},
             'tool', 'Grep', generation, 1
      FROM projected_tool_calls WHERE call_id = 's1-call-0'
    `;
    await db.sql`UPDATE projected_sessions SET ended_at = ended_at WHERE session_id = 's1'`;
    expect(await summary('s1')).toEqual(first);
    expect(await refreshSessionInsight(db.sql)).toBe(1);
    expect(await summary('s1')).toEqual({ ...first, tools_last_at: at(1200) });
  });

  test('a Session keeps its key through a refresh and a re-derivation, and every stored row carries it', async () => {
    await using db = await database();
    await addSession(db.sql, {
      id: 's1',
      requests: [0, 1000],
      subagents: [{ agentId: 'a1', requests: [100, 900] }],
      toolCalls: [{ at: 50, name: 'Read' }],
    });
    await addSession(db.sql, { id: 's2', requests: [2000] });
    const assigned = await keys(db.sql);
    expect(assigned.map(({ session_id }) => session_id)).toEqual(['s1', 's2']);
    expect(await keyedRows(db.sql, 's1')).toEqual(EVERY_STORED_TABLE);

    await addRequest(db.sql, 's1', 's1-late', 1200);
    expect(await refreshSessionInsight(db.sql)).toBe(1);
    expect(await keys(db.sql)).toEqual(assigned);
    expect(await keyedRows(db.sql, 's1')).toEqual(EVERY_STORED_TABLE);

    // A re-derived Session loses its stored rows but not its key.
    await db.sql`
      INSERT INTO rederiving_sessions (harness, system, source, session_id)
      VALUES ('claude-code', 'laptop-1', 'claude-code', 's1')
    `;
    expect(await keyedRows(db.sql, 's1')).toEqual([]);
    expect(await keys(db.sql)).toEqual(assigned);
    await db.sql`DELETE FROM rederiving_sessions`;
    await refreshSessionInsight(db.sql);
    expect(await keys(db.sql)).toEqual(assigned);
    expect(await keyedRows(db.sql, 's1')).toEqual(EVERY_STORED_TABLE);
  });

  test('a transcript delete that leaves a Session no generation removes its key and stored rows, and a Session that keeps one keeps its key', async () => {
    await using db = await database();
    await addSession(db.sql, {
      id: 's1',
      requests: [0, 1000],
      toolCalls: [{ at: 50, name: 'Read' }],
    });
    await addSession(db.sql, { id: 's2', requests: [2000] });
    // Each Session has the generation addSession stored for it; s1's is old.
    await db.sql`
      UPDATE transcript_generations SET last_upload_at = '2026-01-01' WHERE id = 1;
      INSERT INTO parse_progress (harness, parser_version, generation, session_id, parsed_through, held_seen)
      VALUES ('claude-code', 1, 1, 's1', 0, 0), ('claude-code', 1, 2, 's2', 0, 0)
      ON CONFLICT DO NOTHING;
    `.simple();
    expect((await keys(db.sql)).map(({ session_id }) => session_id)).toEqual(['s1', 's2']);

    await deleteTranscripts(db.sql, { before: Date.parse('2026-03-01T00:00:00Z'), now: T0 });
    await refreshSessionInsight(db.sql);

    expect((await keys(db.sql)).map(({ session_id }) => session_id)).toEqual(['s2']);
    expect(await keyedRows(db.sql, 's1')).toEqual([]);
    expect(await keyedRows(db.sql, 's2')).toEqual(
      EVERY_STORED_TABLE.filter(({ table }) => table !== 'stored_session_tool_totals'),
    );
  });

  test('the upgrade gives every stored Session a key, carried by each of its stored rows, and stores its subagent count and bounds', async () => {
    await using db = await testDatabase();
    await migrate(
      db.sql,
      MIGRATIONS.filter(({ version }) => version < 59),
    );
    await db.sql`INSERT INTO systems (name) VALUES ('laptop-1')`;
    await addSession(db.sql, {
      id: 's1',
      requests: [0, 1000],
      subagents: [
        { agentId: 'a1', requests: [100, 100] },
        { agentId: 'a2', requests: [300, 800] },
      ],
      toolCalls: [{ at: 600, name: 'Read' }],
    });
    await addSession(db.sql, { id: 's2', requests: [2000] });
    await migrate(db.sql);
    expect((await keys(db.sql)).map(({ session_id }) => session_id)).toEqual(['s1', 's2']);
    expect(await keyedRows(db.sql, 's1')).toEqual(EVERY_STORED_TABLE);
    expect(await keyedRows(db.sql, 's2')).toEqual(
      EVERY_STORED_TABLE.filter(({ table }) => table !== 'stored_session_tool_totals'),
    );
    expect(
      await db.sql`
        SELECT t.subagents, t.subagents_first_at, t.subagents_last_at, t.tools_first_at,
               t.tools_last_at
        FROM stored_session_totals t WHERE t.session_id = 's1'
      `,
    ).toEqual([
      {
        subagents: 2,
        subagents_first_at: at(100),
        subagents_last_at: at(800),
        tools_first_at: at(600),
        tools_last_at: at(600),
      },
    ]);
  });

  test('window tool totals read stored counts, and calls when a tool crosses the window or the Session is stale', async () => {
    await using db = await database();
    await addSession(db.sql, {
      id: 's1',
      requests: [0, 1000],
      toolCalls: [
        { at: 0, name: 'Read' },
        { at: 500, name: 'Read' },
        { at: 500, name: 'Edit' },
        { at: 1000, name: 'Bash' },
      ],
    });
    const window = (from: number, to: number) => db.sql`
      SELECT name, calls::int FROM session_window_tool_totals(
        'claude-code', 'laptop-1', 'claude-code', 's1', ${at(from)}, ${at(to)})
      ORDER BY name
    `;
    // A stored count the window reads shows as altered here.
    await db.sql`UPDATE stored_session_tool_totals SET calls = 9 WHERE name = 'Edit'`;
    expect(await window(0, 1000)).toEqual([
      { calls: 1, name: 'Bash' },
      { calls: 9, name: 'Edit' },
      { calls: 2, name: 'Read' },
    ]);
    expect(await window(600, 1000)).toEqual([{ calls: 1, name: 'Bash' }]);
    // Read's calls cross the window's start, so the Session's calls are read.
    expect(await window(100, 1000)).toEqual([
      { calls: 1, name: 'Bash' },
      { calls: 1, name: 'Edit' },
      { calls: 1, name: 'Read' },
    ]);

    // A new call arrives with its Session's row, which marks it stale.
    await db.sql`
      INSERT INTO projected_tool_calls (harness, parser_version, system, source, session_id,
                                        call_id, at, kind, name, generation, byte_offset)
      SELECT harness, parser_version, system, source, session_id, 's1-call-late', ${at(700)},
             'tool', 'Grep', generation, 1
      FROM projected_tool_calls WHERE call_id = 's1-call-0'
    `;
    await db.sql`UPDATE projected_sessions SET ended_at = ended_at WHERE session_id = 's1'`;
    const live = [
      { calls: 1, name: 'Bash' },
      { calls: 1, name: 'Edit' },
      { calls: 1, name: 'Grep' },
      { calls: 2, name: 'Read' },
    ];
    expect(await window(0, 1000)).toEqual(live);
    expect(await refreshSessionInsight(db.sql)).toBe(1);
    await db.sql`UPDATE stored_session_tool_totals SET calls = 9 WHERE name = 'Grep'`;
    expect(await window(0, 1000)).toEqual([
      ...live.slice(0, 2),
      { calls: 9, name: 'Grep' },
      live[3],
    ]);
  });

  test('window model totals clip stored intervals and use current prices before the next refresh', async () => {
    await using db = await testDatabase();
    await migrate(
      db.sql,
      MIGRATIONS.filter(({ version }) => version < 54),
    );
    await db.sql`INSERT INTO systems (name) VALUES ('server-1')`;
    await price(db.sql, 1);
    await addSession(db.sql, {
      id: 's1',
      inputTokens: 1_000_000,
      model: 'priced-model',
      outputTokens: 0,
      requests: [100, 165, 420, { at: 540, model: 'unknown' }, 660, 969, 970],
      system: 'server-1',
    });
    await migrate(db.sql);
    const window = () => db.sql`
      SELECT model, requests::int, priced_cost_usd::float8, unpriced_requests::int
      FROM session_window_model_totals('claude-code', 'server-1', 'claude-code', 's1', ${at(160)}, ${at(970)})
      ORDER BY model
    `;
    const intervals = () => db.sql`
      SELECT sum(priced_cost_usd)::float8 AS cost
      FROM stored_session_request_intervals WHERE session_id = 's1'
    `;
    const priced = { model: 'priced-model', priced_cost_usd: 4, requests: 4, unpriced_requests: 0 };
    const unpriced = { model: 'unknown', priced_cost_usd: null, requests: 1, unpriced_requests: 1 };
    const repriced = [{ ...priced, priced_cost_usd: 8 }, unpriced];

    expect(await intervals()).toEqual([{ cost: 6 }]);
    expect(await window()).toEqual([priced, unpriced]);
    await price(db.sql, 2);
    expect(await window()).toEqual(repriced);
    expect(await stale(db.sql)).toEqual(['s1 totals']);
    expect(await window()).toEqual(repriced);
    expect(await refreshSessionInsight(db.sql)).toBe(1);
    expect(await intervals()).toEqual([{ cost: 12 }]);
    expect(await window()).toEqual(repriced);
  });

  test('each stored interval splits its model by its conversations’ class and seat, and follows a role change from the next refresh', async () => {
    await using db = await database();
    await addSession(db.sql, {
      id: 's1',
      requests: [10, 20, 400],
      subagents: [
        { agentId: 'reviewer', requests: [30] },
        { agentId: 'helper', requests: [40] },
      ],
    });
    const giveReviewer = (role: string | null, seat: string | null) => db.sql`
      UPDATE projected_subagents SET role = ${role}, seat = ${seat}, role_source = ${role && 'tag'}
      WHERE session_id = 's1' AND agent_id = 'reviewer'
    `;
    await giveReviewer('review', 'security');
    expect(await refreshSessionInsight(db.sql)).toBe(1);
    const intervals = () => db.sql`
      SELECT b.interval_at, x.role_class, x.seat, sum(x.requests)::int AS requests
      FROM stored_session_request_intervals b
      CROSS JOIN LATERAL jsonb_to_recordset(b.roles) AS x (role_class text, seat text, requests int)
      WHERE b.session_id = 's1'
      GROUP BY 1, 2, 3
      ORDER BY 1, 2, 3
    `;
    const reviewed = [
      interval(0, 'delegated', 1),
      interval(0, 'main', 2),
      interval(0, 'review', 1, 'security'),
      interval(300, 'main', 1),
    ];
    expect(await intervals()).toEqual(reviewed);

    await giveReviewer(null, null);
    expect(await intervals()).toEqual(reviewed);
    expect(await refreshSessionInsight(db.sql)).toBe(1);
    expect(await intervals()).toEqual([
      interval(0, 'delegated', 2),
      interval(0, 'main', 2),
      interval(300, 'main', 1),
    ]);
  });

  test('a stored interval lists only the conversations that have a class', async () => {
    await using db = await database();
    await addSession(db.sql, {
      id: 's1',
      requests: [10],
      system: 'server-1',
    });
    // A Session the Hub does not list, as around a parser switch, has no
    // conversation with a class, so its interval has no split entry.
    await db.sql`DELETE FROM projected_sessions WHERE session_id = 's1'`;

    expect(
      await db.sql`
        SELECT requests::int, roles FROM computed_session_request_intervals(
          'claude-code', 'server-1', 'claude-code', 's1'
        )
      `,
    ).toEqual([{ requests: 1, roles: [] }]);
  });

  test('windows model totals split a Session across edges, pricing only the interval an edge off a boundary cuts until it is stale', async () => {
    await using db = await database();
    await price(db.sql, 1);
    await addSession(db.sql, {
      id: 's1',
      inputTokens: 1_000_000,
      model: 'priced-model',
      outputTokens: 0,
      requests: [100, 200, 350, 700, 950],
    });
    // 150 s cuts the first interval; 600 s and 900 s are interval edges.
    const windows = () => db.sql`
      SELECT window_index, requests::int, priced_cost_usd::float8
      FROM session_windows_model_totals('claude-code', 'laptop-1', 'claude-code', 's1',
        ARRAY[${at(150)}, ${at(600)}, ${at(900)}]::timestamptz[])
      ORDER BY window_index
    `;
    expect(await windows()).toEqual([windowTotals(1, 2, 1), windowTotals(2, 1, 1)]);

    // A stored cost the windows read shows as altered here: the cut interval
    // (0 s) is priced from its requests, so only the whole ones change.
    await db.sql`UPDATE stored_session_request_intervals SET priced_cost_usd = 50`;
    expect(await windows()).toEqual([
      { ...windowTotals(1, 2, 1), priced_cost_usd: 51 },
      { ...windowTotals(2, 1, 1), priced_cost_usd: 50 },
    ]);

    await price(db.sql, 2);
    expect(await windows()).toEqual([windowTotals(1, 2, 2), windowTotals(2, 1, 2)]);
  });

  test('window role totals read stored intervals by class, and price the clipped interval and a stale Session’s requests by conversation', async () => {
    await using db = await database();
    await price(db.sql, 1);
    await addSession(db.sql, {
      id: 's1',
      inputTokens: 1_000_000,
      model: 'priced-model',
      outputTokens: 0,
      requests: [10, 320, 330, { agentId: 'unheld', at: 340 }, 700],
      subagents: [{ agentId: 'reviewer', requests: [20, 350] }],
    });
    await db.sql`
      UPDATE projected_subagents SET role = 'review', seat = 'security', role_source = 'tag'
      WHERE session_id = 's1' AND agent_id = 'reviewer'
    `;
    expect(await refreshSessionInsight(db.sql)).toBe(1);
    // From 15 s: the first interval is clipped, so 20 is priced; the second is stored.
    const window = () => db.sql`
      SELECT role_class, seat, requests::int, priced_cost_usd::float8, unpriced_requests::int
      FROM session_window_role_totals('claude-code', 'laptop-1', 'claude-code', 's1', ${at(15)}, ${at(600)})
      ORDER BY role_class, seat
    `;
    expect(await window()).toEqual(windowSplit(1));

    // A stored cost the window reads shows as altered here: the clipped
    // interval (0 s) is priced from its requests, so only the whole one changes.
    await db.sql`
      UPDATE stored_session_request_intervals SET roles = (
        SELECT jsonb_agg(jsonb_set(e, '{priced_cost_usd}', '50')) FROM jsonb_array_elements(roles) e
      )
      WHERE interval_at = ${at(300)}
    `;
    expect(await window()).toEqual([
      roleTotals('delegated', 1, 50),
      { ...roleTotals('main', 2, 25), priced_cost_usd: 50 },
      { ...roleTotals('review', 2, 1, 'security'), priced_cost_usd: 51 },
    ]);

    await price(db.sql, 2);
    expect(await window()).toEqual(windowSplit(2));
  });

  test('window model and tool totals count every request and call of a Session whose stored totals are gone without a stale mark', async () => {
    await using db = await database();
    await addSession(db.sql, {
      id: 's1',
      requests: [0, 400, 700, 1000],
      toolCalls: [{ at: 400, name: 'Read' }],
    });
    await db.sql`DELETE FROM stored_session_totals WHERE session_id = 's1'`;
    expect(await stale(db.sql)).toEqual([]);

    expect(
      await db.sql`
        SELECT requests::int FROM session_window_model_totals(
          'claude-code', 'laptop-1', 'claude-code', 's1', ${at(-600)}, ${at(1600)})
      `,
    ).toEqual([{ requests: 4 }]);
    expect(
      await db.sql`
        SELECT name, calls::int FROM session_window_tool_totals(
          'claude-code', 'laptop-1', 'claude-code', 's1', ${at(-600)}, ${at(1600)})
      `,
    ).toEqual([{ calls: 1, name: 'Read' }]);
  });

  test('the views read a Session as it was at the last refresh, and as computed after the next', async () => {
    await using db = await database();
    await linkedSession(db.sql);
    const before = await db.sql`SELECT * FROM insight.session_stretches ORDER BY session_id`;

    await addRequest(db.sql, 's1', 's1-late', 700);

    expect(await db.sql`SELECT * FROM insight.session_stretches ORDER BY session_id`).toEqual(
      before,
    );
    expect(await stale(db.sql)).toEqual(['s1 stretches totals']);
    expect(await refreshSessionInsight(db.sql)).toBe(1);
    expect(await stale(db.sql)).toEqual([]);
    expect(await differences(db.sql)).toEqual([]);
  });

  test('refreshes until no Session is stale', async () => {
    await using db = await database();
    for (let i = 0; i < 6; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- fixtures in order.
      await addSession(db.sql, { id: `s${String(i).padStart(2, '0')}`, requests: [i * 10] });
    }
    await price(db.sql);

    expect(await refreshSessionInsight(db.sql)).toBe(6);
    expect(await stale(db.sql)).toEqual([]);
  });

  test('stops once its budget has passed', async () => {
    await using db = await database();
    for (let i = 0; i < 6; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- fixtures in order.
      await addSession(db.sql, { id: `s${String(i).padStart(2, '0')}`, requests: [i * 10] });
    }
    await price(db.sql);
    let clock = 0;

    const refreshed = await refreshSessionInsight(db.sql, {
      budgetMs: 1,
      now: () => (clock += 1),
    });

    expect(refreshed).toBe(1);
    expect(await stale(db.sql)).toHaveLength(5);
  });

  test('forgets a Session that is gone, model totals included', async () => {
    await using db = await database();
    await linkedSession(db.sql);

    await db.sql`DELETE FROM projected_requests WHERE session_id = 's2'`;
    await db.sql`DELETE FROM projected_sessions WHERE session_id = 's2'`;
    await refreshSessionInsight(db.sql);

    const ids = await db.sql`
      SELECT session_id FROM insight.session_stretches
      UNION ALL SELECT session_id FROM insight.session_totals
    `;
    expect(ids.map(({ session_id }: { session_id: string }) => session_id)).toEqual(['s1', 's1']);
    expect(await modelTotals(db.sql, 's2')).toEqual([]);
    expect(await modelTotals(db.sql, 's1')).toHaveLength(1);
    expect(await differences(db.sql)).toEqual([]);
  });
});

// Each change alters what the rules give for s1, marks s1 stale for what it
// altered, and is in the views once refreshed.
// A Session's stored model totals as "model: requests, priced cost, unpriced".
const modelTotals = async (sql: SQL, session: string): Promise<string[]> =>
  (
    await sql`
      SELECT model, requests, priced_cost_usd, unpriced_requests
      FROM insight.session_model_totals WHERE session_id = ${session} ORDER BY model
    `
  ).map(
    (row: {
      model: string;
      priced_cost_usd: string | null;
      requests: string;
      unpriced_requests: string;
    }) =>
      `${row.model}: ${row.requests}, ${row.priced_cost_usd === null ? 'null' : Number(row.priced_cost_usd)}, ${row.unpriced_requests}`,
  );

describe('model totals', () => {
  test('the refresh fills them per model, and replaces them when requests change', async () => {
    await using db = await database();
    await price(db.sql);
    await addSession(db.sql, {
      id: 's1',
      inputTokens: 1_000_000,
      model: 'priced-model',
      outputTokens: 0,
      requests: [10, { at: 20, model: 'unpriced-model' }, 30],
    });
    expect(await modelTotals(db.sql, 's1')).toEqual([
      'priced-model: 2, 2000000, 0',
      'unpriced-model: 1, null, 1',
    ]);

    await addRequest(db.sql, 's1', 's1-late', 40);
    expect(await modelTotals(db.sql, 's1')).toEqual([
      'priced-model: 2, 2000000, 0',
      'unpriced-model: 1, null, 1',
    ]);
    await refreshSessionInsight(db.sql);

    expect(await modelTotals(db.sql, 's1')).toEqual([
      'priced-model: 3, 2000003, 0',
      'unpriced-model: 1, null, 1',
    ]);
    expect(await differences(db.sql)).toEqual([]);
  });

  test('a price change reprices them with the Session totals', async () => {
    await using db = await database();
    await price(db.sql);
    await addSession(db.sql, {
      id: 's1',
      inputTokens: 1_000_000,
      model: 'priced-model',
      outputTokens: 0,
      requests: [10, 20],
    });
    await price(db.sql, 3_000_000);

    expect(await modelTotals(db.sql, 's1')).toEqual(['priced-model: 2, 2000000, 0']);
    expect(await stale(db.sql)).toEqual(['s1 totals']);
    await refreshSessionInsight(db.sql);

    expect(await modelTotals(db.sql, 's1')).toEqual(['priced-model: 2, 6000000, 0']);
    expect(await differences(db.sql)).toEqual([]);
  });
});

describe('a change that alters a stored Session marks it stale', () => {
  const changes: [string, string, (sql: SQL, process: number) => Promise<unknown>][] = [
    [
      'a new request within its span',
      's1 stretches totals',
      (sql) => addRequest(sql, 's1', 's1-mid', 300),
    ],
    [
      'a request moved to another Session',
      's1 stretches totals',
      (sql) => sql`UPDATE projected_requests SET session_id = 's2' WHERE request_id = 's1-2'`,
    ],
    [
      'its working directory',
      's1 stretches totals',
      (sql) => sql`
        UPDATE projected_sessions SET first_cwd = '/elsewhere', last_cwd = '/elsewhere'
        WHERE session_id = 's1'
      `,
    ],
    [
      'its process ending earlier',
      's1 stretches',
      (sql, process) => sql`
        UPDATE harness_processes SET ended_at = ${at(300)} WHERE id = ${process}
      `,
    ],
    [
      'a second process starting beside it',
      's1 stretches',
      (sql) => sql`
        INSERT INTO harness_processes (
          system, harness, pid, started_at, ended_at, end_missed, cwd, peak_rss_bytes,
          last_seen_at, sent_at
        )
        SELECT system, harness, 200, ${at(100)}, ended_at, false, cwd, 0, last_seen_at, sent_at
        FROM harness_processes WHERE pid = 100
      `,
    ],
    [
      'its process gone',
      's1 stretches',
      (sql, process) => sql`
        WITH gone AS (DELETE FROM harness_process_samples WHERE process = ${process})
        DELETE FROM harness_processes WHERE id = ${process}
      `,
    ],
    [
      'its requests gone',
      's1 stretches totals',
      (sql) => sql`DELETE FROM projected_requests WHERE session_id = 's1'`,
    ],
    [
      'its Session row gone',
      's1 stretches totals',
      (sql) => sql`DELETE FROM projected_sessions WHERE session_id = 's1'`,
    ],
    [
      'a parser switch',
      's1 stretches totals',
      (sql) => sql`UPDATE current_parsers SET version = 2 WHERE harness = 'claude-code'`,
    ],
  ];

  for (const [name, marked, change] of changes) {
    test(name, async () => {
      await using db = await database();
      const process = await linkedSession(db.sql);
      const before = await computed(db.sql);

      await change(db.sql, process);

      expect(await computed(db.sql)).not.toEqual(before);
      expect(await stale(db.sql)).toContain(marked);
      await refreshSessionInsight(db.sql);
      expect(await differences(db.sql)).toEqual([]);
    });
  }

  test('a Vitals bucket that bounds a missed end', async () => {
    await using db = await database();
    await addProcess(db.sql, { end: 100, endMissed: true, pid: 100, start: 0 });
    await addSession(db.sql, { id: 's1', requests: [10, 50, 2000] });
    const before = await computed(db.sql);

    await db.sql`
      INSERT INTO vitals_rollups (
        system, bucket, samples, cpu_busy_min, cpu_busy_sum, cpu_busy_max, memory_used_min,
        memory_used_sum, memory_used_max, memory_total_max, load_1_min, load_1_sum, load_1_max,
        uptime_min, collector_cpu_sum, collector_cpu_max, collector_rss_sum, collector_rss_max
      )
      VALUES ('laptop-1', ${at(300)}, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0)
    `;

    expect(await computed(db.sql)).not.toEqual(before);
    expect(await stale(db.sql)).toEqual(['s1 stretches']);
    await refreshSessionInsight(db.sql);
    expect(await differences(db.sql)).toEqual([]);
  });

  test('readings the prune removes', async () => {
    await using db = await database();
    await addProcess(db.sql, { end: 600, pid: 100, start: 0 });
    await addSession(db.sql, { id: 's1', requests: [10, 200, 590] });
    const before = await computed(db.sql);

    await pruneVitals(db.sql, T0 + RAW_RETENTION_MS + 3600_000);

    expect(await computed(db.sql)).not.toEqual(before);
    expect(await stale(db.sql)).toEqual(['s1 stretches']);
    await refreshSessionInsight(db.sql);
    expect(await differences(db.sql)).toEqual([]);
  });
});

describe('a change marks only the Sessions it can alter', () => {
  test('a process sighted again marks the Sessions since its last sighting, not those long before', async () => {
    await using db = await database();
    const process = await addProcess(db.sql, { pid: 100, seenTo: 50_000, start: 0 });
    await addSession(db.sql, { id: 'early', requests: [10, 20] });
    await addSession(db.sql, { id: 'recent', requests: [49_900, 50_000] });
    await addSession(db.sql, { id: 'elsewhere', requests: [49_900, 50_000], system: 'server-1' });

    await db.sql`UPDATE harness_processes SET last_seen_at = ${at(50_060)} WHERE id = ${process}`;

    expect(await stale(db.sql)).toEqual(['recent stretches']);
  });

  test('a price change leaves the stretches stored', async () => {
    await using db = await database();
    await linkedSession(db.sql);

    await price(db.sql, 3_000_000);

    expect(await stale(db.sql)).toEqual(['s1 totals', 's2 totals']);
  });

  test('a new reading marks the Sessions whose requests span it', async () => {
    await using db = await database();
    const process = await addProcess(db.sql, { end: 9000, pid: 100, start: 0 });
    await addSession(db.sql, { id: 'spans', requests: [100, 3000] });
    await addSession(db.sql, { id: 'before', requests: [10, 20] });
    await addSession(db.sql, { id: 'after', requests: [8000, 8500] });

    await db.sql`
      INSERT INTO harness_process_samples (process, t, cpu_micros, rss_bytes)
      VALUES (${process}, ${at(1500.5)}, 0, 0)
    `;

    expect(await stale(db.sql)).toEqual(['spans stretches']);
  });
});

describe('more changes that alter a stored Session', () => {
  test('readings kept only as rollups, pruned', async () => {
    await using db = await database();
    const process = await addProcess(db.sql, { end: 900, pid: 100, readings: 'rollups', start: 0 });
    await addSession(db.sql, { id: 's1', requests: [10, 450, 890] });
    const before = await computed(db.sql);

    await db.sql`DELETE FROM harness_process_rollups WHERE process = ${process}`;

    expect(await computed(db.sql)).not.toEqual(before);
    expect(await stale(db.sql)).toEqual(['s1 stretches']);
    await refreshSessionInsight(db.sql);
    expect(await differences(db.sql)).toEqual([]);
  });

  test('a rollup of readings stored late', async () => {
    await using db = await database();
    const process = await addProcess(db.sql, {
      end: 900,
      pid: 100,
      readings: 'rollups',
      seenFrom: 800,
      seenTo: 900,
      start: 0,
    });
    await addSession(db.sql, { id: 's1', requests: [10, 450, 890] });
    const before = await computed(db.sql);

    await db.sql`
      INSERT INTO harness_process_rollups
        (process, bucket, samples, cpu_micros_min, cpu_micros_max, rss_min, rss_sum, rss_max)
      VALUES (${process}, date_bin('5 minutes', ${at(300)}::timestamptz, timestamptz '2000-01-01 00:00:00+00'),
              1, 0, 0, 0, 0, 0)
    `;

    expect(await computed(db.sql)).not.toEqual(before);
    expect(await stale(db.sql)).toEqual(['s1 stretches']);
    await refreshSessionInsight(db.sql);
    expect(await differences(db.sql)).toEqual([]);
  });

  test('a Vitals bucket pruned that bounded a missed end', async () => {
    await using db = await database();
    await addProcess(db.sql, { end: 100, endMissed: true, pid: 100, start: 0 });
    await addSession(db.sql, { id: 's1', requests: [10, 50, 2000] });
    await addSession(db.sql, { id: 'later', requests: [9000, 9100] });
    await db.sql`
      INSERT INTO vitals_rollups (
        system, bucket, samples, cpu_busy_min, cpu_busy_sum, cpu_busy_max, memory_used_min,
        memory_used_sum, memory_used_max, memory_total_max, load_1_min, load_1_sum, load_1_max,
        uptime_min, collector_cpu_sum, collector_cpu_max, collector_rss_sum, collector_rss_max
      )
      SELECT 'laptop-1', ${at(0)}::timestamptz + s * interval '1 second', 1, 1, 1, 1, 1, 1, 1, 1,
             1, 1, 1, 1, 0, 0, 0, 0
      FROM unnest(ARRAY[300, 6000]) AS s
    `;
    await refreshSessionInsight(db.sql);
    const before = await computed(db.sql);

    await db.sql`DELETE FROM vitals_rollups WHERE bucket = ${at(300)}`;

    expect(await computed(db.sql)).not.toEqual(before);
    expect(await stale(db.sql)).toEqual(['s1 stretches']);
    await refreshSessionInsight(db.sql);
    expect(await differences(db.sql)).toEqual([]);
  });

  test('a Session a delete is deriving again loses its stored rows and model totals, is hidden, and is marked once shown', async () => {
    await using db = await database();
    await linkedSession(db.sql);

    await db.sql`
      INSERT INTO rederiving_sessions (harness, system, source, session_id)
      VALUES ('claude-code', 'laptop-1', 'claude-code', 's1')
    `;
    const ids = await db.sql`
      SELECT session_id FROM insight.session_stretches
      UNION ALL SELECT session_id FROM insight.session_totals
    `;
    expect(ids.map(({ session_id }: { session_id: string }) => session_id)).toEqual(['s2', 's2']);
    const stored = await db.sql`
      SELECT session_id FROM stored_session_stretches
      UNION ALL SELECT session_id FROM stored_session_totals
    `;
    expect(stored.map(({ session_id }: { session_id: string }) => session_id)).toEqual([
      's2',
      's2',
    ]);
    const [{ storedModels }] = await db.sql`
      SELECT count(*)::int AS "storedModels" FROM stored_session_model_totals WHERE session_id = 's1'
    `;
    expect(storedModels).toBe(0);

    await db.sql`DELETE FROM rederiving_sessions`;

    expect(await stale(db.sql)).toEqual(['s1 stretches totals']);
    await refreshSessionInsight(db.sql);
    expect(await differences(db.sql)).toEqual([]);
  });
});

describe('rows stored before what makes them count', () => {
  test("a Session's row stored after its requests", async () => {
    await using db = await database();
    await linkedSession(db.sql);
    const [row] = await db.sql`SELECT * FROM projected_sessions WHERE session_id = 's1'`;
    await db.sql`DELETE FROM projected_sessions WHERE session_id = 's1'`;
    await refreshSessionInsight(db.sql);
    const before = await computed(db.sql);

    await db.sql`INSERT INTO projected_sessions ${db.sql(row)}`;

    expect(await computed(db.sql)).not.toEqual(before);
    expect(await stale(db.sql)).toEqual(['s1 stretches totals']);
    await refreshSessionInsight(db.sql);
    expect(await differences(db.sql)).toEqual([]);
  });

  test("a Harness's first parser version", async () => {
    await using db = await database();
    await linkedSession(db.sql);
    await db.sql`DELETE FROM current_parsers`;
    await refreshSessionInsight(db.sql);
    const before = await computed(db.sql);

    await db.sql`INSERT INTO current_parsers (harness, version) VALUES ('claude-code', 1)`;

    expect(await computed(db.sql)).not.toEqual(before);
    expect(await stale(db.sql)).toEqual(['s1 stretches totals', 's2 stretches totals']);
    await refreshSessionInsight(db.sql);
    expect(await differences(db.sql)).toEqual([]);
  });
});

describe('the price table', () => {
  const entry: PriceEntry = {
    contextWindow: 100_000,
    input: 1,
    model: 'priced-model',
    output: 2,
    validFrom: '2020-01-01',
  };

  test('loaded again unchanged marks no Session', async () => {
    await using db = await database();
    await syncPrices(db.sql, { bundled: [entry], configured: [] });
    await addSession(db.sql, { id: 's1', model: 'priced-model', requests: [10] });

    await syncPrices(db.sql, { bundled: [entry], configured: [] });

    expect(await stale(db.sql)).toEqual([]);
  });

  test("loaded with a changed price marks every Session's totals", async () => {
    await using db = await database();
    await syncPrices(db.sql, { bundled: [entry], configured: [] });
    await addSession(db.sql, { id: 's1', model: 'priced-model', requests: [10] });

    await syncPrices(db.sql, { bundled: [{ ...entry, input: 3 }], configured: [] });

    expect(await stale(db.sql)).toEqual(['s1 totals']);
  });
});

// What a refresh says: the error it throws, or how many Sessions it refreshed.
const outcome = async (
  sql: SQL,
  options?: Parameters<typeof refreshSessionInsight>[1],
): Promise<string> => {
  try {
    return `refreshed ${String(await refreshSessionInsight(sql, options))}`;
  } catch (error) {
    return String(error);
  }
};

describe('a Session whose refresh fails', () => {
  test('holds up no other, is named, and is left after 3 tries until marked again', async () => {
    await using db = await database();
    await price(db.sql);
    await addSession(db.sql, { id: 'poison', model: 'priced-model', requests: [20] });
    await addSession(db.sql, { id: 's1', model: 'priced-model', requests: [10] });
    await db.sql`
      CREATE FUNCTION refuse_poison() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.session_id = 'poison' THEN RAISE EXCEPTION 'poisoned'; END IF;
        RETURN NEW;
      END
      $$
    `;
    await db.sql`
      CREATE TRIGGER refuse_poison BEFORE INSERT ON stored_session_totals
        FOR EACH ROW EXECUTE FUNCTION refuse_poison()
    `;
    await price(db.sql, 3_000_000);

    expect(await outcome(db.sql)).toMatch(/poison: .*poisoned/u);
    expect(await stale(db.sql)).toEqual(['poison totals']);
    expect(await outcome(db.sql)).toMatch(/poison/u);
    expect(await outcome(db.sql)).toMatch(/poison/u);
    expect(await outcome(db.sql)).toBe('refreshed 0');

    await addRequest(db.sql, 'poison', 'poison-late', 30);

    expect(await outcome(db.sql)).toMatch(/poison/u);
    expect(await outcome(db.sql)).toMatch(/poison/u);
    expect(await outcome(db.sql)).toMatch(/poison/u);
    expect(await outcome(db.sql)).toBe('refreshed 0');

    // A price change marks every Session's totals through a range, not by key.
    await price(db.sql, 4_000_000);

    expect(await outcome(db.sql)).toMatch(/poison/u);
  });
});

// How many times each stale Session's refresh has failed.
const attempts = (sql: SQL) =>
  sql`SELECT session_id, attempts FROM stale_sessions ORDER BY session_id`;

describe('a Session whose refresh exceeds the statement timeout', () => {
  // Stands in for the Hub's STATEMENT_TIMEOUT_MS, set the way openDatabase sets it: well
  // under the trigger's 2 s sleep, and far above any other statement here, even on a slow runner.
  const STATEMENT_TIMEOUT_MS = 1000;
  const TEST_TIMEOUT_MS = 15_000;
  const timeout =
    /Could not refresh 1 Session\(s\): claude-code laptop-1 slow: canceling statement due to statement timeout$/u;

  // Two stale Sessions, s1 and slow, whose latest requests are at the given
  // seconds; storing slow's totals sleeps past the statement timeout.
  const slowAndHealthy = async (db: Db, latest: { s1: number; slow: number }) => {
    await addSession(db.sql, { id: 's1', requests: [10] });
    await addSession(db.sql, { id: 'slow', requests: [20] });
    await db.sql`
      CREATE FUNCTION delay_session_totals() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_sleep(2);
        RETURN NEW;
      END
      $$
    `;
    await db.sql`
      CREATE TRIGGER delay_slow_session BEFORE INSERT ON stored_session_totals
        FOR EACH ROW WHEN (NEW.session_id = 'slow') EXECUTE FUNCTION delay_session_totals()
    `;
    await addRequest(db.sql, 's1', 's1-late', latest.s1);
    await addRequest(db.sql, 'slow', 'slow-late', latest.slow);
    return new SQL({ connection: { statement_timeout: STATEMENT_TIMEOUT_MS }, url: db.url.href });
  };

  test(
    'fails, is named, and is left after 3 tries until marked again',
    async () => {
      await using db = await database();
      // s1 is picked first, so slow's failure counts on slow, not on the first Session picked;
      // s2 is picked after slow, so the timeout holds up no Session behind it.
      await addSession(db.sql, { id: 's2', requests: [5] });
      await using timed = await slowAndHealthy(db, { s1: 25, slow: 21 });
      await addRequest(db.sql, 's2', 's2-late', 15);

      const first = await outcome(timed);
      expect(
        await db.sql`
      SELECT session_id, requests::int AS requests FROM insight.session_totals ORDER BY session_id
    `,
      ).toEqual([
        { requests: 2, session_id: 's1' },
        { requests: 2, session_id: 's2' },
        { requests: 1, session_id: 'slow' },
      ]);
      expect(first).toMatch(timeout);
      expect(await attempts(db.sql)).toEqual([{ attempts: 1, session_id: 'slow' }]);

      expect(await outcome(timed)).toMatch(timeout);
      expect(await outcome(timed)).toMatch(timeout);
      expect(await attempts(db.sql)).toEqual([{ attempts: 3, session_id: 'slow' }]);
      expect(await outcome(timed)).toBe('refreshed 0');

      await addRequest(db.sql, 'slow', 'slow-again', 22);

      expect(await outcome(timed)).toMatch(timeout);
      expect(await attempts(db.sql)).toEqual([{ attempts: 1, session_id: 'slow' }]);
    },
    TEST_TIMEOUT_MS,
  );

  // The Hub's budget is shorter than its statement timeout, so a run ends right
  // after the Session that timed out; the Sessions it left must not pay for it.
  test(
    'ends a run whose budget it spent without counting against the Sessions it left',
    async () => {
      await using db = await database();
      await using timed = await slowAndHealthy(db, { s1: 11, slow: 21 });

      expect(await outcome(timed, { budgetMs: 0 })).toMatch(timeout);
      expect(await attempts(db.sql)).toEqual([
        { attempts: 0, session_id: 's1' },
        { attempts: 1, session_id: 'slow' },
      ]);
      // s1 has failed fewer times, so the next run takes it before slow.
      expect(await outcome(timed, { budgetMs: 0 })).toBe('refreshed 1');
      expect(await outcome(timed, { budgetMs: 0 })).toMatch(timeout);
      expect(await outcome(timed, { budgetMs: 0 })).toMatch(timeout);
      expect(await attempts(db.sql)).toEqual([{ attempts: 3, session_id: 'slow' }]);
      expect(await outcome(timed, { budgetMs: 0 })).toBe('refreshed 0');
    },
    TEST_TIMEOUT_MS,
  );
});

describe('the refresh order', () => {
  test('stores the Sessions with the latest requests first', async () => {
    await using db = await database();
    for (let i = 0; i < 2; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- fixtures in order.
      await addSession(db.sql, { id: `s${String(i).padStart(2, '0')}`, requests: [i * 10] });
    }
    await price(db.sql);

    await refreshSessionInsight(db.sql, { budgetMs: 0 });

    expect(await stale(db.sql)).toEqual(['s00 totals']);
  });
});

// A second connection, one transaction at a time, standing for a writer that
// commits after a parse and a refresh ran beside it.
const writer = (url: URL) => new SQL({ max: 1, url: url.href });

describe('a change committed while a refresh runs beside it', () => {
  test('a process stored as a new Session is parsed and refreshed', async () => {
    await using db = await database();
    const w = writer(db.url);
    await w`BEGIN`;
    await w`
      INSERT INTO harness_processes (system, harness, pid, started_at, ended_at, end_missed, cwd,
        peak_rss_bytes, last_seen_at, sent_at)
      VALUES ('laptop-1', 'claude-code', 100, ${at(0)}, ${at(600)}, false, ${CWD}, 0, ${at(300)}, ${at(600)})
    `;
    await addSession(db.sql, { id: 's1', requests: [10, 200, 590] });
    await w`COMMIT`;
    await w.close();

    await refreshSessionInsight(db.sql);

    expect(await differences(db.sql)).toEqual([]);
  });

  test('a process stored as an old Session gains requests that are refreshed', async () => {
    await using db = await database();
    await addSession(db.sql, { id: 's1', requests: [-86_400] });
    const w = writer(db.url);
    await w`BEGIN`;
    await w`
      INSERT INTO harness_processes (system, harness, pid, started_at, ended_at, end_missed, cwd,
        peak_rss_bytes, last_seen_at, sent_at)
      VALUES ('laptop-1', 'claude-code', 100, ${at(0)}, ${at(600)}, false, ${CWD}, 0, ${at(300)}, ${at(600)})
    `;
    await addRequest(db.sql, 's1', 's1-a', 10);
    await addRequest(db.sql, 's1', 's1-b', 590);
    await refreshSessionInsight(db.sql);
    await w`COMMIT`;
    await w.close();

    await refreshSessionInsight(db.sql);

    expect(await differences(db.sql)).toEqual([]);
  });

  test('a price change as a new Session is parsed and refreshed', async () => {
    await using db = await database();
    await price(db.sql);
    const w = writer(db.url);
    await w`BEGIN`;
    await w`UPDATE model_prices SET input_per_mtok = 5000000 WHERE model = 'priced-model'`;
    await addSession(db.sql, { id: 's1', model: 'priced-model', requests: [10, 200] });
    await w`COMMIT`;
    await w.close();

    await refreshSessionInsight(db.sql);

    expect(await differences(db.sql)).toEqual([]);
  });

  test('a request stored while the refresh holds its Session is refreshed later', async () => {
    await using db = await database();
    await linkedSession(db.sql);
    await db.sql`
      SELECT mark_sessions_stale(ARRAY['claude-code'], ARRAY['laptop-1'], ARRAY['claude-code'],
                                 ARRAY['s1'], true, true)
    `;
    const w = writer(db.url);
    await w`BEGIN`;
    await addRequest(w, 's1', 's1-late', 400);
    await refreshSessionInsight(db.sql, { budgetMs: 0 });
    await w`COMMIT`;
    await w.close();

    await refreshSessionInsight(db.sql);

    expect(await differences(db.sql)).toEqual([]);
  });
});

test('a database migrated to version 21 refreshes once migrated to the latest', async () => {
  await using db = await testDatabase();
  await migrate(
    db.sql,
    MIGRATIONS.filter((m) => m.version <= 21),
  );
  await db.sql`INSERT INTO systems (name, last_seen_at) VALUES ('laptop-1', now())`;
  await addSession(db.sql, { id: 's1', requests: [10, 20] });

  await migrate(db.sql);
  await price(db.sql);

  expect(await refreshSessionInsight(db.sql)).toBe(1);
  expect(await differences(db.sql)).toEqual([]);
});

test('a database migrated to version 31 has model totals beside its Session totals once migrated to the latest', async () => {
  await using db = await testDatabase();
  await migrate(
    db.sql,
    MIGRATIONS.filter((m) => m.version <= 31),
  );
  await db.sql`INSERT INTO systems (name, last_seen_at) VALUES ('laptop-1', now())`;
  await price(db.sql);
  await addSession(db.sql, { id: 's1', model: 'priced-model', requests: [10, 20] });
  expect(await refreshSessionInsight(db.sql)).toBe(0);

  await migrate(db.sql);

  // Only migration 48, which changes which price applies, marks the totals.
  expect(await stale(db.sql)).toEqual(['s1 totals']);
  expect(await modelTotals(db.sql, 's1')).toEqual(['priced-model: 2, 10, 0']);
  const [{ sessions, models }] = await db.sql`
    SELECT (SELECT sum(requests) FROM insight.session_totals)::int AS sessions,
           (SELECT sum(requests) FROM insight.session_model_totals)::int AS models
  `;
  expect(models).toBe(sessions);
  expect(await differences(db.sql)).toEqual([]);
});

test('a stored Session that insight.sessions no longer lists is marked for refresh when migrated to the latest', async () => {
  await using db = await testDatabase();
  await migrate(
    db.sql,
    MIGRATIONS.filter((m) => m.version <= 31),
  );
  await db.sql`INSERT INTO systems (name, last_seen_at) VALUES ('laptop-1', now())`;
  await price(db.sql);
  await addSession(db.sql, { id: 's1', model: 'priced-model', requests: [10, 20] });
  expect(await refreshSessionInsight(db.sql)).toBe(0);
  await db.sql`
    INSERT INTO stored_session_totals (harness, system, source, session_id, requests,
      input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, unpriced_requests)
    VALUES ('claude-code', 'laptop-1', 'personal', 'unlisted', 1, 0, 0, 0, 0, 0)
  `;

  await migrate(db.sql);

  // Migration 48 marks every Session's totals, s1's included.
  expect(await stale(db.sql)).toEqual(['s1 totals', 'unlisted totals']);
  await refreshSessionInsight(db.sql);
  expect(await differences(db.sql)).toEqual([]);
});
