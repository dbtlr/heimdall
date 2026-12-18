import { describe, expect, test } from 'bun:test';

import type {
  SessionAgent,
  SessionRequest,
  SessionStretch,
  SessionToolCall,
  SessionView,
} from '../server/session-view-types.ts';
import {
  PAUSE_MS,
  agentLanes,
  commandMarks,
  concurrentAt,
  contextFill,
  costBy,
  costByKind,
  density,
  descendantLanes,
  filterTrace,
  requestsCost,
  stretchAt,
  toolCounts,
  traceEntries,
} from './session.ts';
import type { AgentLane, TraceEntry } from './session.ts';

const MINUTE = 60_000;
const T0 = Date.UTC(2026, 9, 13, 16, 0, 0);
const at = (minutes: number): number => T0 + minutes * MINUTE;

let sequence = 0;

const request = (overrides: Partial<SessionRequest> = {}): SessionRequest => {
  sequence += 1;
  return {
    agentId: undefined,
    at: T0,
    cacheReadCostUsd: 0,
    cacheReadTokens: 0,
    cacheWriteCostUsd: 0,
    cacheWriteTokens: 0,
    contextTokens: 0,
    contextWindow: undefined,
    costUsd: 0,
    inputCostUsd: 0,
    inputTokens: 0,
    interrupted: false,
    model: 'opus',
    outputCostUsd: 0,
    outputTokens: 0,
    requestId: `r${sequence}`,
    skill: undefined,
    stopReason: 'tool_use',
    ...overrides,
  };
};

const requestAt = (minutes: number, overrides: Partial<SessionRequest> = {}): SessionRequest =>
  request({ at: at(minutes), ...overrides });

const agent = (agentId: string, overrides: Partial<SessionAgent> = {}): SessionAgent => ({
  agentId,
  agentType: undefined,
  depth: 1,
  effectiveRole: undefined,
  effectiveSeat: undefined,
  endedAt: at(60),
  parentAgentId: undefined,
  roleClass: 'delegated',
  startedAt: at(0),
  workflowPhase: undefined,
  workflowRun: undefined,
  ...overrides,
});

const call = (overrides: Partial<SessionToolCall> = {}): SessionToolCall => {
  sequence += 1;
  return {
    agentId: undefined,
    at: T0,
    callId: `c${sequence}`,
    kind: 'tool',
    mcpServer: undefined,
    name: 'Bash',
    requestId: undefined,
    ...overrides,
  };
};

const stretch = (overrides: Partial<SessionStretch> = {}): SessionStretch => ({
  candidates: 1,
  endedAt: at(10),
  link: 'linked',
  pid: 100,
  processId: 1,
  requests: 1,
  startedAt: at(0),
  ...overrides,
});

const view = (overrides: Partial<SessionView> = {}): SessionView => ({
  agents: [],
  branch: undefined,
  bucketMs: MINUTE,
  conversations: [],
  cpu: [],
  cwd: undefined,
  endedAt: at(60),
  harness: 'claude-code',
  harnessVersion: undefined,
  launch: {
    effectiveRole: undefined,
    effectiveSeat: undefined,
    launcher: undefined,
    role: undefined,
    roleClass: 'main',
    roleSource: undefined,
    seat: undefined,
    tree: undefined,
  },
  processes: [],
  project: undefined,
  requests: [],
  sessionId: 's1',
  source: 'local',
  startedAt: T0,
  stretches: [],
  system: 'box',
  toolCalls: [],
  totals: {
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    inputTokens: 0,
    mainRequests: 0,
    outputTokens: 0,
    pricedCostUsd: 0,
    requests: 0,
    unpricedRequests: 0,
  },
  ...overrides,
});

const lane = (overrides: Partial<AgentLane> = {}): AgentLane => ({
  agentId: undefined,
  agentType: undefined,
  costUsd: 0,
  depth: 0,
  endedAt: at(60),
  label: 'Main conversation',
  model: undefined,
  phase: undefined,
  requests: [],
  startedAt: T0,
  tokens: 0,
  toolCalls: 0,
  workflowRun: undefined,
  ...overrides,
});

const agentIds = (lanes: readonly AgentLane[]) => lanes.map((entry) => entry.agentId);
const entryKinds = (entries: readonly TraceEntry[]) => entries.map((entry) => entry.kind);
const entriesOf = (source: SessionView) => traceEntries(source, agentLanes(source));

