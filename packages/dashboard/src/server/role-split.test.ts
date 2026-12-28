import { beforeAll, expect, test } from 'bun:test';

import { NOW, refreshSessionInsight, startHub, timeline } from '@heimdall/hub/testing';
import type { SQL } from 'bun';

import { readAgentsOverview } from './agents-overview.ts';
import { readRoleSplit } from './role-split.ts';
import { readSnapshot } from './snapshot.ts';

const HOUR_S = 3600;
const DAY_MS = 86_400_000;
const { addSession } = timeline(NOW);
const dollar = { inputTokens: 1_000_000, model: 'test-model', outputTokens: 0 };
const week = { from: new Date(NOW - 7 * DAY_MS), to: new Date(NOW) };

const start = async () => {
  const h = await startHub();
  await h.db.sql`INSERT INTO systems (name) VALUES ('server-1'), ('laptop-1')`;
  await h.db.sql`
    INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
    VALUES ('test-model', '2020-01-01', 'bundled', 1, 2, 2000000)
  `;
  return h;
};

// The first database in a process starts PostgreSQL and migrates the template, which takes
// seconds on a busy machine. It happens here, so no test's own limit pays for it.
beforeAll(async () => {
  const h = await startHub();
  await h[Symbol.asyncDispose]();
}, 60_000);

type Role = { role: string; seat?: string; source?: 'preamble' | 'tag' };

const giveRole = (
  sql: SQL,
  session: string,
  { role, seat, source = 'tag' }: Role,
  agent?: string,
) =>
  agent === undefined
    ? sql`
        UPDATE projected_sessions SET role = ${role}, seat = ${seat ?? null}, role_source = ${source}
        WHERE session_id = ${session}
      `
    : sql`
        UPDATE projected_subagents SET role = ${role}, seat = ${seat ?? null}, role_source = ${source}
        WHERE session_id = ${session} AND agent_id = ${agent}
      `;

const refreshed = (sql: SQL) => refreshSessionInsight(sql, { budgetMs: Number.POSITIVE_INFINITY });

const cost = (pricedCostUsd: number, unpricedRequests = 0) => ({
  pricedCostUsd,
  requests: pricedCostUsd + unpricedRequests,
  unpricedRequests,
});
const none = cost(0);

test('splits whole Sessions by stored totals (including inherited subagent seats), excludes unlisted Sessions, and sums to Agents totals', async () => {
  await using h = await start();
  await addSession(h.db.sql, {
    ...dollar,
    id: 'orchestrator',
    requests: [-5 * HOUR_S, -4 * HOUR_S],
    subagents: [
      { agentId: 'breaker', requests: [-4.5 * HOUR_S, -4.4 * HOUR_S] },
      { agentId: 'explore', parentAgentId: 'breaker', requests: [-4.2 * HOUR_S] },
      { agentId: 'helper', requests: [-4.1 * HOUR_S] },
    ],
  });
  await addSession(h.db.sql, { ...dollar, id: 'unlisted', requests: [-2 * HOUR_S] });
  await giveRole(h.db.sql, 'orchestrator', { role: 'review', seat: 'breaker' }, 'breaker');
  await refreshed(h.db.sql);
  await h.db.sql`DELETE FROM projected_sessions WHERE session_id = 'unlisted'`;

  const split = await readRoleSplit(h.db.sql, week);
  expect(split.classes).toEqual({ delegated: cost(1), main: cost(2), review: cost(3) });
  expect(split.seats).toEqual([{ seat: 'breaker', ...cost(3) }]);

  const { roleSplit, totals } = await readAgentsOverview(h.db.sql, {
    now: NOW,
    range: '7d',
    timeZone: 'UTC',
  });
  const { delegated, main, review } = roleSplit.classes;
  expect(main.pricedCostUsd + review.pricedCostUsd + delegated.pricedCostUsd).toBe(
    totals.pricedCostUsd,
  );
  expect(main.requests + review.requests + delegated.requests).toBe(totals.requests);
});

