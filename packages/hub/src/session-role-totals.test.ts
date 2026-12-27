import { beforeAll, expect, test } from 'bun:test';

import type { SQL } from 'bun';

import { refreshSessionInsight } from './stored-insight.ts';
import { migratedDatabase, plainRows, startTestServer } from './testing/postgres.ts';
import { timeline } from './testing/timeline.ts';
import { deleteTranscripts } from './transcripts.ts';

beforeAll(startTestServer, 60_000);

const { addSession } = timeline(Date.parse('2026-10-01T12:00:00Z'));

const setup = (sql: SQL) => sql`
  INSERT INTO systems (name, last_seen_at) VALUES ('laptop-1', now());
  INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
  VALUES ('priced-model', '2020-01-01', 'bundled', 1000000, 2000000, 100000);
`;

type RoleTotal = {
  cost_usd: number | null;
  priced_cost_usd: number | null;
  requests: number;
  role_class: 'delegated' | 'main' | 'review';
  seat: string | null;
  unpriced_requests: number;
};

const roleTotals = (sql: SQL) =>
  plainRows<RoleTotal>(sql`
    SELECT role_class, seat, requests::int, cost_usd::float8, priced_cost_usd::float8,
           unpriced_requests::int
    FROM insight.session_role_totals WHERE session_id = 's1'
    ORDER BY role_class, seat
  `);

const subagentRoles = (sql: SQL) =>
  plainRows(sql`
    SELECT agent_id, effective_role, effective_seat, role_class
    FROM insight.subagents WHERE session_id = 's1' ORDER BY agent_id
  `);

const roleCounts = async (sql: SQL) =>
  (await roleTotals(sql)).map(({ role_class, seat, requests }) => ({ requests, role_class, seat }));

const staleTotals = (sql: SQL) =>
  plainRows(sql`SELECT session_id, stretches, totals FROM stale_sessions ORDER BY session_id`);

const s1Totals = [{ session_id: 's1', stretches: false, totals: true }];

const sessionWithSpawn = async (sql: SQL, spawningCall: string) => {
  await setup(sql).simple();
  await addSession(sql, {
    id: 's1',
    requests: [10],
    subagents: [
      { agentId: 'a1', requests: [20] },
      { agentId: 'a2', requests: [30] },
    ],
    toolCalls: [{ agentId: 'a1', at: 20, name: 'Agent' }],
  });
  await sql`
    UPDATE projected_subagents SET role = 'review', seat = 'breaker', role_source = 'tag'
    WHERE agent_id = 'a1'
  `;
  await sql`UPDATE projected_subagents SET tool_use_id = ${spawningCall} WHERE agent_id = 'a2'`;
  await refreshSessionInsight(sql);
};

const parentOf = async (sql: SQL, agentId: string) => {
  const [row]: { parent_agent_id: string | null }[] = await sql`
    SELECT parent_agent_id FROM insight.subagents WHERE agent_id = ${agentId}
  `;
  return row?.parent_agent_id;
};

const spawningAgents = (sql: SQL) =>
  plainRows<{ agent_id: string; parser_version: number; spawning_agent_id: string | null }>(sql`
    SELECT parser_version, agent_id, spawning_agent_id
    FROM projected_subagents ORDER BY parser_version, agent_id
  `);

const executedPlan = async (sql: SQL, query: string) => {
  const rows: { 'QUERY PLAN': string }[] = await sql.unsafe(
    `EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF) ${query}`,
  );
  return rows.map((row) => row['QUERY PLAN']).join('\n');
};

test('untagged main and subagent classify as main/delegated and preserve priced subtotals beside unpriced requests', async () => {
  await using db = await migratedDatabase();
  await setup(db.sql).simple();
  await addSession(db.sql, {
    id: 's1',
    model: 'priced-model',
    requests: [10, { at: 20, model: 'unpriced-model' }],
    subagents: [{ agentId: 'a1', requests: [30, { at: 40, model: 'unpriced-model' }] }],
  });

  expect(
    await plainRows(
      db.sql`SELECT effective_role, effective_seat, role_class FROM insight.sessions`,
    ),
  ).toEqual([{ effective_role: null, effective_seat: null, role_class: 'main' }]);
  expect(await subagentRoles(db.sql)).toEqual([
    { agent_id: 'a1', effective_role: null, effective_seat: null, role_class: 'delegated' },
  ]);
  expect(await roleTotals(db.sql)).toEqual([
    {
      cost_usd: null,
      priced_cost_usd: 5,
      requests: 2,
      role_class: 'delegated',
      seat: null,
      unpriced_requests: 1,
    },
    {
      cost_usd: null,
      priced_cost_usd: 5,
      requests: 2,
      role_class: 'main',
      seat: null,
      unpriced_requests: 1,
    },
  ]);
});

