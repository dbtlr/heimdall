import { expect, test } from 'bun:test';

import { NOW, refreshSessionInsight, startHub, timeline } from '@heimdall/hub/testing';
import { SQL } from 'bun';

import { agentsPeriod } from './agents-overview.ts';
import { readProjectView } from './project-view.ts';

const MINUTE = 60_000;
const { addProcess, addSession } = timeline(NOW);

const secondsBeforeRange = (range: '7d' | 'today', seconds: number) =>
  (agentsPeriod({ now: NOW, range, timeZone: 'UTC' }).from.getTime() - NOW) / 1000 - seconds;

const laneSeconds = (lanes: { end: number; sessionId: string; start: number }[] = []) =>
  lanes.map(({ end, sessionId, start }) => [sessionId, (start - NOW) / 1000, (end - NOW) / 1000]);

const dollars = (n: number) => ({ pricedCostUsd: n, requests: n, unpricedRequests: 0 });

test('scopes costs, models, Systems, branches, CPU, and peak RSS to a project, and handles unknown/empty/old projects', async () => {
  await using h = await startHub();
  await h.db.sql`INSERT INTO systems (name) VALUES ('laptop-1'), ('server-1')`;
  await h.db
    .sql`INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
    VALUES ('test-model', '2020-01-01', 'bundled', 1, 2, 200000)`;
  await addProcess(h.db.sql, {
    cpuCores: 1,
    cwd: '/work/topic',
    end: -60,
    pid: 1,
    readings: 'rollups',
    repository: '/repos/notes-app',
    rssBytes: 1024 ** 3,
    start: -600,
    system: 'laptop-1',
  });
  await addSession(h.db.sql, {
    firstCwd: '/work/topic',
    gitBranch: 'topic',
    id: 'one',
    inputTokens: 1_000_000,
    model: 'test-model',
    outputTokens: 0,
    requests: [-300, -60],
    system: 'laptop-1',
  });
  await addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    gitBranch: 'main',
    id: 'two',
    inputTokens: 1_000_000,
    model: 'test-model',
    outputTokens: 0,
    requests: [-86460],
    system: 'server-1',
  });
  await addSession(h.db.sql, {
    firstCwd: '/repos/other',
    id: 'other',
    inputTokens: 9_000_000,
    model: 'test-model',
    outputTokens: 0,
    requests: [-60],
    system: 'server-1',
  });
  await addSession(h.db.sql, { firstCwd: '/', id: 'root', requests: [-60] });
  await h.db
    .sql`UPDATE projected_sessions SET ended_at = ${new Date(NOW)} WHERE session_id = 'one'`;

  const view = await readProjectView(h.db.sql, {
    name: 'notes-app',
    now: NOW,
    range: '7d',
    timeZone: 'UTC',
  });
  expect(view?.lastRequestAt).toBe(NOW - 60_000);
  expect(view?.overview.totals).toEqual({ pricedCostUsd: 3, requests: 3, unpricedRequests: 0 });
  expect(view?.overview.breakdown.model).toEqual([
    { key: 'test-model', pricedCostUsd: 3, requests: 3, unpricedRequests: 0 },
  ]);
  expect(view?.overview.chart.cells.every((cell) => cell.project === 'notes-app')).toBe(true);
  expect(view?.overview.table.sessions.map((s) => s.sessionId).toSorted()).toEqual(['one', 'two']);
  expect(view?.branches).toEqual([
    { name: 'main', sessions: 1 },
    { name: 'topic', sessions: 1 },
  ]);
  expect(view?.activeMs).toBe(600_000);
  expect(view?.cpuSeconds).toBe(540);
  expect(view?.peakRssBytes).toBe(1024 ** 3);
  expect(view?.overview.running.map((s) => s.sessionId)).toEqual(['one']);

  // Unknown, empty, or `/` are never projects; known project outside range still renders empty.
  const invalid = await Promise.all(
    ['unknown', '', '/'].map((name) =>
      readProjectView(h.db.sql, { name, now: NOW, range: 'today', timeZone: 'UTC' }),
    ),
  );
  expect(invalid).toEqual([undefined, undefined, undefined]);
  await addSession(h.db.sql, { firstCwd: '/repos/dormant', id: 'old', requests: [-700000] });
  const dormant = await readProjectView(h.db.sql, {
    name: 'dormant',
    now: NOW,
    range: 'today',
    timeZone: 'UTC',
  });
  expect(dormant).toMatchObject({ lanes: [], overview: { sessionCount: 0 }, tools: [] });
});

