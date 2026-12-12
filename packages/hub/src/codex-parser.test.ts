import { beforeAll, describe, expect, test } from 'bun:test';

import type { SQL } from 'bun';

import { CLAUDE_CODE_PARSER_VERSION } from './claude-code-parser.ts';
import { codexParser, requestIdOf } from './codex-parser.ts';
import { syncPrices } from './price-table.ts';
import { projectTranscripts } from './projection.ts';
import { refreshSessionInsight } from './stored-insight.ts';
import { assistant, jsonl as claudeJsonl, mainPath } from './testing/claude-code.ts';
import {
  at,
  CHILD,
  CACHE_WRITE,
  FINAL_USAGE,
  FORK,
  completed,
  jsonl,
  MAIN,
  LEGACY_FORK,
  INTERRUPTED,
  NESTED,
  NESTED_FILE,
  meta,
  message,
  produced,
  rolloutPath,
  SESSION,
  skillMessage,
  TOOLS,
  turn,
  tokenCount,
  turnStarted,
  usage,
  withUsage,
} from './testing/codex.ts';
import { NOW, openGeneration, push, report, sendChunk, startHub } from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';
import { startTestServer } from './testing/postgres.ts';
import { deleteTranscripts } from './transcripts.ts';

const parse = (content: string) =>
  codexParser.parse({
    complete: true,
    content: new TextEncoder().encode(content),
    factLimit: 100_000,
    offset: 0,
    path: rolloutPath(),
  });

