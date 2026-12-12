import { expect, test } from 'bun:test';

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