test('computes active time as clipped 5-minute request union across overlapping Sessions and range edges', async () => {
  await using h = await startHub();
  await h.db.sql`INSERT INTO systems (name) VALUES ('laptop-1'), ('server-1')`;
  await addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    id: 'a',
    requests: [-3600, -3480, -3360],
  });
  await addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    id: 'b',
    requests: [-3420, -3300],
    system: 'server-1',
  });
  await addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    id: 'old',
    requests: [-864_000],
  });
  const today = await readProjectView(h.db.sql, {
    name: 'notes-app',
    now: NOW,
    range: 'today',
    timeZone: 'UTC',
  });
  expect(today?.activeMs).toBe(10 * MINUTE);

  const month = await readProjectView(h.db.sql, {
    name: 'notes-app',
    now: NOW,
    range: '30d',
    timeZone: 'UTC',
  });
  expect(month?.activeMs).toBe(15 * MINUTE);

  // Exact range-edge requests count; requests before the range do not.
  await using g = await startHub();
  await g.db.sql`INSERT INTO systems (name) VALUES ('laptop-1')`;
  const F = -7 * 86_400;
  await addSession(g.db.sql, {
    firstCwd: '/repos/notes-app',
    gitBranch: 'endsAtFrom',
    id: 'e',
    requests: [F + 900, F + 1000],
    subagents: [{ agentId: 'x', requests: [F + 1000] }],
  });
  await addSession(g.db.sql, {
    firstCwd: '/repos/notes-app',
    gitBranch: 'startsAtTo',
    id: 't',
    requests: [1000, 1100],
    subagents: [{ agentId: 'y', requests: [1000] }],
  });
  const edged = await readProjectView(g.db.sql, {
    name: 'notes-app',
    now: NOW + 1_000_000,
    range: '7d',
    timeZone: 'UTC',
  });
  expect(laneSeconds(edged?.lanes)).toEqual([
    ['e', F + 1000, F + 1300],
    ['t', 1000, 1000],
  ]);
  expect(edged?.subagents).toBe(2);
  expect(edged?.activeMs).toBeLessThanOrEqual(NOW + 1_000_000 - (edged?.overview.from ?? NOW));
});

test('a lane crossing the start of the range begins at its first request there, not one a superseded parser stored', async () => {
  await using h = await startHub();
  await h.db.sql`INSERT INTO systems (name) VALUES ('laptop-1')`;
  // Local midnight is NOW in Etc/GMT-12, so Today runs from 0 to 600 s.
  await addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    id: 'crossing',
    requests: [-60, 120, 240],
  });
  await h.db.sql`
    INSERT INTO projected_requests (harness, parser_version, system, source, session_id, request_id,
      at, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, generation, byte_offset)
    SELECT harness, parser_version - 1, system, source, session_id, 'superseded',
           ${new Date(NOW + 30_000)}, model, input_tokens, output_tokens, cache_read_tokens,
           cache_write_tokens, generation, byte_offset
    FROM projected_requests LIMIT 1
  `;

  const view = await readProjectView(h.db.sql, {
    name: 'notes-app',
    now: NOW + 600_000,
    range: 'today',
    timeZone: 'Etc/GMT-12',
  });
  expect(laneSeconds(view?.lanes)).toEqual([['crossing', 120, 540]]);
});

