import { expect, test } from 'bun:test';

import { NOW, startHub, timeline, unpair } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import { SQL } from 'bun';

import { isRunning } from '../lib/home-agents.ts';
import {
  agentsPeriod,
  readAgentsOverview,
  readPeriodSessions,
  sessionsPeriod,
} from './agents-overview.ts';

const { addProcess, addSession } = timeline(NOW);

const start = async () => {
  const h = await startHub();
  await h.db.sql`INSERT INTO systems (name) VALUES ('server-1'), ('laptop-1')`;
  await h.db.sql`
    INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
    VALUES ('test-model', '2020-01-01', 'bundled', 1, 2, 2000000)
  `;
  return h;
};

const read = async (h: Hub, input: Parameters<typeof readAgentsOverview>[1]) => {
  const overview = await readAgentsOverview(h.db.sql, input);
  const { sessions } = await h.db.sql.begin((tx) =>
    readPeriodSessions(tx, sessionsPeriod(agentsPeriod(input), input.now)),
  );
  const models = overview.breakdown.model.map(({ key, ...totals }) => ({ model: key, ...totals }));
  return { ...overview, models, sessions };
};

const view = (h: Hub) => read(h, { now: NOW, range: '7d', timeZone: 'UTC' });

test('Running agrees with table isRunning across clock tolerance and includes pre-midnight active Sessions', async () => {
  await using h = await start();
  const sessions = [
    { id: 'ahead', requests: [-600, 60] },
    { id: 'at-tolerance', requests: [-600, 300] },
    { id: 'only-future', requests: [60] },
    { id: 'day-ahead', requests: [-600, 86_400] },
  ];
  for (const { id, requests } of sessions) {
    // oxlint-disable-next-line no-await-in-loop -- fixture rows.
    await addSession(h.db.sql, { id, requests, system: 'server-1' });
  }

  const { running, table } = await readAgentsOverview(h.db.sql, {
    now: NOW,
    range: 'today',
    timeZone: 'UTC',
  });
  const counted = running.map(({ sessionId }) => sessionId).toSorted();
  const marked = table.sessions
    .filter(({ lastRequestAt }) => isRunning(lastRequestAt, NOW))
    .map(({ sessionId }) => sessionId)
    .toSorted();
  expect(counted).toEqual(['ahead', 'at-tolerance', 'only-future']);
  expect(marked).toEqual(counted);

  // Just after UTC midnight, a Session from 3 minutes before midnight is still Running.
  const midnight = Date.UTC(2026, 9, 25, 0, 2);
  await timeline(midnight).addSession(h.db.sql, {
    id: 'before-midnight',
    requests: [-180],
    system: 'laptop-1',
  });
  const atMidnight = await read(h, { now: midnight, range: 'today', timeZone: 'UTC' });
  expect(atMidnight.sessions).toEqual([]);
  expect(atMidnight.running.map(({ sessionId }) => sessionId)).toEqual(['before-midnight']);
});

test('30-day read completes on a single connection while the rest of the pool is reserved', async () => {
  await using h = await start();
  await addSession(h.db.sql, {
    id: 'snapshot',
    inputTokens: 1_000_000,
    model: 'test-model',
    outputTokens: 0,
    requests: [-3600],
  });
  const pool = new SQL(h.db.url, { max: 3 });
  const busy = [await pool.reserve(), await pool.reserve()];
  try {
    const settled = await Promise.race([
      readAgentsOverview(pool, { now: NOW, range: '30d', timeZone: 'UTC' }),
      Bun.sleep(5000).then(() => 'waited' as const),
    ]);
    if (typeof settled === 'string') {
      throw new Error('the 30-day read waited for a second connection');
    }
    expect(settled.totals.pricedCostUsd).toBe(1);
    expect(settled.roleSplit.classes.main.pricedCostUsd).toBe(1);
  } finally {
    await Promise.all(busy.map((c) => c.release()));
    await pool.close();
  }
});