describe('Codex rollouts', () => {
  test('requestIdOf identifies explicit response ids and rejects thread, item, prose, and overlong ids', () => {
    expect(requestIdOf(usage('resp-hook', 't'))).toBe('resp-hook');
    expect(requestIdOf({ payload: { response_id: 'resp-explicit' }, type: 'event_msg' })).toBe(
      'resp-explicit',
    );
    for (const record of [
      tokenCount(),
      completed({ id: 'item-1', type: 'FileChange' }),
      skillMessage(),
      { payload: { response_id: 'prose id' } },
      { payload: { response_id: 'r'.repeat(256) } },
      meta(),
      { payload: { id: 'item-id' }, type: 'response_item' },
      { payload: { id: 'generic-id' } },
      { id: 'outer-id' },
      { payload: {} },
      null,
    ]) {
      expect(requestIdOf(record)).toBeNull();
    }
  });

  test('session_meta sets owner/span, per-response usage reconciles with cumulative totals, and interrupted responses are absent', () => {
    const version = '0.162.1';
    const metaBatch = parse(jsonl([meta({ version })]));
    expect(metaBatch.owner).toEqual({ agentId: null, sessionId: SESSION });
    expect(metaBatch.span?.first).toEqual({
      at: Date.UTC(2026, 9, 6, 12),
      cwd: '/work/project',
      gitBranch: null,
      version,
    });

    const batch = parse(MAIN);
    expect(
      batch.requests.map((r) => [r.requestId, r.model, r.stopReason, r.contextWindow]),
    ).toEqual([
      ['resp-1', 'gpt-5.4', 'completed', 258_400],
      ['resp-2', 'gpt-5.4-mini', 'completed', 258_400],
    ]);
    expect(batch.requests.reduce((sum, r) => sum + r.input + r.cacheRead, 0)).toBe(
      FINAL_USAGE.input_tokens,
    );
    expect(batch.requests.reduce((sum, r) => sum + r.output, 0)).toBe(FINAL_USAGE.output_tokens);
    expect(batch.requests.reduce((sum, r) => sum + r.cacheRead, 0)).toBe(
      FINAL_USAGE.cached_input_tokens,
    );
    expect(batch.requests.reduce((sum, r) => sum + (r.reasoning ?? 0), 0)).toBe(
      FINAL_USAGE.reasoning_output_tokens,
    );

    const interrupted = parse(INTERRUPTED);
    expect(interrupted.requests).toEqual([]);
    expect(interrupted.unreadableLines).toBe(0);
  });

  test('handles fork subagent linking, explicit ordinal replay cutoff, exec forks as own Sessions, and legacy forks as unreadable', () => {
    const fork = parse(FORK);
    expect(fork.owner).toEqual({ agentId: CHILD, sessionId: SESSION });
    expect(fork.requests.map((r) => r.requestId)).toEqual(['child-response']);
    expect(fork.unreadableLines).toBe(0);

    const own = meta({ id: CHILD });
    const ordinalBatch = parse(
      jsonl([
        {
          ...own,
          payload: {
            ...own.payload,
            parent_thread_id: SESSION,
            subagent_history_start_ordinal: 100,
          },
        },
        { ...turn('replay', 'gpt-5.4', 30), ordinal: 99 },
        { ...usage('replayed', 'replay', 40), ordinal: 99 },
        { ...turn('own', 'gpt-5.4-mini', 0), ordinal: 100 },
        { ...turnStarted('own'), ordinal: 101 },
        { ...usage('own-response', 'own', 0, CHILD), ordinal: 102 },
      ]),
    );
    expect(ordinalBatch.requests.map((r) => r.requestId)).toEqual(['own-response']);
    expect(ordinalBatch.span?.last.at).toBe(Date.UTC(2026, 9, 6, 12, 0, 1));

    const execFork = parse(
      jsonl([
        {
          ...own,
          payload: {
            ...own.payload,
            forked_from_id: SESSION,
            source: 'exec',
            subagent_history_start_ordinal: 1,
          },
        },
        turn('own'),
        usage('own-response', 'own', 2, CHILD),
      ]),
    );
    expect(execFork.owner).toEqual({ agentId: null, sessionId: CHILD });
    expect(execFork.requests).toHaveLength(1);

    const legacy = parse(LEGACY_FORK);
    expect(legacy).toEqual(
      expect.objectContaining({
        owner: null,
        requests: [],
        span: null,
        toolCalls: [],
        unreadableLines: 1,
      }),
    );
  });

  test('counts tool calls and inferred skills as separate rows, ignores non-invocations, and rejects bad MCP servers', () => {
    const tools = parse(TOOLS);
    expect(
      tools.toolCalls.filter((t) => t.kind === 'tool').map((t) => [t.name, t.mcpServer]),
    ).toEqual([
      ['CommandExecution', null],
      ['Skill', null],
      ['search', 'docs'],
      ['FileChange', null],
      ['spawn_agent', null],
      ['Skill', null],
    ]);
    expect(
      tools.toolCalls.filter((t) => t.skill !== null).map((t) => [t.skill, t.skillInferred]),
    ).toEqual([
      ['tdd', true],
      ['namespace:review', true],
    ]);
    expect(tools.unreadableLines).toBe(0);

    const multiSkill = parse(
      jsonl([
        meta(),
        completed({
          command: ['cat', '/mock/skills/tdd/SKILL.md', '/mock/skills/review/SKILL.md'],
          id: 'read-skills',
          type: 'CommandExecution',
        }),
        completed({
          command: ['ls', '/mock/skills/tdd/SKILL.md'],
          id: 'list-skills',
          type: 'CommandExecution',
        }),
        skillMessage('assistant'),
      ]),
    );
    expect(multiSkill.toolCalls.map((t) => [t.kind, t.name, t.skill, t.skillInferred])).toEqual([
      ['tool', 'CommandExecution', null, false],
      ['tool', 'Skill', 'tdd', true],
      ['tool', 'Skill', 'review', true],
      ['tool', 'CommandExecution', null, false],
    ]);
    expect(multiSkill.unreadableLines).toBe(0);

    for (const server of [undefined, 'server prose']) {
      const badMcp = parse(
        jsonl([meta(), completed({ id: 'bad-mcp', server, tool: 'search', type: 'McpToolCall' })]),
      );
      expect(badMcp.toolCalls).toEqual([]);
      expect(badMcp.unreadableLines).toBe(1);
    }
  });

  test('preserves state across resumed batches, per-turn models/windows, and token_count window fallbacks', () => {
    const content = new TextEncoder().encode(FORK);
    const split = FORK.indexOf('"type":"token_usage_record"', FORK.indexOf('"child-turn"'));
    const offset = FORK.lastIndexOf('\n', split) + 1;
    const first = codexParser.parse({
      complete: false,
      content: content.subarray(0, offset),
      factLimit: 100,
      offset: 0,
      path: rolloutPath(),
    });
    const last = codexParser.parse({
      complete: true,
      content: content.subarray(offset),
      factLimit: 100,
      offset,
      path: rolloutPath(),
      state: first.state,
    });
    expect(last.owner).toEqual({ agentId: CHILD, sessionId: SESSION });
    expect(last.requests.map((r) => [r.requestId, r.model, r.contextWindow])).toEqual([
      ['child-response', 'gpt-5.4-mini', 258_400],
    ]);

    const lateUsage = parse(
      jsonl([
        meta(),
        turn('old', 'gpt-5.4'),
        turnStarted('old', 258_400),
        turn('new', 'gpt-5.4-mini'),
        turnStarted('new', 128_000),
        usage('late-old', 'old'),
        usage('new-response', 'new'),
      ]),
    );
    expect(lateUsage.requests.map((r) => [r.model, r.contextWindow])).toEqual([
      ['gpt-5.4', 258_400],
      ['gpt-5.4-mini', 128_000],
    ]);

    const started = turnStarted('t');
    const fallback = parse(
      jsonl([
        meta(),
        turn('t'),
        tokenCount(),
        { ...started, payload: { turn_id: 't', type: 'turn_started' } },
        usage('known-window', 't'),
      ]),
    );
    expect(fallback.requests[0]?.contextWindow).toBe(258_400);
  });

  test('an invalid, unreadable, or non-header first record cannot adopt a copied parent header', () => {
    const newline = FORK.indexOf('\n');
    const invalidInputs = [
      jsonl([meta({ id: 'prompt prose' }), meta(), turn('t'), usage('resp', 't')]),
      jsonl([{ ...meta(), timestamp: 'invalid' }, meta(), turn('t'), usage('resp', 't')]),
      jsonl([{ ...meta(), payload: null }, meta(), turn('t'), usage('resp', 't')]),
      `${FORK.slice(0, newline - 1)}${FORK.slice(newline)}`,
      `[1]${FORK.slice(newline)}`,
      `{}${FORK.slice(newline)}`,
      `${JSON.stringify(skillMessage())}${FORK.slice(newline)}`,
    ];

    for (const input of invalidInputs) {
      const batch = parse(input);
      expect(batch.owner).toBeNull();
      expect(batch.agent).toBeNull();
      expect(batch.span).toBeNull();
      expect(batch.requests).toEqual([]);
      expect(batch.toolCalls).toEqual([]);
      expect(batch.unreadableLines).toBe(1);
    }
  });

  test('separates cache writes, keeps unknown-turn usage, and rejects inconsistent token breakdowns', () => {
    const [request] = parse(CACHE_WRITE).requests;
    expect([request?.input, request?.cacheRead, request?.cacheWrite]).toEqual([40, 40, 20]);

    const unknownTurn = parse(
      jsonl([
        meta(),
        usage('before-context', 'not-seen'),
        turn('known'),
        usage('unknown-turn', 'missing'),
      ]),
    );
    expect(unknownTurn.requests.map((r) => [r.requestId, r.model, r.stopReason])).toEqual([
      ['before-context', 'unknown', 'completed'],
      ['unknown-turn', 'unknown', 'completed'],
    ]);
    expect(
      unknownTurn.requests.reduce(
        (sum, r) => sum + r.input + r.cacheRead + r.cacheWrite + r.output,
        0,
      ),
    ).toBe(240);
    expect(unknownTurn.unreadableLines).toBe(0);

    for (const badUsage of [
      jsonl([
        meta(),
        turn('t'),
        withUsage(usage('bad-cache', 't'), { cache_write_input_tokens: 20, input_tokens: 50 }),
      ]),
      jsonl([
        meta(),
        turn('t'),
        withUsage(usage('bad-reasoning', 't'), { reasoning_output_tokens: 21 }),
      ]),
      jsonl([meta(), withUsage(usage('invalid', 'missing'), { input_tokens: 30 })]),
    ]) {
      const batch = parse(badUsage);
      expect(batch.requests).toEqual([]);
      expect(batch.unreadableLines).toBe(1);
    }
  });
});