describe('agentLanes', () => {
  test('builds main and subagent lanes with spans, labels, tool counts, tokens, majority model, and cost', () => {
    const emptyMain = agentLanes(view({ endedAt: at(30), startedAt: at(4) }))[0];
    expect(emptyMain).toMatchObject({
      costUsd: 0,
      endedAt: at(30),
      model: undefined,
      startedAt: at(4),
    });

    const lateSub = requestAt(9, { agentId: 'a', costUsd: undefined, model: 'opus' });
    const earlySub = requestAt(3, { agentId: 'a', costUsd: 0.25, model: 'opus' });
    const lanes = agentLanes(
      view({
        agents: [
          agent('a', {
            agentType: 'Explore',
            endedAt: at(20),
            startedAt: at(2),
            workflowPhase: 'scan',
          }),
          agent('b', { startedAt: at(4) }),
        ],
        requests: [
          requestAt(2, {
            cacheReadTokens: 999,
            costUsd: 0.25,
            inputTokens: 10,
            model: 'sonnet',
            outputTokens: 5,
          }),
          requestAt(5, { costUsd: 0.5, inputTokens: 1, model: 'opus', outputTokens: 2 }),
          requestAt(8, { costUsd: 0.25, model: 'opus' }),
          requestAt(9, { costUsd: 0, model: 'sonnet' }),
          lateSub,
          earlySub,
        ],
        toolCalls: [
          call({ agentId: 'a' }),
          call({ agentId: 'a' }),
          call({ agentId: 'a', kind: 'command', name: '/clear' }),
          call({ agentId: undefined }),
        ],
      }),
    );

    expect(lanes.map((entry) => entry.label)).toEqual(['Main conversation', 'Explore', 'Subagent']);
    expect(lanes[0]).toMatchObject({
      costUsd: 1,
      depth: 0,
      endedAt: at(9),
      model: 'sonnet',
      startedAt: at(2),
      tokens: 18,
      toolCalls: 1,
    });
    expect(lanes[1]).toMatchObject({
      costUsd: undefined,
      phase: 'scan',
      requests: [earlySub, lateSub],
      toolCalls: 2,
    });
    expect(lanes[2]).toMatchObject({ costUsd: 0, model: undefined, requests: [], tokens: 0 });
  });

  test('orders children under parents by start time, computes tree depth, and promotes unknown parents', () => {
    const lanes = agentLanes(
      view({
        agents: [
          agent('late', { depth: 4, parentAgentId: 'gone', startedAt: at(30) }),
          agent('child-b', { parentAgentId: 'first', startedAt: at(15) }),
          agent('grandchild', { parentAgentId: 'child-a', startedAt: at(16) }),
          agent('first', { startedAt: at(10) }),
          agent('child-a', { parentAgentId: 'first', startedAt: at(12) }),
        ],
      }),
    );
    expect(agentIds(lanes)).toEqual([
      undefined,
      'first',
      'child-a',
      'grandchild',
      'child-b',
      'late',
    ]);
    expect(lanes.map((entry) => entry.depth)).toEqual([0, 1, 2, 3, 2, 1]);
  });

  test('groups workflow agents after plain ones by first start and inherits workflowRun to descendants', () => {
    const lanes = agentLanes(
      view({
        agents: [
          agent('w2', { startedAt: at(5), workflowRun: 'run-2' }),
          agent('w1-root', { startedAt: at(20), workflowRun: 'run-1' }),
          agent('w1-kid', { parentAgentId: 'w1-root', startedAt: at(25) }),
          agent('plain', { startedAt: at(50) }),
        ],
      }),
    );
    expect(lanes.map((entry) => [entry.agentId, entry.workflowRun, entry.depth])).toEqual([
      [undefined, undefined, 0],
      ['plain', undefined, 1],
      ['w2', 'run-2', 1],
      ['w1-root', 'run-1', 1],
      ['w1-kid', 'run-1', 2],
    ]);
  });
});

describe('descendantLanes', () => {
  test('returns deeper lanes immediately following the target lane', () => {
    const lanes = agentLanes(
      view({
        agents: [
          agent('a', { startedAt: at(1) }),
          agent('b', { parentAgentId: 'a', startedAt: at(2) }),
          agent('c', { parentAgentId: 'b', startedAt: at(3) }),
          agent('d', { startedAt: at(4) }),
        ],
      }),
    );
    const laneOf = (id: string | undefined) => {
      const found = lanes.find((entry) => entry.agentId === id);
      if (!found) {
        throw new Error(`missing lane ${String(id)}`);
      }
      return found;
    };

    expect(agentIds(descendantLanes(lanes, laneOf(undefined)))).toEqual(['a', 'b', 'c', 'd']);
    expect(agentIds(descendantLanes(lanes, laneOf('a')))).toEqual(['b', 'c']);
    expect(descendantLanes(lanes, laneOf('c'))).toEqual([]);
    expect(descendantLanes(lanes, laneOf('d'))).toEqual([]);
  });
});