test('Today respects local midnight (including subagents and DST changes), while 7d stays a trailing duration', async () => {
  await using h = await start();
  await addSession(h.db.sql, {
    id: 'overnight',
    inputTokens: 1_000_000,
    model: 'test-model',
    outputTokens: 0,
    requests: [-50_401, -50_400, -30],
    subagentRequests: [-20],
    system: 'server-1',
  });

  const berlin = await read(h, { now: NOW, range: 'today', timeZone: 'Europe/Berlin' });
  expect(berlin.from).toBe(Date.UTC(2026, 9, 5, 22));
  expect(berlin.totals).toEqual({ pricedCostUsd: 3, requests: 3, unpricedRequests: 0 });
  expect(berlin.sessions[0]).toMatchObject({ lastRequestAt: NOW - 20_000, sessionId: 'overnight' });

  const dstNow = Date.UTC(2026, 9, 25, 12);
  const azoresFrom = Date.UTC(2026, 9, 25);
  await timeline(dstNow).addSession(h.db.sql, {
    id: 'dst',
    inputTokens: 1_000_000,
    model: 'test-model',
    outputTokens: 0,
    requests: [(azoresFrom + 30 * 60_000 - dstNow) / 1000],
    system: 'server-1',
  });
  const azores = await read(h, { now: dstNow, range: 'today', timeZone: 'Atlantic/Azores' });
  expect(azores.from).toBe(azoresFrom);
  expect(azores.totals).toEqual({ pricedCostUsd: 1, requests: 1, unpricedRequests: 0 });

  const marNow = Date.UTC(2026, 2, 10, 12);
  expect(
    marNow - (await read(h, { now: marNow, range: '7d', timeZone: 'Europe/Berlin' })).from,
  ).toBe(604_800_000);
});

test('keeps source identities apart, retains unpaired history and unpriced lower bounds, and hides rederiving Sessions', async () => {
  await using h = await start();
  await addSession(h.db.sql, {
    harness: 'codex',
    id: 'same-id',
    inputTokens: 1_000_000,
    model: 'test-model',
    outputTokens: 0,
    requests: [-300, { at: -60, model: 'unknown' }],
    source: 'personal',
    system: 'server-1',
  });
  await addSession(h.db.sql, {
    harness: 'codex',
    id: 'same-id',
    inputTokens: 2_000_000,
    model: 'test-model',
    outputTokens: 0,
    requests: [-61],
    source: 'work',
    system: 'laptop-1',
  });
  await addSession(h.db.sql, { id: 'hidden', requests: [-10], system: 'server-1' });
  await h.db.sql`
    INSERT INTO rederiving_sessions (harness, system, source, session_id)
    VALUES ('claude-code', 'server-1', 'claude-code', 'hidden')
  `;
  await unpair(h.db.sql, 'laptop-1');

  const result = await view(h);
  expect(result.totals).toEqual({ pricedCostUsd: 3, requests: 3, unpricedRequests: 1 });
  expect(result.sessions.map(({ pricedCostUsd, source }) => ({ pricedCostUsd, source }))).toEqual([
    { pricedCostUsd: 2, source: 'work' },
    { pricedCostUsd: 1, source: 'personal' },
  ]);
});

test('enforces period boundary inclusivity/tolerance, omits gap Sessions, and spans resumed Sessions from first stretch', async () => {
  await using h = await start();
  const DAY_S = 86_400;
  await addProcess(h.db.sql, {
    end: -10 * DAY_S + 7200,
    pid: 1,
    start: -10 * DAY_S,
    system: 'server-1',
  });
  await addProcess(h.db.sql, { end: -600, pid: 2, start: -7200, system: 'server-1' });
  await addSession(h.db.sql, {
    id: 'resumed',
    inputTokens: 1_000_000,
    model: 'test-model',
    outputTokens: 0,
    requests: [-10 * DAY_S + 3600, -3600],
    system: 'server-1',
  });
  await addSession(h.db.sql, {
    id: 'boundary',
    inputTokens: 1_000_000,
    model: 'test-model',
    outputTokens: 0,
    requests: [{ at: -604_801, model: 'unknown' }, -604_800, 300, { at: 301, model: 'unknown' }],
    system: 'laptop-1',
  });
  await addSession(h.db.sql, { id: 'gap', requests: [-604_801, 301], system: 'server-1' });

  const result = await view(h);
  expect(result.totals).toEqual({ pricedCostUsd: 3, requests: 3, unpricedRequests: 0 });
  expect(
    result.sessions.map(({ firstRequestAt, lastRequestAt, sessionId }) => [
      sessionId,
      firstRequestAt,
      lastRequestAt,
    ]),
  ).toEqual([
    ['boundary', NOW - 604_801_000, NOW + 300_000],
    ['resumed', NOW - (10 * DAY_S - 3600) * 1000, NOW - 3_600_000],
  ]);
});