test('review Sessions propagate seats to untagged subagents, preamble-only reviews keep null seats, and non-review seats are not inherited', async () => {
  await using db = await migratedDatabase();
  await setup(db.sql).simple();
  await addSession(db.sql, {
    id: 's1',
    requests: [10],
    subagents: [
      { agentId: 'a1', requests: [20] },
      { agentId: 'a2', requests: [30] },
      { agentId: 'a3', requests: [40] },
      { agentId: 'a4', parentAgentId: 'a3', requests: [50] },
    ],
  });
  await db.sql`
    UPDATE projected_sessions SET role = 'review', seat = 'architect', role_source = 'tag'
    WHERE session_id = 's1';
    UPDATE projected_subagents SET role = 'review', role_source = 'preamble' WHERE agent_id = 'a2';
    UPDATE projected_subagents SET role = 'implementation', seat = 'stray', role_source = 'tag'
    WHERE agent_id = 'a3';
  `.simple();

  expect(await subagentRoles(db.sql)).toEqual([
    { agent_id: 'a1', effective_role: 'review', effective_seat: 'architect', role_class: 'review' },
    { agent_id: 'a2', effective_role: 'review', effective_seat: null, role_class: 'review' },
    {
      agent_id: 'a3',
      effective_role: 'implementation',
      effective_seat: null,
      role_class: 'delegated',
    },
    {
      agent_id: 'a4',
      effective_role: 'implementation',
      effective_seat: null,
      role_class: 'delegated',
    },
  ]);
  await refreshSessionInsight(db.sql);
  expect(await roleCounts(db.sql)).toEqual([
    { requests: 2, role_class: 'delegated', seat: null },
    { requests: 2, role_class: 'review', seat: 'architect' },
    { requests: 1, role_class: 'review', seat: null },
  ]);
});

test('nested subagents inherit the nearest tagged ancestor role in both views and stored splits, including deep chains', async () => {
  await using db = await migratedDatabase();
  await setup(db.sql).simple();
  // Role above a role: the walk from a1 stops at a2 so a3 counts under a2.
  await addSession(db.sql, {
    id: 's1',
    requests: [10],
    subagents: [
      { agentId: 'a1', requests: [20] },
      { agentId: 'a2', parentAgentId: 'a1', requests: [30, 31] },
      { agentId: 'a3', parentAgentId: 'a2', requests: [40, 41, 42, 43] },
    ],
  });
  await db.sql`
    UPDATE projected_subagents SET role = 'implementation', role_source = 'tag' WHERE agent_id = 'a1';
    UPDATE projected_subagents SET role = 'review', seat = 'verifier', role_source = 'tag' WHERE agent_id = 'a2';
  `.simple();
  expect(await subagentRoles(db.sql)).toEqual([
    {
      agent_id: 'a1',
      effective_role: 'implementation',
      effective_seat: null,
      role_class: 'delegated',
    },
    { agent_id: 'a2', effective_role: 'review', effective_seat: 'verifier', role_class: 'review' },
    { agent_id: 'a3', effective_role: 'review', effective_seat: 'verifier', role_class: 'review' },
  ]);
  await refreshSessionInsight(db.sql);
  expect(await roleCounts(db.sql)).toEqual([
    { requests: 1, role_class: 'delegated', seat: null },
    { requests: 1, role_class: 'main', seat: null },
    { requests: 6, role_class: 'review', seat: 'verifier' },
  ]);

  // A 300-deep chain inherits from its top in both views and stored split.
  await using deep = await migratedDatabase();
  await setup(deep.sql).simple();
  const depth = 300;
  await addSession(deep.sql, {
    id: 's1',
    requests: [10],
    subagents: Array.from({ length: depth }, (_, i) => ({
      agentId: `a${String(i + 1).padStart(3, '0')}`,
      ...(i === 0 ? {} : { parentAgentId: `a${String(i).padStart(3, '0')}` }),
      requests: [20 + i],
    })),
  });
  await deep.sql`
    UPDATE projected_subagents SET role = 'review', seat = 'breaker', role_source = 'tag'
    WHERE agent_id = 'a001'
  `;
  expect(
    await plainRows(deep.sql`
      SELECT effective_role, effective_seat, role_class, count(*)::int AS subagents
      FROM insight.subagents WHERE session_id = 's1'
      GROUP BY effective_role, effective_seat, role_class
    `),
  ).toEqual([
    { effective_role: 'review', effective_seat: 'breaker', role_class: 'review', subagents: depth },
  ]);
  await refreshSessionInsight(deep.sql);
  expect(await roleCounts(deep.sql)).toEqual([
    { requests: 1, role_class: 'main', seat: null },
    { requests: depth, role_class: 'review', seat: 'breaker' },
  ]);
});

