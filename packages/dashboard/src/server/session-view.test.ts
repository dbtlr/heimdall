import { describe, expect, test } from 'bun:test';

import { NOW, push, report, startHub, timeline } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';

import { parseSessionInput, readSessionView } from './session-view.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const { addProcess, addSession, addVitals } = timeline(NOW);
const KEY = { harness: 'claude-code', sessionId: 's1', source: 'claude-code', system: 'server-1' };

const hear = async (h: Hub, from: number, to: number) => {
  h.clock.now = NOW;
  const times = Array.from(
    { length: Math.floor((to - from) / 15) },
    (_, i) => NOW + (from + i * 15) * SECOND,
  );
  const response = await push(h.hub, report('server-1', times), { token: 'server-token' });
  expect(response.status).toBe(200);
};

const price = (h: Hub) => h.db.sql`
  INSERT INTO model_prices (
    model, valid_from, source, input_per_mtok, output_per_mtok, cache_read_per_mtok,
    cache_write_5m_per_mtok, cache_write_1h_per_mtok, context_window
  )
  VALUES ('priced-model', '2020-01-01', 'bundled', 4, 20, 0.5, 5, 10, 200000)
`;

const start = async () => {
  const h = await startHub();
  await h.db.sql`
    INSERT INTO systems (name, last_seen_at) VALUES ('server-1', now()), ('laptop-1', now())
    ON CONFLICT DO NOTHING
  `;
  return h;
};

const view = async (h: Hub, key: Partial<typeof KEY> = {}) => {
  const found = await readSessionView(h.db.sql, { ...KEY, ...key });
  if (found === undefined) {
    throw new Error('no Session view');
  }
  return found;
};

describe('parseSessionInput', () => {
  test('accepts a 4-part Session key and names any missing or empty part', () => {
    expect(parseSessionInput({ ...KEY })).toEqual(KEY);
    expect(() => parseSessionInput({ ...KEY, system: undefined })).toThrow('system');
    expect(() => parseSessionInput({ ...KEY, sessionId: '' })).toThrow('sessionId');
    expect(() => parseSessionInput(undefined)).toThrow('harness');
  });
});