describe('costByKind', () => {
  test('sums priced kinds costliest first, excludes unpriced requests, and returns all four kinds when empty', () => {
    const kinds = costByKind([
      request({
        cacheReadCostUsd: 0.5,
        cacheReadTokens: 500,
        costUsd: 0.9,
        inputCostUsd: 0.1,
        inputTokens: 10,
        outputCostUsd: 0.3,
        outputTokens: 30,
      }),
      request({
        cacheReadCostUsd: 0.25,
        cacheReadTokens: 250,
        costUsd: 0.25,
      }),
      request({
        costUsd: undefined,
        inputCostUsd: undefined,
        inputTokens: 99,
        outputCostUsd: undefined,
        outputTokens: 99,
      }),
    ]);
    expect(kinds).toEqual([
      { costUsd: 0.75, kind: 'cacheRead', tokens: 750 },
      { costUsd: 0.3, kind: 'output', tokens: 30 },
      { costUsd: 0.1, kind: 'input', tokens: 10 },
      { costUsd: 0, kind: 'cacheWrite', tokens: 0 },
    ]);

    const empty = costByKind([]);
    expect(empty.map((entry) => entry.kind).toSorted()).toEqual([
      'cacheRead',
      'cacheWrite',
      'input',
      'output',
    ]);
    expect(empty.every((entry) => entry.costUsd === 0 && entry.tokens === 0)).toBe(true);
  });
});

describe('contextFill and commandMarks', () => {
  test('contextFill lists main-conversation context points only', () => {
    expect(
      contextFill([
        requestAt(0, { contextTokens: 100, contextWindow: 200_000 }),
        requestAt(1, { agentId: 'a', contextTokens: 999 }),
        requestAt(2, { contextTokens: 300, contextWindow: undefined }),
      ]),
    ).toEqual([
      { t: at(0), tokens: 100, window: 200_000 },
      { t: at(2), tokens: 300, window: undefined },
    ]);
  });

  test('commandMarks attaches before/after only for main compact commands that shrink main context', () => {
    const requests = [
      requestAt(0, { contextTokens: 100 }),
      requestAt(10, { contextTokens: 900 }),
      requestAt(12, { agentId: 'a', contextTokens: 1 }),
      requestAt(20, { contextTokens: 50 }),
    ];

    expect(
      commandMarks(requests, [
        call({ at: at(-5), kind: 'command', name: 'compact' }),
        call({ at: at(5), kind: 'command', name: 'compact' }),
        call({ at: at(10), kind: 'command', name: 'compact' }),
        call({ at: at(15), kind: 'command', name: 'rewind' }),
        call({ at: at(30), kind: 'command', name: 'compact' }),
        call({ at: at(5), kind: 'tool', name: 'Bash' }),
        call({ agentId: 'a', at: at(15), kind: 'command', name: 'compact' }),
      ]),
    ).toEqual([
      { after: undefined, at: at(-5), before: undefined, name: 'compact' },
      { after: undefined, at: at(5), before: undefined, name: 'compact' },
      { after: 50, at: at(10), before: 900, name: 'compact' },
      { after: undefined, at: at(15), before: undefined, name: 'rewind' },
      { after: undefined, at: at(30), before: undefined, name: 'compact' },
    ]);
  });
});