test('prices crossing Sessions only for in-period requests (including off-boundary end, unheld subagents, and preamble roles)', async () => {
  await using h = await start();
  await addSession(h.db.sql, {
    ...dollar,
    id: 'crossing',
    requests: [-8 * 24 * HOUR_S, -2 * HOUR_S, { agentId: 'unheld', at: -HOUR_S }, HOUR_S],
    subagents: [
      { agentId: 'architect', requests: [-9 * 24 * HOUR_S, -3 * HOUR_S] },
      { agentId: 'tester', requests: [-2.5 * HOUR_S, { at: -2.4 * HOUR_S, model: 'unknown' }] },
    ],
  });
  await addSession(h.db.sql, {
    ...dollar,
    id: 'preamble-reviewer',
    requests: [-10 * 24 * HOUR_S, -6 * HOUR_S, 120],
    subagentRequests: [-5 * HOUR_S],
  });
  await giveRole(h.db.sql, 'crossing', { role: 'review', seat: 'architect' }, 'architect');
  await giveRole(h.db.sql, 'crossing', { role: 'test' }, 'tester');
  await giveRole(h.db.sql, 'preamble-reviewer', { role: 'review', source: 'preamble' });
  await refreshed(h.db.sql);

  const offBoundary = { from: week.from, to: new Date(NOW + 2 * 60_000) };
  const split = await readRoleSplit(h.db.sql, offBoundary);

  expect(split.classes).toEqual({ delegated: cost(2, 1), main: cost(1), review: cost(4) });
  expect(split.seats.toSorted((a, b) => (a.seat ?? '').localeCompare(b.seat ?? ''))).toEqual([
    { seat: null, ...cost(3) },
    { seat: 'architect', ...cost(1) },
  ]);
});

test('scopes roleSplit to a project and leaves seats empty when no review cost exists', async () => {
  await using h = await start();
  await addSession(h.db.sql, {
    ...dollar,
    id: 'api',
    lastCwd: '/srv/work/api',
    requests: [-HOUR_S],
  });
  await addSession(h.db.sql, {
    ...dollar,
    id: 'web',
    lastCwd: '/srv/work/web',
    requests: [-HOUR_S],
  });
  await giveRole(h.db.sql, 'web', { role: 'review', seat: 'breaker' });
  await refreshed(h.db.sql);

  expect(await readRoleSplit(h.db.sql, { ...week, project: 'api' })).toEqual({
    classes: { delegated: none, main: cost(1), review: none },
    seats: [],
  });
});

test('missedTags counts period Sessions whose role came from preamble and ignores empty or out-of-period ones', async () => {
  await using h = await start();
  const add = async (id: string, requests: number[], role?: Role) => {
    await addSession(h.db.sql, { ...dollar, id, requests });
    if (role !== undefined) {
      await giveRole(h.db.sql, id, role);
    }
  };
  await add('plain', [-HOUR_S]);
  await add('tagged', [-HOUR_S], { role: 'review', seat: 'breaker' });
  await add('missed', [-3 * HOUR_S], { role: 'review', source: 'preamble' });
  await add('empty', [-2 * HOUR_S], { role: 'implementation', source: 'preamble' });
  await add('past-end', [-8 * 24 * HOUR_S, HOUR_S], { role: 'implementation', source: 'preamble' });
  await add('earlier', [-8 * 24 * HOUR_S], { role: 'implementation', source: 'preamble' });
  await refreshed(h.db.sql);
  await h.db.sql`UPDATE stored_session_totals SET requests = 0 WHERE session_id = 'empty'`;

  const weekView = await readAgentsOverview(h.db.sql, { now: NOW, range: '7d', timeZone: 'UTC' });
  const monthView = await readAgentsOverview(h.db.sql, { now: NOW, range: '30d', timeZone: 'UTC' });
  expect(weekView.missedTags).toEqual({ missed: 1, withRole: 2 });
  expect(monthView.missedTags).toEqual({ missed: 3, withRole: 4 });
});

test('readSnapshot runs readRoleSplit with JIT disabled', async () => {
  await using h = await start();
  const [probe] = await readSnapshot(h.db.sql, async (tx) => {
    await readRoleSplit(tx, week);
    return tx`SELECT current_setting('jit') AS jit`;
  });
  expect(probe?.jit).toBe('off');
});