test('parent-agent cycles and missing parent subagents fall back to the main conversation role', async () => {
  await using db = await migratedDatabase();
  await setup(db.sql).simple();
  await addSession(db.sql, {
    id: 's1',
    requests: [10],
    subagents: [
      { agentId: 'a1', parentAgentId: 'a2', requests: [20] },
      { agentId: 'a2', parentAgentId: 'a1', requests: [30] },
      { agentId: 'a3', parentAgentId: 'unheld', requests: [40] },
    ],
  });
  await db.sql`
    UPDATE projected_sessions SET role = 'review', seat = 'verifier', role_source = 'tag'
    WHERE session_id = 's1'
  `;

  expect(await subagentRoles(db.sql)).toEqual([
    { agent_id: 'a1', effective_role: 'review', effective_seat: 'verifier', role_class: 'review' },
    { agent_id: 'a2', effective_role: 'review', effective_seat: 'verifier', role_class: 'review' },
    { agent_id: 'a3', effective_role: 'review', effective_seat: 'verifier', role_class: 'review' },
  ]);
  await refreshSessionInsight(db.sql);
  expect(await roleCounts(db.sql)).toEqual([
    { requests: 4, role_class: 'review', seat: 'verifier' },
  ]);
});

test('requests with no subagent row inherit untagged, review-with-seat, and review-without-seat main roles', async () => {
  await using db = await migratedDatabase();
  await setup(db.sql).simple();
  await addSession(db.sql, { id: 's1', requests: [10, { agentId: 'ghost', at: 20 }] });
  expect(await subagentRoles(db.sql)).toEqual([]);

  for (const [role, seat, expected] of [
    [
      null,
      null,
      [
        { requests: 1, role_class: 'delegated', seat: null },
        { requests: 1, role_class: 'main', seat: null },
      ],
    ],
    ['review', 'verifier', [{ requests: 2, role_class: 'review', seat: 'verifier' }]],
    ['review', null, [{ requests: 2, role_class: 'review', seat: null }]],
  ] satisfies [
    string | null,
    string | null,
    { requests: number; role_class: RoleTotal['role_class']; seat: string | null }[],
  ][]) {
    // oxlint-disable-next-line no-await-in-loop -- sequential role updates on one Session.
    await db.sql`
      UPDATE projected_sessions SET role = ${role}, seat = ${seat}, role_source = 'tag'
      WHERE session_id = 's1'
    `;
    // oxlint-disable-next-line no-await-in-loop -- refresh after update.
    await refreshSessionInsight(db.sql);
    // oxlint-disable-next-line no-await-in-loop -- verify refreshed totals.
    expect(await roleCounts(db.sql)).toEqual(expected);
  }
});

test('subagent insert, role update, and delete mark Session totals stale (ignoring old parser versions)', async () => {
  await using db = await migratedDatabase();
  await setup(db.sql).simple();
  await addSession(db.sql, { id: 's1', requests: [10] });

  await db.sql`
    INSERT INTO projected_subagents (harness, parser_version, system, source, session_id, agent_id)
    SELECT harness, parser_version, system, source, session_id, 'a1'
    FROM projected_sessions WHERE session_id = 's1'
  `;
  expect(await staleTotals(db.sql)).toEqual(s1Totals);
  await refreshSessionInsight(db.sql);

  await addSession(db.sql, { id: 's2', requests: [10], subagentRequests: [20] });
  await db.sql`
    UPDATE projected_subagents SET role = 'review', seat = 'breaker', role_source = 'tag'
    WHERE session_id = 's2' AND agent_id = 'a1'
  `;
  expect(await staleTotals(db.sql)).toEqual([{ session_id: 's2', stretches: false, totals: true }]);
  expect(await refreshSessionInsight(db.sql)).toBe(1);
  expect(
    await plainRows(db.sql`
      SELECT role_class, seat, requests::int FROM insight.session_role_totals
      WHERE session_id = 's2' ORDER BY role_class, seat
    `),
  ).toEqual([
    { requests: 1, role_class: 'main', seat: null },
    { requests: 1, role_class: 'review', seat: 'breaker' },
  ]);

  await db.sql`DELETE FROM projected_subagents WHERE session_id = 's2' AND agent_id = 'a1'`;
  expect(await staleTotals(db.sql)).toEqual([{ session_id: 's2', stretches: false, totals: true }]);

  // Deleting an old parser version's subagent marks nothing.
  await db.sql`UPDATE current_parsers SET version = 2`;
  await refreshSessionInsight(db.sql);
  await db.sql`DELETE FROM projected_subagents WHERE session_id = 's1' AND agent_id = 'a1'`;
  expect(await staleTotals(db.sql)).toEqual([]);
});

