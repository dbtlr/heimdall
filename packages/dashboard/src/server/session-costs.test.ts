import { expect, test } from 'bun:test';

import { refreshSessionInsight, startHub, timeline, unpair } from '@heimdall/hub/testing';
import { SessionCostsReadSchema } from '@heimdall/schema';
import type { Client } from '@modelcontextprotocol/client';

import { readAgentsOverview } from './agents-overview.ts';
import { connectTo, textOf } from './mcp-testing.ts';

const now = Date.UTC(2026, 11, 16, 23, 58);
const { addSession } = timeline(now);

const costs = async (client: Client, args: Record<string, unknown> = {}) => {
  const result = await client.callTool({ arguments: args, name: 'session_costs' });
  expect(result.isError ?? false).toBe(false);
  const answer = SessionCostsReadSchema.parse(result.structuredContent);
  expect(JSON.parse(textOf(result))).toEqual(answer);
  return answer;
};

test('Session costs match Agents across a partial first day and midnight clock tolerance, including unpriced subagents', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems (name) VALUES ('laptop-1')`;
  await sql`INSERT INTO model_prices (model,valid_from,source,input_per_mtok,output_per_mtok,context_window)
    VALUES ('priced','2020-01-01','bundled',2,1,2000000)`;
  await addSession(sql, {
    firstCwd: '/private/work/webapp',
    gitBranch: 'private-branch',
    id: 'crossing',
    inputTokens: 1_000_000,
    model: 'priced',
    outputTokens: 0,
    requests: [{ at: -604_801, model: 'earlier' }, -604_800, 300, { at: 301, model: 'later' }],
    subagents: [
      { agentId: 'helper', requests: [{ at: -100, model: 'unknown', skill: 'private-skill' }] },
    ],
  });
  await using mcp = await connectTo(h, now);
  const agents = await readAgentsOverview(sql, { now, range: '7d', timeZone: 'UTC' });
  const answer = await costs(mcp.client, { by: 'model', range: '7d' });
  expect(answer.period).toEqual({
    from: '2026-12-09T23:58:00.000Z',
    range: '7d',
    timeZone: 'UTC',
    to: '2026-12-17T00:03:00.000Z',
  });
  expect(answer.totals).toEqual({ ...agents.totals, costUsd: null, sessions: 1, systems: 1 });
  expect(answer.buckets).toHaveLength(8);
  expect(answer.buckets[0]).toEqual({
    from: answer.period.from,
    pricedCostUsd: 2,
    to: '2026-12-10T00:00:00.000Z',
    unpricedRequests: 0,
  });
  expect(answer.buckets.at(-1)).toEqual({
    from: '2026-12-16T00:00:00.000Z',
    pricedCostUsd: 2,
    to: answer.period.to,
    unpricedRequests: 1,
  });
  expect(answer.buckets.map((b) => b.pricedCostUsd)).toEqual(
    agents.chart.buckets.map((_, i) =>
      agents.chart.cells.filter((c) => c.bucket === i).reduce((sum, c) => sum + c.pricedCostUsd, 0),
    ),
  );
  expect(answer.breakdown.rows).toEqual([
    { costUsd: 4, key: 'priced', pricedCostUsd: 4, requests: 2, unpricedRequests: 0 },
    { costUsd: null, key: 'unknown', pricedCostUsd: 0, requests: 1, unpricedRequests: 1 },
  ]);
  expect(answer.sessions).toEqual([
    {
      costUsd: null,
      firstRequestAt: '2026-12-09T23:57:59.000Z',
      harness: 'claude-code',
      lastRequestAt: answer.period.to,
      models: ['priced', 'unknown'],
      pricedCostUsd: 4,
      project: 'webapp',
      requests: 3,
      running: true,
      sessionId: 'crossing',
      source: 'claude-code',
      system: 'laptop-1',
      topModel: 'priced',
      unpricedRequests: 1,
    },
  ]);
  expect(JSON.stringify(answer)).not.toMatch(/private|jsonl|helper/);
});

test('project and System narrow whole and crossing Sessions, model totals and chart even without a systems row', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems (name) VALUES ('laptop-1')`;
  await unpair(sql, 'laptop-1');
  await sql`INSERT INTO model_prices (model,valid_from,source,input_per_mtok,output_per_mtok,context_window)
    VALUES ('priced','2020-01-01','bundled',1,2,2000000)`;
  const fixture = {
    firstCwd: '/work/webapp',
    inputTokens: 1_000_000,
    model: 'priced',
    outputTokens: 0,
    requests: [-86_400, -3600, -60],
    system: 'retired-1',
  };
  await addSession(sql, { ...fixture, id: 'kept' });
  await addSession(sql, { ...fixture, id: 'whole', requests: [-900] });
  await addSession(sql, {
    ...fixture,
    firstCwd: '/work/other',
    id: 'other-project',
    model: 'other',
  });
  await addSession(sql, { ...fixture, id: 'unpaired', model: 'new', system: 'laptop-1' });
  await using mcp = await connectTo(h, now);
  const answer = await costs(mcp.client, { by: 'model', project: 'webapp', system: 'retired-1' });
  expect(answer.period.range).toBe('today');
  expect(answer.totals).toEqual({
    costUsd: 3,
    pricedCostUsd: 3,
    requests: 3,
    sessions: 2,
    systems: 1,
    unpricedRequests: 0,
  });
  expect(answer.sessions.map((s) => s.sessionId)).toEqual(['kept', 'whole']);
  expect(answer.breakdown.rows).toEqual([
    { costUsd: 3, key: 'priced', pricedCostUsd: 3, requests: 3, unpricedRequests: 0 },
  ]);
  expect(
    answer.buckets.filter((b) => b.pricedCostUsd || b.unpricedRequests).map((b) => b.pricedCostUsd),
  ).toEqual([1, 2]);
  const project = await costs(mcp.client, { by: 'system', project: 'webapp' });
  expect(project.breakdown.rows.map((row) => row.key)).toEqual(['retired-1', 'laptop-1']);
  expect(
    (await costs(mcp.client, { system: 'laptop-1' })).sessions.map((s) => s.sessionId),
  ).toEqual(['unpaired']);
  const missing = await costs(mcp.client, { range: '30d', system: 'missing' });
  expect(missing.totals).toEqual({
    costUsd: 0,
    pricedCostUsd: 0,
    requests: 0,
    sessions: 0,
    systems: 0,
    unpricedRequests: 0,
  });
  expect(missing.sessions).toEqual([]);
  expect(missing.breakdown.rows).toEqual([]);
  expect(missing.buckets).toHaveLength(31);
  expect(missing.buckets.every((b) => b.pricedCostUsd === 0 && b.unpricedRequests === 0)).toBe(
    true,
  );
});