test('counts tools and skills across subagents in code-unit order, using stored counts or live fallback when crossing or stale', async () => {
  await using h = await startHub();
  await h.db.sql`INSERT INTO systems (name) VALUES ('laptop-1')`;
  await addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    id: 'inside',
    requests: [-3600, -1800],
    subagentRequests: [-1200],
    toolCalls: [
      { at: -3600, name: 'Read' },
      { agentId: 'a1', at: -1200, name: 'Read' },
      { at: -1800, mcpServer: 'codegraph', name: 'explore' },
      { at: -1800, name: 'Skill' },
    ],
  });
  await h.db.sql`UPDATE projected_tool_calls SET skill = 'tdd' WHERE name = 'Skill'`;
  await h.db.sql`UPDATE stored_session_tool_totals SET skill = 'tdd' WHERE name = 'Skill'`;
  await addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    id: 'crossing',
    requests: [-8 * 86_400, -600],
    toolCalls: [
      { at: -8 * 86_400, name: 'Edit' },
      { at: -600, name: 'Edit' },
    ],
  });
  await addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    id: 'stale',
    requests: [-1200],
    toolCalls: [{ at: -1200, name: '_Bash' }],
  });
  await addSession(h.db.sql, {
    firstCwd: '/repos/other',
    id: 'other',
    requests: [-60],
    toolCalls: [{ at: -60, name: 'Read' }],
  });

  // Alter stored counts so we can distinguish stored vs live paths.
  await h.db.sql`UPDATE stored_session_tool_totals SET calls = 9 WHERE name = 'Read'`;
  await h.db.sql`
    INSERT INTO stale_sessions (harness, system, source, session_id, stretches, totals)
    SELECT harness, system, source, session_id, false, true FROM projected_sessions
    WHERE session_id = 'stale'
  `;

  const view = await readProjectView(h.db.sql, {
    name: 'notes-app',
    now: NOW,
    range: '7d',
    timeZone: 'UTC',
  });
  expect(view?.tools).toEqual([
    { calls: 9, kind: 'tool', mcpServer: null, name: 'Read', skill: null },
    { calls: 1, kind: 'tool', mcpServer: null, name: 'Edit', skill: null },
    { calls: 1, kind: 'tool', mcpServer: null, name: 'Skill', skill: 'tdd' },
    { calls: 1, kind: 'tool', mcpServer: null, name: '_Bash', skill: null },
    { calls: 1, kind: 'tool', mcpServer: 'codegraph', name: 'explore', skill: null },
  ]);
  expect(view?.subagents).toBe(1);

  // A stale range forces live reads even for non-stale inside Sessions.
  await h.db.sql`
    INSERT INTO stale_ranges (system, harness, stretches, totals) VALUES ('laptop-1', NULL, false, true)
  `;
  const live = await readProjectView(h.db.sql, {
    name: 'notes-app',
    now: NOW,
    range: '7d',
    timeZone: 'UTC',
  });
  expect(live?.tools.find((t) => t.name === 'Read')?.calls).toBe(2);
});

test('computes range-scoped peak RSS and summed process CPU across overlapping rollup buckets', async () => {
  await using h = await startHub();
  await h.db.sql`INSERT INTO systems (name) VALUES ('laptop-1')`;
  const now = NOW + 240_000;
  const fromMs = agentsPeriod({ now, range: '7d', timeZone: 'UTC' }).from.getTime();
  const fromSec = (fromMs - NOW) / 1000;

  await addSession(h.db.sql, { firstCwd: '/repos/notes-app', id: 'live', requests: [-600] });
  await addProcess(h.db.sql, {
    cpuCores: 1,
    cwd: '/repos/notes-app',
    end: fromSec + 600,
    pid: 1,
    readings: 'rollups',
    rssBytes: 1024 ** 3,
    start: fromSec - 1200,
  });
  await addProcess(h.db.sql, {
    cpuCores: 2,
    cwd: '/repos/notes-app',
    end: fromSec + 600,
    pid: 2,
    readings: 'rollups',
    rssBytes: 512 * 1024 ** 2,
    start: fromSec + 60,
  });
  const idMem = await addProcess(h.db.sql, {
    cpuCores: 0,
    cwd: '/repos/notes-app',
    end: -60,
    pid: 3,
    readings: 'rollups',
    rssBytes: 1024 ** 3,
    start: -600,
  });
  await h.db
    .sql`UPDATE harness_processes SET peak_rss_bytes = ${8 * 1024 ** 3} WHERE id = ${idMem}`;
  await h.db.sql`
    INSERT INTO harness_process_rollups (process, bucket, samples, cpu_micros_min, cpu_micros_max, rss_min, rss_sum, rss_max)
    VALUES
      (${idMem}, ${new Date(NOW - 9 * 86_400_000)}, 1, 0, 0, 0, 0, ${6 * 1024 ** 3}),
      (${idMem}, ${new Date(fromMs - MINUTE)}, 1, 0, 0, 0, 0, ${4 * 1024 ** 3})
  `;

  const week = await readProjectView(h.db.sql, {
    name: 'notes-app',
    now,
    range: '7d',
    timeZone: 'UTC',
  });
  expect(week?.cpuSeconds).toBe(840 + 1080);
  expect(week?.peakRssBytes).toBe(4 * 1024 ** 3);

  const month = await readProjectView(h.db.sql, {
    name: 'notes-app',
    now,
    range: '30d',
    timeZone: 'UTC',
  });
  expect(month?.peakRssBytes).toBe(6 * 1024 ** 3);
});