test('readRoleSplit over a narrow period probes only the period’s Sessions in role totals and sessions', async () => {
  await using h = await startHub({ fresh: true });
  await h.db.sql`INSERT INTO systems (name) VALUES ('server-1')`;
  await h.db.sql`
    INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
    VALUES ('test-model', '2020-01-01', 'bundled', 1, 2, 2000000)
  `;
  // Added first: adding a Session refreshes every stale one, and refreshing the old
  // Sessions, which have no requests, would cost seconds and drop their role totals.
  await addSession(h.db.sql, { ...dollar, id: 'today-1', requests: [-HOUR_S] });
  const oldTime = new Date(NOW - 14 * DAY_MS);
  await h.db.sql`
    INSERT INTO projected_sessions (harness, parser_version, system, source, session_id, started_at, ended_at, first_request_at, last_request_at)
    SELECT 'claude-code', 1, 'server-1', 'claude-code', 'old-' || n, ${oldTime}, ${oldTime}, ${oldTime}, ${oldTime}
    FROM generate_series(1, 1000) n
  `;
  await h.db.sql`
    INSERT INTO session_keys (harness, system, source, session_id)
    SELECT 'claude-code', 'server-1', 'claude-code', 'old-' || n FROM generate_series(1, 1000) n
  `;
  await h.db.sql`
    INSERT INTO stored_session_spans (harness, system, source, session_id, first_request_at, last_request_at, session_key)
    SELECT k.harness, k.system, k.source, k.session_id, ${oldTime}, ${oldTime}, k.id
    FROM session_keys k WHERE k.session_id LIKE 'old-%'
  `;
  await h.db.sql`
    INSERT INTO stored_session_totals (
      harness, system, source, session_id, requests, input_tokens, output_tokens, reasoning_tokens,
      cache_read_tokens, cache_write_tokens, cache_write_5m_tokens, cache_write_1h_tokens,
      cost_usd, priced_cost_usd, unpriced_requests, session_key
    )
    SELECT k.harness, k.system, k.source, k.session_id, 1, 1000000, 0, 0, 0, 0, 0, 0, 1, 1, 0, k.id
    FROM session_keys k WHERE k.session_id LIKE 'old-%'
  `;
  await h.db.sql`
    INSERT INTO stored_session_role_totals (
      harness, system, source, session_id, role_class, seat, requests, cost_usd, priced_cost_usd, unpriced_requests, session_key
    )
    SELECT k.harness, k.system, k.source, k.session_id, 'main', NULL, 1, 1, 1, 0, k.id
    FROM session_keys k WHERE k.session_id LIKE 'old-%'
  `;
  await h.db
    .sql`ANALYZE stored_session_spans, stored_session_role_totals, projected_sessions`.simple();

  const [held] = await h.db.sql`SELECT count(*)::int AS rows FROM stored_session_role_totals`;
  // The old Sessions' role totals are there to be scanned, beside today's one.
  expect(held).toEqual({ rows: 1001 });

  const today = { from: new Date(NOW - 3 * HOUR_S * 1000), to: new Date(NOW) };
  const { roleTuples, sessionTuples, split } = await readSnapshot(h.db.sql, async (tx) => {
    const readCounts = async () => {
      const rows: { relname: string; tuples: number }[] = await tx`
        SELECT relname, (seq_tup_read + idx_tup_fetch)::int AS tuples
        FROM pg_stat_xact_user_tables
        WHERE relname IN ('stored_session_role_totals', 'projected_sessions')
      `;
      return Object.fromEntries(rows.map((r) => [r.relname, r.tuples]));
    };
    const before = await readCounts();
    const result = await readRoleSplit(tx, today);
    const after = await readCounts();
    return {
      roleTuples:
        (after.stored_session_role_totals ?? 0) - (before.stored_session_role_totals ?? 0),
      sessionTuples: (after.projected_sessions ?? 0) - (before.projected_sessions ?? 0),
      split: result,
    };
  });

  expect(split.classes).toEqual({ delegated: none, main: cost(1), review: none });
  expect(roleTuples).toBeLessThanOrEqual(10);
  expect(sessionTuples).toBeLessThanOrEqual(10);
});