test('spawning tool calls resolve parent_agent_id in either arrival order, while an explicit parent_agent_id wins', async () => {
  await using db = await migratedDatabase();
  await sessionWithSpawn(db.sql, 'late-spawn');
  expect(await parentOf(db.sql, 'a2')).toBeNull();

  // Subagent inserted after an already-held spawning call resolves immediately.
  await db.sql`
    INSERT INTO projected_subagents (
      harness, parser_version, system, source, session_id, agent_id, tool_use_id
    )
    SELECT harness, parser_version, system, source, session_id, 'a3', 's1-call-0'
    FROM projected_sessions WHERE session_id = 's1'
  `;
  expect(await parentOf(db.sql, 'a3')).toBe('a1');
  expect(await staleTotals(db.sql)).toEqual(s1Totals);
  await refreshSessionInsight(db.sql);

  // Spawning call inserted after its subagent resolves parent and marks Session stale.
  await db.sql`
    INSERT INTO projected_tool_calls (
      harness, parser_version, system, source, session_id, agent_id, call_id, at,
      kind, name, generation, byte_offset
    )
    SELECT harness, parser_version, system, source, session_id, agent_id, 'late-spawn', at,
           kind, name, generation, byte_offset
    FROM projected_tool_calls WHERE call_id = 's1-call-0'
  `;
  expect(await parentOf(db.sql, 'a2')).toBe('a1');
  expect(await staleTotals(db.sql)).toEqual(s1Totals);
  await refreshSessionInsight(db.sql);
  expect(await roleCounts(db.sql)).toEqual([
    { requests: 1, role_class: 'main', seat: null },
    { requests: 2, role_class: 'review', seat: 'breaker' },
  ]);

  // Explicit parent_agent_id overrides the spawning call's caller.
  await db.sql`
    UPDATE projected_subagents SET role = 'implementation', seat = NULL, role_source = 'tag'
    WHERE agent_id = 'a3';
    INSERT INTO projected_subagents (
      harness, parser_version, system, source, session_id, agent_id, parent_agent_id, tool_use_id
    )
    SELECT harness, parser_version, system, source, session_id, 'a4', 'a3', 's1-call-0'
    FROM projected_sessions WHERE session_id = 's1';
  `.simple();
  expect(await spawningAgents(db.sql)).toContainEqual({
    agent_id: 'a4',
    parser_version: 1,
    spawning_agent_id: 'a1',
  });
  expect(await parentOf(db.sql, 'a4')).toBe('a3');
});