const upload = async (h: Hub, content: string, path: string, source = 'coding') => {
  const opened = await openGeneration(h.hub, { path, source }, { token: 'laptop-token' });
  expect(opened.status).toBe(201);
  const result: unknown = await opened.json();
  if (
    typeof result !== 'object' ||
    result === null ||
    !('generation' in result) ||
    typeof result.generation !== 'number'
  ) {
    throw new Error('No generation returned.');
  }
  const response = await sendChunk(h.hub, result.generation, {
    content,
    offset: 0,
    token: 'laptop-token',
  });
  expect(response.status).toBe(200);
  return result.generation;
};

const nameSources = async (h: Hub) => {
  const response = await push(
    h.hub,
    {
      ...report('laptop-1', [NOW]),
      transcripts: {
        sources: [
          { harness: 'codex', name: 'coding', status: 'capturing' },
          { harness: 'claude-code', name: 'claude-code', status: 'capturing' },
        ],
        spool: { bytes: 0, oldestAt: null },
      },
    },
    { token: 'laptop-token' },
  );
  expect(response.status).toBe(200);
};

// Inject a linker rollback after real batches committed their byte progress.
const linkFailsOnce = (sql: SQL): SQL => {
  let failed = false;
  return new Proxy(sql, {
    get: (target, property) => {
      if (property === 'begin') {
        return async (work: (tx: SQL) => Promise<unknown>) =>
          target.begin(async (tx) =>
            work(
              new Proxy(tx, {
                apply: (query, receiver, args: [TemplateStringsArray, ...unknown[]]) => {
                  if (!failed && args[0].join('').includes('WITH RECURSIVE ancestry')) {
                    failed = true;
                    throw new Error('Injected link timeout');
                  }
                  return Reflect.apply(query, receiver, args);
                },
              }),
            ),
          );
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
};

const errorOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return undefined;
  } catch (failure) {
    return failure;
  }
};

describe('Codex projection', () => {
  beforeAll(startTestServer, 60_000);

  test('an empty archive activates Claude Code only, while non-header children and duplicate responses cannot alter projected facts', async () => {
    await using h = await startHub();
    const empty = await projectTranscripts(h.db.sql);
    expect(empty.switched).toEqual([
      { harness: 'claude-code', version: CLAUDE_CODE_PARSER_VERSION },
    ]);
    expect([...(await h.db.sql`SELECT harness FROM current_parsers ORDER BY harness`)]).toEqual([
      { harness: 'claude-code' },
    ]);

    await nameSources(h);
    await upload(h, MAIN, rolloutPath());
    await projectTranscripts(h.db.sql);
    const sessionsBefore = await h.db.sql`SELECT * FROM insight.sessions WHERE harness = 'codex'`;
    const respBefore = await h.db
      .sql`SELECT * FROM insight.requests WHERE harness = 'codex' AND request_id = 'resp-1'`;

    await upload(h, `{}${FORK.slice(FORK.indexOf('\n'))}`, rolloutPath(CHILD));
    await upload(
      h,
      jsonl([
        meta({ id: NESTED }),
        turn('other-turn', 'gpt-5.4-mini'),
        usage('resp-1', 'other-turn', 8, NESTED),
      ]),
      rolloutPath(NESTED),
    );
    await projectTranscripts(h.db.sql);

    expect(
      await h.db
        .sql`SELECT * FROM insight.sessions WHERE harness = 'codex' AND session_id = ${SESSION}`,
    ).toEqual(sessionsBefore);
    expect(
      await h.db
        .sql`SELECT * FROM insight.requests WHERE harness = 'codex' AND request_id = 'resp-1'`,
    ).toEqual(respBefore);
    const [totals] = await h.db
      .sql`SELECT requests, input_tokens FROM insight.main_conversation_totals WHERE harness = 'codex' AND session_id = ${SESSION}`;
    expect(Number(totals?.requests)).toBe(2);
    expect(Number(totals?.input_tokens)).toBe(120);
    expect([...(await h.db.sql`SELECT * FROM insight.subagents WHERE harness = 'codex'`)]).toEqual(
      [],
    );
  });

  const GPT_PRICE = {
    cacheRead: 0.5,
    contextWindow: 400_000,
    input: 4,
    model: 'gpt-5.4',
    output: 20,
    validFrom: '2026-01-01',
  };

  test('requests prefer their turn context window over the price table and cost uncached/cached input accurately', async () => {
    await using h = await startHub();
    await nameSources(h);
    await syncPrices(h.db.sql, { bundled: [GPT_PRICE], configured: [] });
    await upload(
      h,
      jsonl([
        meta(),
        turn('t', 'gpt-5.4'),
        turnStarted('t', 258_400),
        usage('priced', 't'),
        usage('unattributed', 'missing'),
      ]),
      rolloutPath(),
    );
    await projectTranscripts(h.db.sql);

    const rows: {
      context_fill_percent: string | null;
      context_window: string | null;
      cost_usd: string | null;
      request_id: string;
    }[] = await h.db.sql`
      SELECT request_id, cost_usd, context_window, context_fill_percent
      FROM insight.requests WHERE harness = 'codex' ORDER BY request_id
    `;
    const [priced, unattributed] = rows;
    expect(Number(priced?.context_window)).toBe(258_400);
    expect(Number(priced?.context_fill_percent)).toBeCloseTo((100 * 100) / 258_400, 10);
    expect(Number(priced?.cost_usd)).toBe((60 * 4 + 20 * 20 + 40 * 0.5) / 1_000_000);
    expect(unattributed?.cost_usd).toBeNull();
  });

  test('projects Codex through named sources into all insight views and rebuilds only Codex on a version bump', async () => {
    await using h = await startHub();
    await nameSources(h);
    await upload(h, MAIN, rolloutPath());
    await upload(h, FORK, rolloutPath(CHILD));
    await upload(h, TOOLS, rolloutPath());
    await upload(
      h,
      claudeJsonl([assistant({ at: new Date(NOW).toISOString(), id: 'claude-response' })]),
      mainPath(),
      'claude-code',
    );

    expect((await projectTranscripts(h.db.sql)).failed).toEqual([]);
    const sessions = await h.db
      .sql`SELECT harness, session_id FROM insight.sessions ORDER BY harness`;
    expect(sessions.map((s: { harness: string }) => s.harness)).toEqual(['claude-code', 'codex']);
    expect([
      ...(await h.db
        .sql`SELECT session_id, agent_id, parent_agent_id FROM insight.subagents WHERE harness = 'codex'`),
    ]).toEqual([{ agent_id: CHILD, parent_agent_id: null, session_id: SESSION }]);

    const tools = await h.db
      .sql`SELECT kind, skill, skill_inferred FROM insight.tool_calls WHERE harness = 'codex'`;
    expect(tools.filter((t: { kind: string }) => t.kind === 'tool')).toHaveLength(6);
    expect(
      tools
        .filter((t: { skill: string | null }) => t.skill !== null)
        .every((t: { skill_inferred: boolean }) => t.skill_inferred),
    ).toBe(true);

    await refreshSessionInsight(h.db.sql);
    const [totals] = await h.db
      .sql`SELECT requests, input_tokens, cache_read_tokens FROM insight.session_totals WHERE harness = 'codex'`;
    expect([
      Number(totals?.requests),
      Number(totals?.input_tokens),
      Number(totals?.cache_read_tokens),
    ]).toEqual([3, 180, 120]);
    const [main] = await h.db
      .sql`SELECT requests FROM insight.main_conversation_totals WHERE harness = 'codex'`;
    expect(Number(main?.requests)).toBe(2);

    const claudeBefore = await h.db
      .sql`SELECT * FROM projected_requests WHERE harness = 'claude-code'`;
    const rebuilt = await projectTranscripts(h.db.sql, {
      parsers: [{ ...codexParser, version: codexParser.version + 1 }],
    });
    expect(rebuilt.switched).toEqual([{ harness: 'codex', version: codexParser.version + 1 }]);
    expect(await h.db.sql`SELECT * FROM projected_requests WHERE harness = 'claude-code'`).toEqual(
      claudeBefore,
    );
    const shown = await h.db
      .sql`SELECT row_to_json(t) AS fact FROM insight.tool_calls t WHERE harness = 'codex'`;
    expect(JSON.stringify(shown)).not.toContain('Mock instructions');
    expect(JSON.stringify(shown)).not.toContain('/mock/skills/');
    const definitions = await h.db
      .sql`SELECT definition FROM pg_views WHERE schemaname = 'insight'`;
    expect(JSON.stringify(definitions)).not.toContain('transcript_chunks');
  });

  test('nested children uploaded first resolve to one Session and keep that root when their file resumes', async () => {
    await using h = await startHub();
    await nameSources(h);
    const nestedGeneration = await upload(h, NESTED_FILE, rolloutPath(NESTED));
    await projectTranscripts(h.db.sql);
    await upload(h, FORK, rolloutPath(CHILD));
    await upload(h, MAIN, rolloutPath());
    await upload(h, NESTED_FILE, rolloutPath(NESTED));
    await projectTranscripts(h.db.sql);

    const appended = await sendChunk(h.hub, nestedGeneration, {
      content: jsonl([usage('nested-response-2', 'nested-turn', 4, NESTED)]),
      offset: Buffer.byteLength(NESTED_FILE),
      token: 'laptop-token',
    });
    expect(appended.status).toBe(200);
    expect((await projectTranscripts(h.db.sql)).failed).toEqual([]);
    expect([
      ...(await h.db.sql`SELECT session_id FROM insight.sessions WHERE harness = 'codex'`),
    ]).toEqual([{ session_id: SESSION }]);
    expect([
      ...(await h.db
        .sql`SELECT session_id, agent_id, parent_agent_id, depth FROM insight.subagents WHERE harness = 'codex' ORDER BY agent_id`),
    ]).toEqual([
      { agent_id: CHILD, depth: 1, parent_agent_id: null, session_id: SESSION },
      { agent_id: NESTED, depth: 2, parent_agent_id: CHILD, session_id: SESSION },
    ]);
    await refreshSessionInsight(h.db.sql);
    const [total] = await h.db
      .sql`SELECT requests FROM insight.session_totals WHERE harness = 'codex'`;
    expect(Number(total?.requests)).toBe(5);
  });

  test('nested ownership resolves even when parser continuation state is opaque', async () => {
    await using h = await startHub();
    await nameSources(h);
    const opaqueParser = {
      ...codexParser,
      parse: (input: Parameters<typeof codexParser.parse>[0]) => ({
        ...codexParser.parse(input),
        state: 'opaque-continuation',
      }),
    };
    const nestedGeneration = await upload(h, NESTED_FILE, rolloutPath(NESTED));
    await projectTranscripts(h.db.sql, { parsers: [opaqueParser] });
    await upload(h, FORK, rolloutPath(CHILD));
    await upload(h, MAIN, rolloutPath());
    await projectTranscripts(h.db.sql, { parsers: [opaqueParser] });
    const [progress] = await h.db
      .sql`SELECT session_id FROM parse_progress WHERE harness = 'codex' AND generation = ${nestedGeneration}::bigint`;
    expect(progress?.session_id).toBe(SESSION);
  });

  test('deleting a nested child hides the Session until rederived, and deleting every transcript clears session_keys', async () => {
    await using h = await startHub();
    await nameSources(h);
    const nestedGeneration = await upload(h, NESTED_FILE, rolloutPath(NESTED));
    await projectTranscripts(h.db.sql);
    await refreshSessionInsight(h.db.sql);
    await upload(h, FORK, rolloutPath(CHILD));
    await upload(h, MAIN, rolloutPath());
    await projectTranscripts(h.db.sql);
    await refreshSessionInsight(h.db.sql);

    await h.db
      .sql`UPDATE transcript_generations SET last_upload_at = ${new Date(NOW - 86_400_000)} WHERE id = ${nestedGeneration}::bigint`;
    await deleteTranscripts(h.db.sql, { before: NOW, now: NOW, source: 'coding' });
    expect([...(await h.db.sql`SELECT * FROM insight.sessions WHERE harness = 'codex'`)]).toEqual(
      [],
    );
    expect((await projectTranscripts(h.db.sql)).failed).toEqual([]);
    expect([
      ...(await h.db.sql`SELECT agent_id FROM insight.subagents WHERE harness = 'codex'`),
    ]).toEqual([{ agent_id: CHILD }]);
    await refreshSessionInsight(h.db.sql);
    const [total] = await h.db
      .sql`SELECT requests FROM insight.session_totals WHERE harness = 'codex'`;
    expect(Number(total?.requests)).toBe(3);

    await deleteTranscripts(h.db.sql, { now: NOW, source: 'coding' });
    await projectTranscripts(h.db.sql);
    await refreshSessionInsight(h.db.sql);
    expect([
      ...(await h.db.sql`SELECT session_id FROM session_keys WHERE harness = 'codex'`),
    ]).toEqual([]);
  });

  test('a linker failure during deletion rolls back generation marks and projected facts together', async () => {
    await using h = await startHub();
    await nameSources(h);
    await upload(h, NESTED_FILE, rolloutPath(NESTED));
    await upload(h, FORK, rolloutPath(CHILD));
    await upload(h, MAIN, rolloutPath());
    await projectTranscripts(h.db.sql);
    const before = await h.db.sql`SELECT * FROM insight.requests ORDER BY request_id`;

    const error = await errorOf(
      deleteTranscripts(linkFailsOnce(h.db.sql), {
        now: NOW,
        source: 'coding',
      }),
    );
    expect(error instanceof Error ? error.message : null).toBe('Injected link timeout');
    expect(await h.db.sql`SELECT * FROM insight.requests ORDER BY request_id`).toEqual(before);
    const [deleted] = await h.db
      .sql`SELECT count(*)::int AS n FROM transcript_generations WHERE deleted_at IS NOT NULL`;
    expect(deleted?.n).toBe(0);
  });

  test('a hierarchy link that fails or is deferred by spawning-links lock keeps the version unswitched until it succeeds', async () => {
    await using h = await startHub();
    await nameSources(h);
    await upload(h, NESTED_FILE, rolloutPath(NESTED));
    await upload(h, FORK, rolloutPath(CHILD));
    await upload(h, MAIN, rolloutPath());
    const error = await errorOf(projectTranscripts(linkFailsOnce(h.db.sql)));
    expect(error instanceof Error ? error.message : null).toBe('Injected link timeout');

    const holder = await h.db.sql.reserve();
    try {
      await holder`BEGIN`;
      await holder`SELECT pg_advisory_xact_lock(hashtext('heimdall-spawning-links'))`;

      const deferred = await projectTranscripts(h.db.sql);
      expect(deferred.switched).toEqual([]);
      expect([
        ...(await h.db.sql`SELECT * FROM insight.subagents WHERE harness = 'codex'`),
      ]).toEqual([]);
      await holder`COMMIT`;
    } finally {
      await holder.release();
    }

    const retried = await projectTranscripts(h.db.sql);
    expect(retried.pending).toBe(0);
    expect(retried.switched).toEqual([expect.objectContaining({ harness: 'codex' })]);
    await refreshSessionInsight(h.db.sql);
    const [total] = await h.db
      .sql`SELECT requests FROM insight.session_totals WHERE harness = 'codex'`;
    expect(Number(total?.requests)).toBe(4);
    expect([
      ...(await h.db
        .sql`SELECT DISTINCT session_id FROM insight.subagents WHERE harness = 'codex'`),
    ]).toEqual([{ session_id: SESSION }]);
  });
});

const runBatch = (content: string, offset: number, state: unknown) =>
  codexParser.parse({
    complete: true,
    content: new TextEncoder().encode(content),
    factLimit: 100_000,
    offset,
    path: rolloutPath(),
    state,
  });

describe('the opening of a Codex Session', () => {
  const PARENT = '0b1c2d3e-0000-4000-8000-0000000000aa';
  const tagged = `session-tag: role=review seat=verifier parent=${PARENT}`;

  test('reads past injected user/developer/tool messages to the brief tag and falls back to preamble without a tag', () => {
    const parsed = parse(
      jsonl([
        meta(),
        {
          payload: { role: 'developer', tools: [], type: 'additional_tools' },
          timestamp: at(1),
          type: 'response_item',
        },
        message('developer', 'session-tag: role=developer-only', 1),
        message('user', '# AGENTS.md instructions for /work/project\nMock instructions.', 1),
        message(
          'user',
          '<environment_context>\n<cwd>/work/project</cwd>\n</environment_context>',
          2,
        ),
        message('user', '<recommended_plugins>\nnone\n</recommended_plugins>', 2),
        { payload: { type: 'configuration_update' }, timestamp: at(2), type: 'response_item' },
        message(
          'user',
          `[T3 Code: delegated]\nAct as the review sub-agent for this task.\n${tagged}\nBrief.`,
          3,
        ),
        produced('reasoning', 4),
      ]),
    );
    expect(parsed.opening).toEqual({
      at: Date.parse(at(1)),
      closed: true,
      launchingSessionId: PARENT,
      role: 'review',
      roleSource: 'tag',
      seat: 'verifier',
    });

    const preamble = parse(
      jsonl([meta(), message('user', 'Act as the implementation sub-agent for this task.', 1)]),
    );
    expect(preamble.opening).toEqual(
      expect.objectContaining({ closed: false, role: 'implementation', roleSource: 'preamble' }),
    );
  });

  test('ends at the first reasoning, function_call, custom_tool_call, or assistant message', () => {
    for (const response of [
      produced('reasoning', 3),
      produced('function_call', 3),
      produced('custom_tool_call', 3),
      message('assistant', 'Done.', 3),
    ]) {
      const parsed = parse(
        jsonl([meta(), message('user', 'hello', 1), response, message('user', tagged, 4)]),
      );
      expect(parsed.opening).toEqual(expect.objectContaining({ closed: true, role: null }));
    }
  });

  test('ignores untimed, event_msg, replayed, and subagent tags while counting misshapen tags once and keeping skills', () => {
    const { timestamp: _, ...untimed } = message('user', tagged, 1);
    const filtered = parse(
      jsonl([
        meta(),
        untimed,
        { payload: { message: tagged, type: 'user_message' }, timestamp: at(1), type: 'event_msg' },
        message('user', 'hello', 2),
        produced('reasoning', 3),
      ]),
    );
    expect(filtered.opening).toEqual(
      expect.objectContaining({ at: Date.parse(at(2)), role: null }),
    );

    const skill = skillMessage();
    const misshapen = parse(
      jsonl([
        meta(),
        {
          ...skill,
          payload: {
            ...skill.payload,
            content: [
              { text: 'session-tag: role=<role>\nsession-tag: role=Review', type: 'input_text' },
              ...skill.payload.content,
            ],
          },
        },
      ]),
    );
    expect(misshapen.unreadableLines).toBe(1);
    expect(misshapen.toolCalls).toEqual([expect.objectContaining({ skill: 'namespace:review' })]);
    expect(misshapen.opening).toEqual(expect.objectContaining({ role: null }));

    const fork = parse(
      jsonl([
        {
          ...meta({ id: CHILD }),
          payload: {
            ...meta({ id: CHILD }).payload,
            forked_from_id: SESSION,
            subagent_history_start_ordinal: 3,
          },
        },
        message('user', tagged, 1),
        produced('reasoning', 1),
        message('user', 'Act as the design sub-agent for this task.', 2),
      ]),
    );
    expect(fork.opening).toEqual(
      expect.objectContaining({ at: Date.parse(at(2)), role: 'design', roleSource: 'preamble' }),
    );

    const subagent = parse(
      jsonl([
        {
          ...meta({ id: CHILD }),
          payload: { ...meta({ id: CHILD }).payload, parent_thread_id: SESSION },
        },
        message('user', tagged, 1),
        produced('reasoning', 2),
      ]),
    );
    expect(subagent.owner).toEqual({ agentId: CHILD, sessionId: SESSION });
    expect(subagent.opening ?? null).toBeNull();
  });

  test('carries across batches and reports none once closed', () => {
    const first = jsonl([meta(), message('user', 'hello', 1)]);
    const lines = jsonl([
      meta(),
      message('user', 'hello', 1),
      message('user', tagged, 2),
      produced('reasoning', 3),
      message('user', 'later', 4),
    ]).split('\n');
    const rest = `${lines.slice(2, 4).join('\n')}\n`;
    const after = `${lines.slice(4, 5).join('\n')}\n`;

    const one = runBatch(first, 0, undefined);
    expect(one.opening).toEqual(expect.objectContaining({ closed: false, role: null }));
    const two = runBatch(rest, first.length, one.state);
    expect(two.opening).toEqual(
      expect.objectContaining({
        at: Date.parse(at(1)),
        closed: true,
        role: 'review',
        seat: 'verifier',
      }),
    );
    const three = runBatch(after, first.length + rest.length, two.state);
    expect(three.opening ?? null).toBeNull();
  });
});