describe('costBy and toolCounts', () => {
  test('costBy groups by model or skill costliest first', () => {
    expect(
      costBy(
        [
          request({ costUsd: 1, model: 'sonnet' }),
          request({ costUsd: 2, model: 'opus' }),
          request({ costUsd: 3, model: 'sonnet' }),
        ],
        'model',
      ),
    ).toEqual([
      { costUsd: 4, key: 'sonnet', requests: 2 },
      { costUsd: 2, key: 'opus', requests: 1 },
    ]);

    expect(
      costBy(
        [
          request({ costUsd: 1, skill: undefined }),
          request({ costUsd: 5, skill: 'review' }),
          request({ costUsd: 1, skill: undefined }),
        ],
        'skill',
      ),
    ).toEqual([
      { costUsd: 5, key: 'review', requests: 1 },
      { costUsd: 2, key: undefined, requests: 2 },
    ]);
  });

  test('costBy leaves groups with any unpriced request undefined and sorts them after priced ones', () => {
    expect(
      costBy(
        [
          request({ costUsd: undefined, model: 'mystery' }),
          request({ costUsd: undefined, model: 'mystery' }),
          request({ costUsd: 0.5, model: 'opus' }),
          request({ costUsd: undefined, model: 'other' }),
          request({ costUsd: 1, model: 'mystery' }),
        ],
        'model',
      ),
    ).toEqual([
      { costUsd: 0.5, key: 'opus', requests: 1 },
      { costUsd: undefined, key: 'mystery', requests: 3 },
      { costUsd: undefined, key: 'other', requests: 1 },
    ]);
  });

  test('toolCounts sorts most called first, splits by MCP server, and excludes commands', () => {
    expect(
      toolCounts([
        call({ mcpServer: 'alpha', name: 'search' }),
        call({ mcpServer: 'beta', name: 'search' }),
        call({ mcpServer: 'beta', name: 'search' }),
        call({ name: 'search' }),
        call({ kind: 'command', name: '/clear' }),
      ]),
    ).toEqual([
      { calls: 2, mcpServer: 'beta', name: 'search' },
      { calls: 1, mcpServer: 'alpha', name: 'search' },
      { calls: 1, mcpServer: undefined, name: 'search' },
    ]);
  });
});

describe('traceEntries and filterTrace', () => {
  test('orders entries chronologically with same-moment precedence, attaches tools, counts nested subagents, and tracks skill entries', () => {
    const q1 = requestAt(0, { requestId: 'q1', skill: 'review', stopReason: 'end_turn' });
    const q2 = requestAt(PAUSE_MS / MINUTE, { requestId: 'q2', skill: 'review' });
    const q3 = requestAt(PAUSE_MS / MINUTE + 1, { requestId: 'q3', skill: undefined });
    const qSub = requestAt(1, { agentId: 'a', skill: 'ignored' });
    const bash = call({ at: T0, requestId: 'q1' });
    const slash = call({ at: T0, kind: 'command', name: '/go', requestId: 'q1' });
    const subSlash = call({ agentId: 'a', at: at(1), kind: 'command', name: '/sub' });

    const source = view({
      agents: [
        agent('a', { startedAt: T0 }),
        agent('a-child', { parentAgentId: 'a', startedAt: at(1) }),
      ],
      branch: 'main',
      cwd: '/work',
      requests: [q2, q1, qSub, q3],
      stretches: [stretch({ startedAt: T0 })],
      toolCalls: [bash, slash, subSlash],
    });
    const entries = entriesOf(source);

    expect(entryKinds(entries.filter((entry) => entry.at === T0))).toEqual([
      'start',
      'link',
      'command',
      'skill',
      'subagent',
      'request',
      'pause',
    ]);
    expect(entries.find((entry) => entry.kind === 'request')).toMatchObject({
      request: q1,
      toolCalls: [bash],
    });
    expect(entries.filter((entry) => entry.kind === 'subagent')).toMatchObject([{ nested: 1 }]);
    expect(entries.filter((entry) => entry.kind === 'skill')).toEqual([
      { at: T0, kind: 'skill', skill: 'review' },
    ]);
    expect(entries.filter((entry) => entry.kind === 'command')).toEqual([
      { at: T0, kind: 'command', name: '/go' },
    ]);
  });

  test('detects pauses at PAUSE_MS between main requests only and marks waiting from end_turn', () => {
    const withPause = entriesOf(
      view({
        agents: [agent('a')],
        requests: [
          requestAt(0, { stopReason: 'end_turn' }),
          requestAt(2, { agentId: 'a' }),
          requestAt(PAUSE_MS / MINUTE, { stopReason: 'tool_use' }),
          requestAt(PAUSE_MS / MINUTE + 10, { stopReason: 'tool_use' }),
        ],
      }),
    );
    expect(withPause.filter((entry) => entry.kind === 'pause')).toEqual([
      { at: at(0), kind: 'pause', ms: PAUSE_MS, waiting: true },
      { at: at(PAUSE_MS / MINUTE), kind: 'pause', ms: 10 * MINUTE, waiting: false },
    ]);

    const shortGap = entriesOf(
      view({ requests: [requestAt(0), { ...requestAt(0), at: T0 + PAUSE_MS - 1 }] }),
    );
    expect(entryKinds(shortGap)).not.toContain('pause');
  });

  test('filterTrace selects everything, main, subagents, or tool-calling requests', () => {
    const startEntry: TraceEntry = { at: at(0), branch: undefined, cwd: undefined, kind: 'start' };
    const stretchEntry: TraceEntry = { at: at(0), kind: 'link', stretch: stretch() };
    const plainRequest: TraceEntry = {
      at: at(1),
      kind: 'request',
      request: requestAt(1),
      toolCalls: [],
    };
    const toolRequest: TraceEntry = {
      at: at(2),
      kind: 'request',
      request: requestAt(2),
      toolCalls: [call()],
    };
    const subagentEntry: TraceEntry = { at: at(3), kind: 'subagent', lane: lane(), nested: 0 };
    const commandEntry: TraceEntry = { at: at(4), kind: 'command', name: '/x' };
    const skillEntry: TraceEntry = { at: at(5), kind: 'skill', skill: 'review' };
    const pauseEntry: TraceEntry = { at: at(6), kind: 'pause', ms: PAUSE_MS, waiting: false };
    const all = [
      startEntry,
      stretchEntry,
      plainRequest,
      toolRequest,
      subagentEntry,
      commandEntry,
      skillEntry,
      pauseEntry,
    ];

    expect(filterTrace(all, 'everything')).toEqual(all);
    expect(filterTrace(all, 'main')).toEqual([
      startEntry,
      stretchEntry,
      plainRequest,
      toolRequest,
      commandEntry,
      skillEntry,
      pauseEntry,
    ]);
    expect(filterTrace(all, 'subagents')).toEqual([startEntry, stretchEntry, subagentEntry]);
    expect(filterTrace(all, 'tools')).toEqual([startEntry, stretchEntry, toolRequest]);
  });
});