test('repository flag is true only when a Session or process recorded a repository', async () => {
  await using folder = await startHub();
  await folder.db.sql`INSERT INTO systems (name) VALUES ('laptop-1')`;
  await addSession(folder.db.sql, { firstCwd: '/repos/notes-app', id: 'one', requests: [-60] });
  expect(
    (
      await readProjectView(folder.db.sql, {
        name: 'notes-app',
        now: NOW,
        range: 'today',
        timeZone: 'UTC',
      })
    )?.repository,
  ).toBe(false);

  await addProcess(folder.db.sql, {
    cwd: '/work/elsewhere',
    end: -60,
    pid: 1,
    repository: '/repos/notes-app',
    start: -600,
  });
  expect(
    (
      await readProjectView(folder.db.sql, {
        name: 'notes-app',
        now: NOW,
        range: 'today',
        timeZone: 'UTC',
      })
    )?.repository,
  ).toBe(true);
});

test('roleSplit covers the project Sessions in the period and sums to total cost', async () => {
  await using h = await startHub();
  await h.db.sql`INSERT INTO systems (name) VALUES ('laptop-1'), ('server-1')`;
  await h.db
    .sql`INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
    VALUES ('test-model', '2020-01-01', 'bundled', 1, 2, 2000000)`;
  const dollar = { inputTokens: 1_000_000, model: 'test-model', outputTokens: 0 };

  await addSession(h.db.sql, {
    ...dollar,
    firstCwd: '/repos/notes-app',
    id: 'orchestrator',
    requests: [-7200, -3600],
    subagents: [
      { agentId: 'breaker', requests: [-7000, -6900] },
      { agentId: 'helper', requests: [-6000] },
    ],
  });
  await addSession(h.db.sql, {
    ...dollar,
    firstCwd: '/repos/notes-app',
    id: 'reviewer',
    requests: [-8 * 86_400, -1800],
    system: 'server-1',
  });
  await addSession(h.db.sql, {
    ...dollar,
    firstCwd: '/repos/notes-app',
    id: 'ahead',
    requests: [-900, 60],
  });
  await addSession(h.db.sql, {
    ...dollar,
    firstCwd: '/repos/other',
    id: 'elsewhere',
    requests: [-600],
  });

  await h.db
    .sql`UPDATE projected_subagents SET role = 'review', seat = 'breaker', role_source = 'tag' WHERE session_id = 'orchestrator' AND agent_id = 'breaker'`;
  await h.db
    .sql`UPDATE projected_sessions SET role = 'review', seat = 'verifier', role_source = 'tag' WHERE session_id = 'reviewer'`;
  await h.db
    .sql`UPDATE projected_sessions SET role = 'review', seat = 'architect', role_source = 'tag' WHERE session_id = 'elsewhere'`;
  await refreshSessionInsight(h.db.sql, { budgetMs: Number.POSITIVE_INFINITY });

  const view = await readProjectView(h.db.sql, {
    name: 'notes-app',
    now: NOW,
    range: '7d',
    timeZone: 'UTC',
  });
  // The request stamped a minute ahead counts, within the clock tolerance, as
  // it does on Agents and on the Session's page.
  expect(
    view?.overview.table.sessions.find((session) => session.sessionId === 'ahead')?.requests,
  ).toBe(2);
  expect(view?.roleSplit.classes).toEqual({
    delegated: dollars(1),
    main: dollars(4),
    review: dollars(3),
  });
  expect(
    view?.roleSplit.seats.toSorted((a, b) => (a.seat ?? '').localeCompare(b.seat ?? '')),
  ).toEqual([
    { seat: 'breaker', ...dollars(2) },
    { seat: 'verifier', ...dollars(1) },
  ]);
  expect(view?.overview.totals).toEqual(dollars(8));
});