test('Session pages keep totals and code-unit ties, and count only the models omitted on the page', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  const ids = Array.from({ length: 26 }, (_, i) => String(i + 10));
  for (const id of ids.toReversed()) {
    // oxlint-disable-next-line no-await-in-loop -- each fixture refreshes its own Session.
    await addSession(sql, { id, model: 'shared', requests: [-7200] });
  }
  await addSession(sql, {
    id: 'running',
    requests: Array.from({ length: 51 }, (_, i) => ({ at: -i, model: `model-${String(99 - i)}` })),
  });
  await using mcp = await connectTo(h, now);
  const first = await costs(mcp.client, { by: 'model' });
  expect(first.pages).toBe(2);
  expect(first.page).toBe(1);
  expect(first.sort).toBe('cost');
  expect(first.sessions.map((s) => s.sessionId)).toEqual(['running', ...ids.slice(0, 24)]);
  expect(first.breakdown.rows).toHaveLength(50);
  expect(first.breakdown.rows[0]?.key).toBe('model-49');
  expect(first.breakdown.rows.at(-1)?.key).toBe('model-98');
  expect(first.sessions[0]?.models).toHaveLength(10);
  expect(first.sessions[0]?.topModel).toBe('model-49');
  expect(first.omitted).toEqual({ models: 41, rows: 2, sessions: 2 });
  const second = await costs(mcp.client, { by: 'model', page: 2 });
  expect(second.sessions.map((s) => s.sessionId)).toEqual(ids.slice(24));
  expect(second.omitted).toEqual({ models: 0, rows: 2, sessions: 25 });
  expect(second.totals).toEqual(first.totals);
  expect(second.breakdown).toEqual(first.breakdown);
  const past = await costs(mcp.client, { page: 3 });
  expect(past.page).toBe(3);
  expect(past.sessions).toEqual([]);
  expect(past.totals).toEqual(first.totals);
  expect(past.omitted).toEqual({ models: 0, rows: 0, sessions: 27 });
});