describe('readSessionView', () => {
  test('reads Session identity, project fallback, and subagent-extended span, and returns undefined for unknown keys', async () => {
    await using h = await start();
    await addSession(h.db.sql, {
      firstCwd: '/srv/work/old',
      gitBranch: 'feature/view',
      harnessVersion: '2.4.1',
      id: 's1',
      lastCwd: '/srv/work/notes',
      requests: [-600, -300],
      subagents: [{ agentId: 'a1', depth: 1, requests: [-900, -100] }],
      system: 'server-1',
    });

    expect(await readSessionView(h.db.sql, { ...KEY, sessionId: 'nobody' })).toBeUndefined();
    expect(await readSessionView(h.db.sql, { ...KEY, source: 'other' })).toBeUndefined();
    expect(await view(h)).toMatchObject({
      ...KEY,
      branch: 'feature/view',
      cwd: '/srv/work/notes',
      endedAt: NOW - 100 * SECOND,
      harnessVersion: '2.4.1',
      project: 'notes',
      startedAt: NOW - 900 * SECOND,
    });
  });

  test('orders requests oldest first with per-kind costs, interrupted flag, and unpriced lower-bound totals', async () => {
    await using h = await start();
    await price(h);
    await addSession(h.db.sql, {
      id: 's1',
      model: 'priced-model',
      requests: [
        { at: -300, inputTokens: 1_000_000, outputTokens: 0, stopReason: 'end_turn' },
        {
          at: -600,
          cacheReadTokens: 2_000_000,
          cacheWriteTokens: 1_000_000,
          inputTokens: 1_000_000,
          outputTokens: 500_000,
          skill: 'review',
          stopReason: null,
        },
        { at: -100, model: 'mystery-model' },
      ],
      system: 'server-1',
    });

    const { requests, totals } = await view(h);
    expect(requests.map(({ requestId }) => requestId)).toEqual(['s1-1', 's1-0', 's1-2']);
    expect(requests[0]).toMatchObject({
      cacheReadCostUsd: 1,
      cacheWriteCostUsd: 5,
      contextTokens: 4_000_000,
      contextWindow: 200_000,
      costUsd: 20,
      inputCostUsd: 4,
      interrupted: true,
      outputCostUsd: 10,
      skill: 'review',
      stopReason: undefined,
    });
    expect(requests[1]).toMatchObject({ costUsd: 4, interrupted: false, stopReason: 'end_turn' });
    expect(requests[2]).toMatchObject({ costUsd: undefined, inputCostUsd: undefined });
    expect(totals).toMatchObject({
      costUsd: undefined,
      mainRequests: 3,
      pricedCostUsd: 24,
      requests: 3,
      unpricedRequests: 1,
    });
  });

  test('lists subagent hierarchy/workflows and tool calls with request/MCP/command attribution', async () => {
    await using h = await start();
    await addSession(h.db.sql, {
      id: 's1',
      requests: [-900, -100],
      subagents: [
        { agentId: 'a1', agentType: 'Explore', depth: 1, requests: [-800, -700] },
        { agentId: 'a2', depth: 2, parentAgentId: 'a1', requests: [-750] },
        {
          agentId: 'w1',
          depth: 1,
          requests: [-500, -400],
          workflowPhase: 'review',
          workflowRun: 'run-7',
        },
      ],
      system: 'server-1',
      toolCalls: [
        { at: -590, kind: 'tool', name: 'Bash', requestIndex: 1 },
        { at: -950, kind: 'command', name: '/review' },
        { agentId: 'a1', at: -790, mcpServer: 'github', name: 'search', requestIndex: 0 },
      ],
    });

    const { agents, requests, toolCalls, totals } = await view(h);
    expect(
      agents.map(({ agentId, depth, parentAgentId, workflowRun }) => [
        agentId,
        depth,
        parentAgentId,
        workflowRun,
      ]),
    ).toEqual([
      ['a1', 1, undefined, undefined],
      ['a2', 2, 'a1', undefined],
      ['w1', 1, undefined, 'run-7'],
    ]);
    expect(requests.map(({ agentId }) => agentId)).toEqual([
      undefined,
      'a1',
      'a2',
      'a1',
      'w1',
      'w1',
      undefined,
    ]);
    expect(totals).toMatchObject({ mainRequests: 2, requests: 7 });
    expect(toolCalls).toMatchObject([
      { agentId: undefined, kind: 'command', name: '/review', requestId: undefined },
      { agentId: 'a1', kind: 'tool', mcpServer: 'github', name: 'search', requestId: 's1-a1-0' },
      { agentId: undefined, kind: 'tool', name: 'Bash', requestId: 's1-1' },
    ]);
  });

  test('links stretches to single processes (leaving ambiguous unlinked), computes process cores, and names linked worktrees by repository', async () => {
    await using h = await start();
    await hear(h, -10_800, 0);
    await addProcess(h.db.sql, {
      cpuCores: 2,
      cwd: '/srv/trees/feature',
      end: -5000,
      pid: 10,
      repository: '/srv/work/api',
      start: -9000,
      system: 'server-1',
    });
    for (const pid of [20, 21]) {
      // oxlint-disable-next-line no-await-in-loop -- two candidate processes.
      await addProcess(h.db.sql, {
        cpuCores: 1,
        cwd: '/srv/trees/feature',
        end: -1000,
        pid,
        repository: '/srv/work/api',
        start: -4000,
        system: 'server-1',
      });
    }
    await addSession(h.db.sql, {
      id: 's1',
      lastCwd: '/srv/trees/feature',
      requests: [-8500, -8000, -3500, -3000],
      system: 'server-1',
    });

    const found = await view(h);
    expect(found).toMatchObject({
      bucketMs: 2 * MINUTE,
      cwd: '/srv/trees/feature',
      project: 'api',
    });
    expect(found.stretches).toEqual([
      {
        candidates: 1,
        endedAt: NOW - 8000 * SECOND,
        link: 'linked',
        pid: 10,
        processId: expect.any(Number),
        requests: 2,
        startedAt: NOW - 8500 * SECOND,
      },
      {
        candidates: 2,
        endedAt: NOW - 3000 * SECOND,
        link: 'ambiguous',
        pid: undefined,
        processId: undefined,
        requests: 2,
        startedAt: NOW - 3500 * SECOND,
      },
    ]);
    expect(found.processes).toHaveLength(1);
    expect(found.processes[0]).toMatchObject({ pid: 10, project: 'api' });
    expect(found.processes[0]?.points[1]?.cores).toBeCloseTo(2, 5);
  });

  test('reads System CPU from raw samples, falls back to 5m rollups when pruned, and ignores other Systems', async () => {
    await using h = await start();
    await addVitals(h.db.sql, 'laptop-1', -3600, 99);
    await addVitals(h.db.sql, 'server-1', -3600, 10);
    await addVitals(h.db.sql, 'server-1', -3590, 30);
    await addVitals(h.db.sql, 'server-1', -30, 70);
    await addSession(h.db.sql, { id: 's1', requests: [-3600, -30], system: 'server-1' });

    const raw = await view(h);
    expect(raw.bucketMs).toBe(MINUTE);
    expect(raw.cpu).toEqual([
      { average: 20, high: 30, low: 10, t: NOW - 3600 * SECOND },
      { average: 70, high: 70, low: 70, t: NOW - 60 * SECOND },
    ]);

    // Partially pruning older raw samples switches the whole Session to 5-minute rollups.
    await h.db.sql`DELETE FROM vitals_samples WHERE t < ${new Date(NOW - 3000 * SECOND)}`;
    const rolled = await view(h);
    expect(rolled.bucketMs).toBe(5 * MINUTE);
    expect(rolled.cpu).toEqual([
      { average: 20, high: 30, low: 10, t: NOW - 3600 * SECOND },
      { average: 70, high: 70, low: 70, t: NOW - 300 * SECOND },
    ]);
  });

  test('bins long Sessions within 90 buckets on an epoch-aligned grid', async () => {
    await using h = await start();
    for (const day of [100, 50, 1]) {
      // oxlint-disable-next-line no-await-in-loop -- three fixture rows.
      await addVitals(h.db.sql, 'server-1', -day * 86_400, 40);
    }
    await addProcess(h.db.sql, {
      cpuCores: 1,
      cwd: '/srv/work/api',
      end: -50 * 86_400 + 7200,
      pid: 10,
      readings: 'both',
      seenFrom: -50 * 86_400,
      seenTo: -50 * 86_400 + 3600,
      start: -50 * 86_400 - 3600,
      system: 'server-1',
    });
    await addSession(h.db.sql, {
      id: 's1',
      lastCwd: '/srv/work/api',
      requests: [-100 * 86_400, -50 * 86_400 + 600, -50 * 86_400 + 1200, -1],
      system: 'server-1',
    });

    const { bucketMs, cpu, processes } = await view(h);
    expect(bucketMs).toBe(2 * DAY);
    expect(cpu.length).toBeLessThanOrEqual(90);
    const times = [...cpu.map(({ t }) => t), ...(processes[0]?.points.map(({ t }) => t) ?? [])];
    expect(times.length).toBeGreaterThan(2);
    for (const t of times) {
      expect(t % bucketMs).toBe(0);
    }
  });

  test('skips rollup-only process cores when buckets are narrower than 5m, and bins them at wide widths', async () => {
    await using h = await start();
    await hear(h, -10_800, 0);
    await addProcess(h.db.sql, {
      cpuCores: 2,
      cwd: '/srv/trees/feature',
      end: -5000,
      pid: 10,
      readings: 'rollups',
      repository: '/srv/work/api',
      start: -9000,
      system: 'server-1',
    });
    await addSession(h.db.sql, {
      id: 's1',
      lastCwd: '/srv/trees/feature',
      requests: [-8500, -8000],
      system: 'server-1',
    });
    expect((await view(h)).processes).toEqual([]);

    await using g = await start();
    await addVitals(g.db.sql, 'server-1', -2 * 86_400, 10);
    await addProcess(g.db.sql, {
      cpuCores: 2,
      cwd: '/srv/trees/feature',
      end: -86_400 + 7200,
      pid: 10,
      readings: 'rollups',
      repository: '/srv/work/api',
      seenFrom: -86_400,
      seenTo: -86_400 + 7200,
      start: -86_400 - 3600,
      system: 'server-1',
    });
    await addSession(g.db.sql, {
      id: 's1',
      lastCwd: '/srv/trees/feature',
      requests: [-2 * 86_400, -86_400 + 600, -86_400 + 1200, 0],
      system: 'server-1',
    });
    const wide = await view(g);
    expect(wide.bucketMs).toBe(HOUR);
    expect(wide.processes[0]).toMatchObject({ project: 'api' });
    expect(wide.processes[0]?.points[0]?.cores).toBeCloseTo((2 * 3585) / 3600, 5);
  });
});