test('handles sub-5-minute periods accurately for Sessions, subagents, and range edges', async () => {
  await using h = await startHub();
  await h.db.sql`INSERT INTO systems (name) VALUES ('laptop-1')`;
  // Local midnight is NOW in Etc/GMT-12, so Today runs 2 minutes (0..120s).
  await addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    gitBranch: 'inside',
    id: 'm',
    requests: [-60, 60, 200],
    subagents: [
      { agentId: 's-in', requests: [-60, 60, 200] },
      { agentId: 's-around', requests: [-40, 250] },
    ],
  });
  await addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    gitBranch: 'atFrom',
    id: 'edge',
    requests: [-60, 0, 200],
    subagents: [{ agentId: 'sf', requests: [-60, 0, 200] }],
  });
  await addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    gitBranch: 'around',
    id: 'around',
    requests: [-60, 200],
  });

  const view = await readProjectView(h.db.sql, {
    name: 'notes-app',
    now: NOW + 120_000,
    range: 'today',
    timeZone: 'Etc/GMT-12',
  });
  expect(view?.branches.map((b) => b.name).toSorted()).toEqual(['atFrom', 'inside']);
  expect(view?.subagents).toBe(2);
  expect(view?.activeMs).toBe(120_000);
});

test('excludes Sessions with no requests in range, moved-request bursts, and untotaled Sessions', async () => {
  await using h = await startHub();
  await h.db.sql`INSERT INTO systems (name) VALUES ('laptop-1')`;
  await addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    gitBranch: 'skewed',
    id: 'skewed',
    requests: [-864_000, 60],
    toolCalls: [{ at: -3000, name: 'Edit' }],
  });
  await addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    gitBranch: 'before',
    id: 'before',
    requests: [secondsBeforeRange('7d', 120)],
    toolCalls: [{ at: -3000, name: 'Bash' }],
  });
  await addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    gitBranch: 'untotaled-branch',
    id: 'untotaled',
    requests: [-2 * 86_400, -2 * 86_400 + 60],
    toolCalls: [{ at: -2 * 86_400, name: 'Untotaled' }],
  });
  await h.db.sql`DELETE FROM stored_session_totals WHERE session_id = 'untotaled'`;

  const view = await readProjectView(h.db.sql, {
    name: 'notes-app',
    now: NOW,
    range: '7d',
    timeZone: 'UTC',
  });
  expect(view?.branches).toEqual([]);
  expect(view?.tools).toEqual([]);
  expect(view?.subagents).toBe(0);
});

test('30-day read completes on a single database connection while other pool connections are held', async () => {
  await using h = await startHub();
  await h.db.sql`INSERT INTO systems (name) VALUES ('laptop-1')`;
  await addSession(h.db.sql, {
    firstCwd: '/repos/notes-app',
    id: 'one-connection',
    requests: [-3600],
    toolCalls: [{ at: -3600, name: 'Read' }],
  });
  const pool = new SQL(h.db.url, { max: 3 });
  const busy = await pool.reserve();
  const reserved = await pool.reserve();
  try {
    const view = await Promise.race([
      readProjectView(pool, { name: 'notes-app', now: NOW, range: '30d', timeZone: 'UTC' }),
      Bun.sleep(5000).then(() => 'waited' as const),
    ]);
    expect(view === 'waited' ? view : view?.tools.map(({ calls }) => calls)).toEqual([1]);
  } finally {
    await reserved.release();
    await busy.release();
    await pool.close();
  }
});