test('unknown keys remain null and sort after named keys at the same cost', async () => {
  await using h = await startHub();
  await addSession(h.db.sql, { firstCwd: '', id: 'missing', model: '', requests: [-10] });
  await addSession(h.db.sql, {
    id: 'named',
    requests: [
      { at: -500, model: 'b' },
      { at: -400, model: 'Z' },
    ],
  });
  await using mcp = await connectTo(h, now);
  const answer = await costs(mcp.client);
  expect(answer.breakdown.by).toBe('project');
  expect(answer.breakdown.rows.map((row) => row.key)).toEqual(['my-project', null]);
  expect(answer.sessions[0]).toMatchObject({ models: [null], project: null, topModel: null });
  expect(answer.sessions[1]).toMatchObject({ models: ['Z', 'b'], topModel: 'Z' });
  const models = await costs(mcp.client, { by: 'model', sort: 'requests' });
  expect(models.breakdown.rows.map((row) => row.key)).toEqual(['Z', 'b', null]);
  expect(models.sessions[0]?.sessionId).toBe('missing');
});

test('Session costs reject unknown zones, arbitrary history, empty names and incorrect types', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h);
  const reject = async (args: Record<string, unknown>) => {
    const result = await mcp.client.callTool({ arguments: args, name: 'session_costs' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    return textOf(result);
  };
  expect(await reject({ timeZone: 'Invalid/Zone' })).toContain('Invalid/Zone');
  await Promise.all(
    [
      { by: 'branch' },
      { from: '2026-12-01' },
      { page: 0 },
      { page: 1.5 },
      { page: '1' },
      { project: '' },
      { range: '1y' },
      { sort: 'project' },
      { system: '' },
      { timeZone: '' },
      { query: 'search' },
    ].map(reject),
  );
  expect(mcp.errors).toEqual([]);
});

test('a repeated local hour has two buckets, and a price change reaches them and the totals together', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  const late = Date.UTC(2026, 9, 25, 22, 58);
  await sql`INSERT INTO model_prices (model,valid_from,source,input_per_mtok,output_per_mtok,context_window)
    VALUES ('priced','2020-01-01','bundled',1,2,2000000)`;
  // 02:12 local time on either side of the change from UTC+2 to UTC+1.
  await timeline(late).addSession(sql, {
    id: 'repeated-hour',
    inputTokens: 1_000_000,
    model: 'priced',
    outputTokens: 0,
    requests: [-81960, -78360],
  });
  await using mcp = await connectTo(h, late);
  await sql`UPDATE model_prices SET input_per_mtok=10 WHERE model='priced'`;
  const input = { by: 'harness', timeZone: 'Europe/Berlin' };
  const before = await costs(mcp.client, input);
  expect(before.period.from).toBe('2026-10-24T22:00:00.000Z');
  expect(before.buckets).toHaveLength(25);
  expect(before.buckets.slice(2, 4).map((bucket) => bucket.pricedCostUsd)).toEqual([1, 1]);
  expect(before.totals.costUsd).toBe(2);
  expect(before.breakdown.rows).toMatchObject([{ costUsd: 2, key: 'claude-code' }]);
  await refreshSessionInsight(sql, { budgetMs: Number.POSITIVE_INFINITY });
  const after = await costs(mcp.client, input);
  expect(after.totals.costUsd).toBe(20);
  expect(after.buckets.slice(2, 4).map((bucket) => bucket.pricedCostUsd)).toEqual([10, 10]);
});