describe('concurrentAt, density, and stretchAt', () => {
  test('concurrentAt counts other lanes within ±1 minute inclusive, busiest first, honoring except', () => {
    const sub = (agentId: string, minutes: number[]) =>
      lane({ agentId, requests: minutes.map((minute) => requestAt(minute, { agentId })) });
    const main = lane({ requests: [requestAt(10), requestAt(10.5)] });
    const edge = lane({
      agentId: 'edge',
      requests: [
        request({ agentId: 'edge', at: at(10) - MINUTE }),
        request({ agentId: 'edge', at: at(10) + MINUTE + 1 }),
      ],
    });

    const fromMain = concurrentAt(
      [main, sub('few', [10]), sub('many', [9.5, 10, 10.9]), sub('far', [20]), edge],
      at(10),
      undefined,
    );
    expect(fromMain.map((entry) => [entry.lane.agentId, entry.requests])).toEqual([
      ['many', 3],
      ['few', 1],
      ['edge', 1],
    ]);
    expect(concurrentAt([main], at(10), undefined)).toEqual([]);
    expect(
      concurrentAt([main, sub('a', [10]), sub('b', [10])], at(10), 'a').map((e) => e.lane.agentId),
    ).toEqual([undefined, 'b']);
  });

  test('density bins all agents’ requests in window slices and ignores outside requests', () => {
    const window = { from: at(0), to: at(10) };
    expect(
      density(
        [requestAt(0), requestAt(1, { agentId: 'a' }), requestAt(4.9), requestAt(5), requestAt(9)],
        window,
        2,
      ),
    ).toEqual([3, 2]);
    expect(density([requestAt(10)], window, 5)).toEqual([0, 0, 0, 0, 1]);
    expect(density([requestAt(-1), requestAt(10.5)], window, 4)).toEqual([0, 0, 0, 0]);
  });

  test('stretchAt returns the containing stretch, latest prior stretch in gaps, or undefined before all', () => {
    const first = stretch({ endedAt: at(10), startedAt: at(0) });
    const second = stretch({ endedAt: at(40), startedAt: at(30) });

    expect(stretchAt([first, second], at(5))).toBe(first);
    expect(stretchAt([first, second], at(20))).toBe(first);
    expect(stretchAt([first, second], at(35))).toBe(second);
    expect(stretchAt([first, second], at(-1))).toBeUndefined();
    expect(stretchAt([], at(0))).toBeUndefined();
  });
});

test('requestsCost states a set of requests the way every list-price amount reads', () => {
  const priced = request({ costUsd: 0.25 });
  const unpriced = request({ costUsd: undefined });
  expect(requestsCost([priced, priced])).toEqual({ pricedCostUsd: 0.5, text: '$0.50' });
  expect(requestsCost([priced, unpriced])).toEqual({ pricedCostUsd: 0.25, text: 'At least $0.25' });
  expect(requestsCost([unpriced])).toEqual({ pricedCostUsd: 0, text: 'No list price' });
});