test('keeps the stored prices of whole and crossing Sessions alike while both wait for a price change, and excludes unlisted parser Sessions', async () => {
  await using h = await start();
  await addSession(h.db.sql, {
    harness: 'codex',
    id: 'whole',
    inputTokens: 1_000_000,
    model: 'test-model',
    outputTokens: 0,
    requests: [-50, -40],
    system: 'server-1',
  });
  await addSession(h.db.sql, {
    harness: 'codex',
    id: 'crossing',
    inputTokens: 1_000_000,
    model: 'test-model',
    outputTokens: 0,
    requests: [-691_200, -30],
    system: 'laptop-1',
  });
  await addSession(h.db.sql, {
    id: 'switched',
    model: 'old-model',
    requests: [-60],
    system: 'server-1',
  });
  await h.db.sql`UPDATE model_prices SET input_per_mtok = 10 WHERE model = 'test-model'`;
  await h.db.sql`UPDATE current_parsers SET version = version + 1 WHERE harness = 'claude-code'`;

  const result = await view(h);
  expect(result.sessions.map(({ pricedCostUsd, sessionId }) => [sessionId, pricedCostUsd])).toEqual(
    [
      ['whole', 2],
      ['crossing', 1],
    ],
  );
  expect(result.models).toEqual([
    { model: 'test-model', pricedCostUsd: 3, requests: 3, unpricedRequests: 0 },
  ]);
  expect(result.totals).toEqual({ pricedCostUsd: 3, requests: 3, unpricedRequests: 0 });
});

test('names projects by matched repository folder, falling back to working directory', async () => {
  await using h = await start();
  await addProcess(h.db.sql, {
    cwd: '/srv/trees/feature',
    end: -30,
    pid: 10,
    repository: '/srv/work/api',
    start: -400,
    system: 'server-1',
  });
  await addSession(h.db.sql, {
    id: 'in-worktree',
    lastCwd: '/srv/trees/feature',
    model: 'test-model',
    requests: [-300, -60],
    system: 'server-1',
  });
  await addSession(h.db.sql, {
    id: 'unmatched',
    lastCwd: '/srv/trees/other',
    model: 'test-model',
    requests: [-300, -60],
    system: 'server-1',
  });

  expect(Object.fromEntries((await view(h)).sessions.map((s) => [s.sessionId, s.project]))).toEqual(
    { 'in-worktree': 'api', unmatched: 'other' },
  );
});

test('totals models per request (including empty model), sorts models by code unit, and picks topModel with code-unit tiebreak', async () => {
  await using h = await start();
  await h.db.sql`
    INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
    VALUES ('B-model', '2020-01-01', 'bundled', 4, 8, 2000000)
  `;
  await addSession(h.db.sql, {
    id: 'tied',
    inputTokens: 1_000_000,
    model: 'a-model',
    outputTokens: 0,
    requests: [
      -500,
      { at: -400, model: 'B-model' },
      -300,
      { at: -200, model: 'B-model' },
      { at: -100, model: 'c-model' },
    ],
    system: 'server-1',
  });
  await addSession(h.db.sql, { id: 'blank', model: '', requests: [-50], system: 'laptop-1' });

  const result = await view(h);
  const tied = result.sessions.find((s) => s.sessionId === 'tied');
  const blank = result.sessions.find((s) => s.sessionId === 'blank');
  expect(tied?.models).toEqual(['B-model', 'a-model', 'c-model']);
  expect(tied?.topModel).toBe('B-model');
  expect(blank?.models).toEqual(['']);
  expect(result.models.find((m) => m.model === 'B-model')).toEqual({
    model: 'B-model',
    pricedCostUsd: 8,
    requests: 2,
    unpricedRequests: 0,
  });
  expect(result.models.find((m) => m.model === '')).toEqual({
    model: '',
    pricedCostUsd: 0,
    requests: 1,
    unpricedRequests: 1,
  });
});

test('a running Session carries its last hour of requests in twelve five-minute bins, all models and subagents, with no bin before its first request', async () => {
  await using h = await start();
  await h.db.sql`
    INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
    VALUES ('other-model', '2020-01-01', 'bundled', 1, 2, 2000000)
  `;
  // Offsets from 12:00; the page is read at 12:02, so the bins run from 11:05
  // and the last one holds 12:00 until the clock tolerance past now, 12:07,
  // which still counts.
  await addSession(h.db.sql, {
    id: 'steady',
    model: 'test-model',
    requests: [-7200, -3000, -2990, { at: -60, model: 'other-model' }, 150, 420],
    subagentRequests: [-30],
    system: 'server-1',
  });
  await addSession(h.db.sql, { id: 'fresh', requests: [-400, -100], system: 'laptop-1' });
  await addSession(h.db.sql, { id: 'stopped', requests: [-900], system: 'laptop-1' });

  const now = NOW + 120_000;
  const overview = await readAgentsOverview(h.db.sql, { now, range: 'today', timeZone: 'UTC' });
  expect(overview.recentEdges[0]).toBe(NOW - 55 * 60_000);
  expect(overview.recentEdges.at(-2)).toBe(NOW);
  expect(overview.recentEdges.at(-1)).toBe(now + 5 * 60_000);
  const bins = Object.fromEntries(
    overview.running.map(({ recentRequests, sessionId }) => [sessionId, recentRequests]),
  );
  expect(bins).toEqual({
    fresh: [null, null, null, null, null, null, null, null, null, 1, 1, 0],
    steady: [0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 2, 2],
  });
});