test('moving, renaming, or deleting a spawning tool call updates parent_agent_id and marks the Session stale (ignoring old parser versions)', async () => {
  await using db = await migratedDatabase();
  await sessionWithSpawn(db.sql, 's1-call-0');
  await db.sql`
    INSERT INTO projected_subagents (harness, parser_version, system, source, session_id, agent_id)
    SELECT harness, parser_version, system, source, session_id, 'a3'
    FROM projected_sessions WHERE session_id = 's1'
  `;
  await refreshSessionInsight(db.sql);

  // Moving call to another subagent updates parent.
  await db.sql`UPDATE projected_tool_calls SET agent_id = 'a3' WHERE call_id = 's1-call-0'`;
  expect(await parentOf(db.sql, 'a2')).toBe('a3');
  expect(await staleTotals(db.sql)).toEqual(s1Totals);
  await refreshSessionInsight(db.sql);

  // Moving call to main conversation clears parent.
  await db.sql`UPDATE projected_tool_calls SET agent_id = NULL WHERE call_id = 's1-call-0'`;
  expect(await parentOf(db.sql, 'a2')).toBeNull();
  expect(await staleTotals(db.sql)).toEqual(s1Totals);
  await refreshSessionInsight(db.sql);

  // Restore to a1, then renaming call_id clears parent and marks stale.
  await db.sql`UPDATE projected_tool_calls SET agent_id = 'a1' WHERE call_id = 's1-call-0'`;
  await refreshSessionInsight(db.sql);
  await db.sql`UPDATE projected_tool_calls SET call_id = 's1-call-moved' WHERE call_id = 's1-call-0'`;
  expect(await parentOf(db.sql, 'a2')).toBeNull();
  expect(await staleTotals(db.sql)).toEqual(s1Totals);

  // Restore id, then deleting clears parent and marks stale.
  await db.sql`UPDATE projected_tool_calls SET call_id = 's1-call-0' WHERE call_id = 's1-call-moved'`;
  await refreshSessionInsight(db.sql);
  await db.sql`DELETE FROM projected_tool_calls WHERE call_id = 's1-call-0'`;
  expect(await parentOf(db.sql, 'a2')).toBeNull();
  expect(await staleTotals(db.sql)).toEqual(s1Totals);

  // Deleting an old parser version's spawning call marks nothing.
  await using oldVer = await migratedDatabase();
  await sessionWithSpawn(oldVer.sql, 's1-call-0');
  await oldVer.sql`UPDATE current_parsers SET version = 2`;
  await refreshSessionInsight(oldVer.sql);
  await oldVer.sql`DELETE FROM projected_tool_calls WHERE call_id = 's1-call-0'`;
  expect(await staleTotals(oldVer.sql)).toEqual([]);
});

test('starting re-derivation forgets the stored role split with the Session totals', async () => {
  await using db = await migratedDatabase();
  await setup(db.sql).simple();
  await addSession(db.sql, { id: 's1', requests: [10], subagentRequests: [20] });

  await db.sql`
    INSERT INTO rederiving_sessions (harness, system, source, session_id)
    SELECT harness, system, source, session_id FROM insight.sessions WHERE session_id = 's1'
  `;

  expect(await roleCounts(db.sql)).toEqual([]);
  expect(await plainRows(db.sql`SELECT * FROM stored_session_role_totals`)).toEqual([]);
});

test('insight.subagents hides the held subagents of a Session being derived again, and no other', async () => {
  await using db = await migratedDatabase();
  await setup(db.sql).simple();
  await addSession(db.sql, { id: 's1', requests: [10], subagentRequests: [20] });
  await addSession(db.sql, { id: 's2', requests: [10], subagentRequests: [30] });
  const shown = () =>
    plainRows(db.sql`SELECT session_id, agent_id FROM insight.subagents ORDER BY session_id`);
  const s1 = { agent_id: 'a1', session_id: 's1' };
  const s2 = { agent_id: 'a1', session_id: 's2' };
  expect(await shown()).toEqual([s1, s2]);

  await db.sql`
    INSERT INTO rederiving_sessions (harness, system, source, session_id)
    SELECT harness, system, source, session_id FROM insight.sessions WHERE session_id = 's1'
  `;
  expect(await shown()).toEqual([s2]);

  await db.sql`DELETE FROM rederiving_sessions`;
  expect(await shown()).toEqual([s1, s2]);
});

test('parser versions isolate subagent views and spawning call attribution', async () => {
  await using db = await migratedDatabase();
  await sessionWithSpawn(db.sql, 'unheld-call');
  await db.sql`
    INSERT INTO projected_sessions (
      harness, parser_version, system, source, session_id, path, started_at, ended_at, role, seat,
      role_source
    )
    SELECT harness, 2, system, source, session_id, path, started_at, ended_at,
           'review', 'architect', 'tag'
    FROM projected_sessions WHERE session_id = 's1';
    INSERT INTO projected_tool_calls (
      harness, parser_version, system, source, session_id, agent_id, call_id, at,
      kind, name, generation, byte_offset
    )
    SELECT harness, 2, system, source, session_id, 'rebuilt-caller', call_id, at,
           kind, name, generation, byte_offset
    FROM projected_tool_calls WHERE call_id = 's1-call-0';
    INSERT INTO projected_subagents (
      harness, parser_version, system, source, session_id, agent_id, tool_use_id
    )
    SELECT harness, v, system, source, session_id, 'spawned-' || v, 's1-call-0'
    FROM projected_sessions, (VALUES (2), (1)) AS versions (v)
    WHERE session_id = 's1' AND parser_version = 1;
    UPDATE current_parsers SET version = 2;
  `.simple();

  expect(
    (await spawningAgents(db.sql)).filter((row) => row.agent_id.startsWith('spawned-')),
  ).toEqual([
    { agent_id: 'spawned-1', parser_version: 1, spawning_agent_id: 'a1' },
    { agent_id: 'spawned-2', parser_version: 2, spawning_agent_id: 'rebuilt-caller' },
  ]);
  expect(await subagentRoles(db.sql)).toEqual([
    {
      agent_id: 'spawned-2',
      effective_role: 'review',
      effective_seat: 'architect',
      role_class: 'review',
    },
  ]);
});

test('reads without effective role columns and Codex session_parents lookups skip the recursive role walk', async () => {
  await using db = await migratedDatabase();
  await sessionWithSpawn(db.sql, 's1-call-0');
  await addSession(db.sql, {
    harness: 'codex',
    id: 'codex-main',
    requests: [1],
    subagents: [{ agentId: 'thread-9', requests: [2] }],
  });
  await addSession(db.sql, { id: 'child-1', requests: [3] });
  await db.sql`UPDATE projected_sessions SET launching_session_id = 'thread-9' WHERE session_id = 'child-1'`;

  const noRolePlan = await executedPlan(
    db.sql,
    `SELECT count(*), max(parent_agent_id) FROM insight.subagents WHERE session_id = 's1'`,
  );
  expect(noRolePlan).not.toMatch(/Recursive Union \(actual/);
  expect(await executedPlan(db.sql, `SELECT role_class FROM insight.subagents`)).toMatch(
    /Recursive Union \(actual/,
  );

  const codexPlan = await executedPlan(
    db.sql,
    `SELECT parent_session_id FROM insight.session_parents WHERE session_id = 'child-1'`,
  );
  expect(codexPlan).toContain('projected_subagents');
  expect(codexPlan).not.toMatch(/Recursive Union \(actual/);
});

test('a transcript delete by date across 200 sources holds one advisory lock and removes projected rows', async () => {
  await using db = await migratedDatabase();
  await setup(db.sql).simple();
  await db.sql`
    INSERT INTO current_parsers (harness, version) VALUES ('claude-code', 1);
    INSERT INTO transcript_generations (id, system, source, path, opened_at, last_upload_at)
    SELECT n, 'laptop-1', 'source-' || n, 'projects/p/s.jsonl', '2026-01-01', '2026-01-01'
    FROM generate_series(1, 200) n;
    INSERT INTO parse_progress (harness, parser_version, generation, session_id, parsed_through, held_seen)
    SELECT 'claude-code', 1, id, 's1', 0, 0 FROM transcript_generations;
    INSERT INTO projected_sessions (harness, parser_version, system, source, session_id)
    SELECT 'claude-code', 1, system, source, 's1' FROM transcript_generations;
    INSERT INTO projected_tool_calls (
      harness, parser_version, system, source, session_id, agent_id, call_id, at, kind, name,
      generation, byte_offset
    )
    SELECT 'claude-code', 1, system, source, 's1', 'a1', 'spawn', '2026-01-01', 'tool', 'Agent', id, 0
    FROM transcript_generations;
    INSERT INTO projected_subagents (
      harness, parser_version, system, source, session_id, agent_id, tool_use_id
    )
    SELECT 'claude-code', 1, system, source, 's1', a, CASE WHEN a = 'a2' THEN 'spawn' END
    FROM transcript_generations, unnest(ARRAY['a1', 'a2']) a;
  `.simple();

  const conn = await db.sql.reserve();
  try {
    await conn.unsafe('BEGIN');
    await conn`DELETE FROM projected_tool_calls`;
    expect(
      await plainRows(conn`
        SELECT count(*)::int AS held FROM pg_locks
        WHERE locktype = 'advisory' AND pid = pg_backend_pid()
      `),
    ).toEqual([{ held: 1 }]);
    await conn.unsafe('ROLLBACK');
  } finally {
    await conn.release();
  }

  const removed = await deleteTranscripts(db.sql, {
    before: Date.parse('2026-06-01T00:00:00Z'),
    now: Date.parse('2026-10-01T00:00:00Z'),
  });
  expect(removed.generations).toBe(200);
  expect(
    await plainRows(db.sql`
      SELECT (SELECT count(*)::int FROM projected_tool_calls) AS calls,
             (SELECT count(*)::int FROM projected_subagents) AS subagents
    `),
  ).toEqual([{ calls: 0, subagents: 0 }]);
});
