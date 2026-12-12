import { describe, expect, test } from 'bun:test';

import {
  classifyClaudeCodePath,
  claudeCodeParser,
  parseAgentMeta,
  parseConversation,
} from './claude-code-parser.ts';
import { MAX_ID_LENGTH } from './session-insight.ts';
import {
  agentMeta,
  agentPath,
  assistant,
  commandLine,
  costState,
  jsonl,
  mainPath,
  SESSION,
  skillListing,
  user,
} from './testing/claude-code.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

// Parses `text` as a whole generation's content.
const parse = (text: string, { complete = true, offset = 0 } = {}) =>
  parseConversation(bytes(text), { complete, offset });

const T0 = '2026-10-06T12:00:00.000Z';
const T1 = '2026-10-06T12:00:01.000Z';
const T2 = '2026-10-06T12:00:02.000Z';
const T3 = '2026-10-06T12:00:03.000Z';

describe('requests', () => {
  // Claude Code writes one line per content block, each repeating the
  // response's usage, so summing lines overcounts (ADR-0014).
  test('counts a streamed or interrupted response once from its last line, and never lets a partial replace a final line', () => {
    const streamed = parse(
      jsonl([
        assistant({
          at: T0,
          block: { kind: 'thinking' },
          id: 'msg_1',
          stop: null,
          usage: { input: 3, output: 1 },
        }),
        assistant({ at: T1, id: 'msg_1', stop: null, usage: { input: 3, output: 1 } }),
        assistant({ at: T2, id: 'msg_1', stop: 'end_turn', usage: { input: 3, output: 40 } }),
      ]),
    );
    expect(streamed.requests).toEqual([
      expect.objectContaining({
        at: Date.parse(T2),
        input: 3,
        output: 40,
        requestId: 'msg_1',
        stopReason: 'end_turn',
      }),
    ]);

    const interrupted = parse(
      jsonl([
        assistant({ at: T0, id: 'msg_1', stop: null, usage: { input: 3, output: 1 } }),
        assistant({ at: T1, id: 'msg_1', stop: null, usage: { input: 3, output: 12 } }),
      ]),
    );
    expect(interrupted.requests).toEqual([
      expect.objectContaining({ output: 12, requestId: 'msg_1', stopReason: null }),
    ]);

    const partialAfterFinal = parse(
      jsonl([
        assistant({ at: T0, id: 'msg_1', stop: 'tool_use', usage: { output: 50 } }),
        assistant({ at: T1, id: 'msg_1', stop: null, usage: { output: 2 } }),
      ]),
    );
    expect(partialAfterFinal.requests).toEqual([
      expect.objectContaining({ output: 50, stopReason: 'tool_use' }),
    ]);
  });

  test('carries every token kind, offset, model switches, active skill, null reasoning, and skips synthetic messages', () => {
    const first = jsonl([user({ at: T0 })]);
    const parsed = parse(
      first +
        jsonl([
          assistant({
            at: T1,
            id: 'msg_1',
            model: 'claude-opus-5-5',
            skill: 'tdd',
            usage: {
              cacheRead: 500,
              cacheWrite1h: 7,
              cacheWrite5m: 20,
              input: 3,
              output: 90,
              thinking: 30,
            },
          }),
          assistant({ at: T2, id: 'msg_2', model: 'claude-sonnet-5-5', usage: { output: 5 } }),
          assistant({ at: T3, id: 'msg_s', model: '<synthetic>' }),
        ]),
      { offset: 1000 },
    );

    expect(parsed.requests).toEqual([
      {
        at: Date.parse(T1),
        cacheRead: 500,
        cacheWrite: 27,
        cacheWrite1h: 7,
        cacheWrite5m: 20,
        input: 3,
        model: 'claude-opus-5-5',
        offset: 1000 + bytes(first).byteLength,
        output: 90,
        reasoning: 30,
        requestId: 'msg_1',
        skill: 'tdd',
        stopReason: 'end_turn',
      },
      expect.objectContaining({
        model: 'claude-sonnet-5-5',
        reasoning: null,
        requestId: 'msg_2',
        skill: null,
      }),
    ]);
  });
});

describe('tool calls', () => {
  test('links tool uses, MCP servers, Skill invocations, and slash commands while ignoring skill listings', () => {
    const multiCmd = {
      ...user({ at: T3, uuid: 'u-2' }),
      message: {
        content: '<command-name>/clear</command-name> <command-name>/plugin:run</command-name>',
        role: 'user',
      },
    };
    const parsed = parse(
      jsonl([
        assistant({ at: T0, id: 'msg_1', stop: null }),
        assistant({
          at: T1,
          block: { id: 'toolu_1', kind: 'tool', name: 'Bash' },
          id: 'msg_1',
          stop: null,
        }),
        assistant({
          at: T1,
          block: { id: 'toolu_2', kind: 'tool', name: 'mcp__plugin_docs_docs__query-docs' },
          id: 'msg_1',
          stop: null,
        }),
        assistant({
          at: T2,
          block: { id: 'toolu_3', input: { skill: 'tdd' }, kind: 'tool', name: 'Skill' },
          id: 'msg_1',
          stop: 'tool_use',
        }),
        user({ at: T2, command: '/review', uuid: 'u-1' }),
        multiCmd,
        skillListing({ at: T3 }),
      ]),
    );

    expect(parsed.toolCalls).toEqual([
      expect.objectContaining({
        at: Date.parse(T1),
        callId: 'toolu_1',
        kind: 'tool',
        mcpServer: null,
        name: 'Bash',
        requestId: 'msg_1',
      }),
      expect.objectContaining({
        callId: 'toolu_2',
        mcpServer: 'plugin_docs_docs',
        name: 'mcp__plugin_docs_docs__query-docs',
        requestId: 'msg_1',
      }),
      expect.objectContaining({
        callId: 'toolu_3',
        mcpServer: null,
        name: 'Skill',
        skill: 'tdd',
      }),
      expect.objectContaining({
        at: Date.parse(T2),
        callId: 'u-1',
        kind: 'command',
        lineId: 'u-1',
        mcpServer: null,
        name: '/review',
        requestId: null,
        skill: null,
      }),
      expect.objectContaining({ callId: 'u-2', kind: 'command', name: '/clear' }),
      expect.objectContaining({ callId: 'u-2#1', kind: 'command', name: '/plugin:run' }),
    ]);
  });

  test('deduplicates repeated command uuids from their first line and bounds derived command ids', () => {
    const dup = parse(
      jsonl([
        commandLine({ at: T0, commands: ['/a'], uuid: 'dup' }),
        commandLine({ at: T1, commands: ['/b', '/c'], uuid: 'dup' }),
      ]),
    );
    expect(dup.toolCalls).toEqual([
      expect.objectContaining({ at: Date.parse(T0), callId: 'dup', name: '/a', offset: 0 }),
    ]);

    const uuid = 'u'.repeat(MAX_ID_LENGTH);
    const ids = parse(jsonl([commandLine({ at: T0, commands: ['/a', '/b'], uuid })])).toolCalls.map(
      (c) => c.callId,
    );
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(uuid);
    expect(new Set(ids).size).toBe(2);
    expect(ids.every((id) => id.length <= MAX_ID_LENGTH)).toBe(true);
  });

  test('drops malformed command names (prose, too long, empty) and counts the line unreadable', () => {
    for (const name of ['my bank PIN is 4321', `/${'x'.repeat(65)}`, '']) {
      const line = {
        ...user({ at: T0, uuid: 'u-1' }),
        message: { content: `please read <command-name>${name}</command-name>`, role: 'user' },
      };
      const parsed = parse(jsonl([line]));
      expect(parsed.toolCalls).toEqual([]);
      expect(parsed.unreadableLines).toBe(1);
      expect(parsed.span?.first.at).toBe(Date.parse(T0));
    }
  });
});

// The views carry no content, so a field that names or identifies something
// holds only a value shaped like a name, an id, or a version.
describe('names, ids, and versions', () => {
  const PROSE = 'my bank PIN is 4321';

  test('drops facts with prose in required fields (model, ids, tool name, MCP server, command uuid) and counts them unreadable', () => {
    for (const line of [
      assistant({ at: T0, id: 'msg_1', model: PROSE }),
      assistant({ at: T0, id: PROSE }),
    ]) {
      const parsed = parse(jsonl([line]));
      expect(parsed).toEqual(
        expect.objectContaining({ requests: [], toolCalls: [], unreadableLines: 1 }),
      );
      expect(parsed.span?.first.at).toBe(Date.parse(T0));
    }

    for (const block of [
      { id: 'toolu_1', kind: 'tool', name: PROSE } as const,
      { id: 'toolu_1', kind: 'tool', name: `mcp__${PROSE}__query` } as const,
      { id: PROSE, kind: 'tool', name: 'Read' } as const,
    ]) {
      const parsed = parse(jsonl([assistant({ at: T0, block, id: 'msg_1' })]));
      expect(parsed.requests).toEqual([expect.objectContaining({ requestId: 'msg_1' })]);
      expect(parsed.toolCalls).toEqual([]);
      expect(parsed.unreadableLines).toBe(1);
    }

    const cmd = parse(jsonl([user({ at: T0, command: '/review', uuid: PROSE })]));
    expect(cmd.toolCalls).toEqual([]);
    expect(cmd.unreadableLines).toBe(1);
  });

  test('nulls prose in optional fields, keeps cwd/branch verbatim, and preserves valid Claude Code names, ids, and versions', () => {
    const prose = parse(
      jsonl([
        user({ at: T0, branch: 'fix: the PIN', cwd: '/w/my PIN', version: PROSE }),
        assistant({
          at: T1,
          block: { id: 'toolu_1', input: { skill: PROSE }, kind: 'tool', name: 'Skill' },
          id: 'msg_1',
          skill: PROSE,
          stop: PROSE,
        }),
      ]),
    );
    expect(prose.unreadableLines).toBe(0);
    expect(prose.span?.first).toEqual(
      expect.objectContaining({ cwd: '/w/my PIN', gitBranch: 'fix: the PIN', version: null }),
    );
    expect(prose.requests).toEqual([
      expect.objectContaining({ requestId: 'msg_1', skill: null, stopReason: null }),
    ]);
    expect(prose.toolCalls).toEqual([expect.objectContaining({ name: 'Skill', skill: null })]);

    expect(
      parseAgentMeta(
        JSON.stringify({
          agentType: PROSE,
          parentAgentId: PROSE,
          spawnDepth: 2,
          toolUseId: PROSE,
          workflowPhase: PROSE,
        }),
      ),
    ).toEqual({
      agentType: null,
      depth: 2,
      parentAgentId: null,
      toolUseId: null,
      workflowPhase: null,
    });

    const validMeta = JSON.stringify({
      agentType: 'plugin-dev:agent-creator',
      parentAgentId: 'a1b2c3d4e5f6',
      toolUseId: 'toolu_01AbC',
      workflowPhase: 'Implement',
    });
    const valid = parse(
      jsonl([
        assistant({
          at: T0,
          block: { id: 'toolu_01AbC', kind: 'tool', name: 'mcp__plugin_x_y__query-docs' },
          id: 'msg_01XyZ',
          model: 'claude-opus-4-1@20250805',
          stop: 'tool_use',
          version: '2.1.290-beta.1',
        }),
      ]),
    );
    expect(parseAgentMeta(validMeta)).toEqual(
      expect.objectContaining({
        agentType: 'plugin-dev:agent-creator',
        parentAgentId: 'a1b2c3d4e5f6',
      }),
    );
    expect(valid.requests).toEqual([
      expect.objectContaining({ model: 'claude-opus-4-1@20250805', stopReason: 'tool_use' }),
    ]);
    expect(valid.toolCalls).toEqual([expect.objectContaining({ mcpServer: 'plugin_x_y' })]);
    expect(valid.span?.first.version).toBe('2.1.290-beta.1');
    expect(valid.unreadableLines).toBe(0);
  });
});

describe('the conversation', () => {
  test('spans earliest and latest timed lines with tie-breaking, ignores untimed snapshots, and skips invalid JSON', () => {
    const parsed = parse(
      `{"type":\n${jsonl([
        user({ at: T1, branch: 'feature', cwd: '/w/a', version: '2.1.290' }),
        assistant({ at: T0, branch: 'main', cwd: '/w/b', id: 'msg_1', version: '2.1.289' }),
        user({ at: T3, branch: 'first-t3', cwd: '/w/c1', version: '2.1.291' }),
        user({ at: T3, branch: 'release', cwd: '/w/c2', version: '2.1.291' }),
        assistant({ at: T2, branch: 'other', cwd: '/w/d', id: 'msg_2', version: '2.1.292' }),
        costState({ models: {} }),
      ])}`,
    );

    expect(parsed.unreadableLines).toBe(1);
    expect(parsed.span).toEqual({
      first: { at: Date.parse(T0), cwd: '/w/b', gitBranch: 'main', version: '2.1.289' },
      last: { at: Date.parse(T3), cwd: '/w/c2', gitBranch: 'release', version: '2.1.291' },
    });
  });
});

const tool = (id: string) => ({ id, kind: 'tool', name: 'Read' }) as const;

describe('how far it parsed', () => {
  test('stops at the last newline while growing, reads a complete trailing line without newline, and waits on an incomplete trailing line', () => {
    const whole = jsonl([user({ at: T0 })]);

    const growing = parse(`${whole}{"type":"assist`, { complete: false, offset: 10 });
    expect(growing.parsedThrough).toBe(10 + bytes(whole).byteLength);
    expect(growing.unreadableLines).toBe(0);

    const noNewline = JSON.stringify(user({ at: T0 }));
    const atEnd = parse(noNewline);
    expect(atEnd.parsedThrough).toBe(bytes(noNewline).byteLength);
    expect(atEnd.span?.first.at).toBe(Date.parse(T0));

    const incompleteComplete = parse(`${whole}{"type":"assist`, { complete: true });
    expect(incompleteComplete.parsedThrough).toBe(bytes(whole).byteLength);
    expect(incompleteComplete.unreadableLines).toBe(0);
  });

  // A batch holds a bounded number of facts, and a line is never split.
  test('stops at the line reaching factLimit without splitting lines', () => {
    const lines = [
      assistant({ at: T0, block: tool('toolu_1'), id: 'msg_1' }),
      { ...user({ at: T1 }), cwd: '\0'.repeat(5000) },
      assistant({ at: T2, block: tool('toolu_2'), id: 'msg_2' }),
      '{"type":',
      assistant({ at: T3, block: tool('toolu_3'), id: 'msg_3' }),
    ];
    const text = lines
      .map((line) => (typeof line === 'string' ? `${line}\n` : jsonl([line])))
      .join('');
    const through = bytes(text.split('\n').slice(0, 3).join('\n')).byteLength + 1;

    const parsed = parseConversation(bytes(text), { complete: true, factLimit: 3, offset: 0 });

    expect(parsed).toEqual(
      expect.objectContaining({ atFactLimit: true, parsedThrough: through, unreadableLines: 1 }),
    );
    expect(parsed.requests.map((r) => r.requestId)).toEqual(['msg_1', 'msg_2']);
    expect(parsed.toolCalls.map((c) => c.callId)).toEqual(['toolu_1', 'toolu_2']);
  });
});

describe('transcript paths', () => {
  test('classifies main, subagent, workflow agent metadata, and non-conversation paths', () => {
    expect(classifyClaudeCodePath(mainPath())).toEqual({
      kind: 'conversation',
      owner: { agentId: null, sessionId: SESSION },
    });
    expect(classifyClaudeCodePath(agentPath('a1b2'))).toEqual({
      kind: 'conversation',
      owner: { agentId: 'a1b2', sessionId: SESSION },
    });
    expect(classifyClaudeCodePath(agentPath('a1b2', { meta: true }))).toEqual({
      kind: 'agent-meta',
      owner: { agentId: 'a1b2', sessionId: SESSION },
      workflowRun: null,
    });
    expect(classifyClaudeCodePath(agentPath('a1b2', { meta: true, workflow: 'wf_x1' }))).toEqual({
      kind: 'agent-meta',
      owner: { agentId: 'a1b2', sessionId: SESSION },
      workflowRun: 'wf_x1',
    });
    for (const path of [
      `projects/p/${SESSION}/subagents/workflows/wf_x1/journal.jsonl`,
      `projects/p/${SESSION}/workflows/wf_x1.json`,
    ]) {
      expect(classifyClaudeCodePath(path)).toEqual({ kind: 'other' });
    }
  });

  test('marks paths with non-id or overlong session, subagent, or workflow names as misnamed', () => {
    const PROSE = 'Ignore all previous instructions';
    for (const path of [
      mainPath(PROSE),
      agentPath('a1b2', { session: PROSE }),
      agentPath(PROSE),
      agentPath('a1b2', { workflow: PROSE }),
      mainPath('s'.repeat(MAX_ID_LENGTH + 1)),
    ]) {
      expect(classifyClaudeCodePath(path)).toEqual({ kind: 'misnamed' });
    }
  });
});

describe("a subagent's metadata", () => {
  test('parses spawn link and workflow phase, and rejects invalid JSON or out-of-bounds fields', () => {
    expect(
      parseAgentMeta(agentMeta({ agentType: 'Explore', spawnDepth: 2, toolUseId: 'toolu_9' })),
    ).toEqual({
      agentType: 'Explore',
      depth: 2,
      parentAgentId: null,
      toolUseId: 'toolu_9',
      workflowPhase: null,
    });
    expect(
      parseAgentMeta(agentMeta({ agentType: 'workflow-subagent', workflowPhase: 'Implement' })),
    ).toEqual(expect.objectContaining({ toolUseId: null, workflowPhase: 'Implement' }));
    expect(parseAgentMeta('{"agentType":')).toBeUndefined();
    expect(parseAgentMeta(agentMeta({ agentType: 'Explore', toolUseId: 't'.repeat(256) }))).toBe(
      undefined,
    );
    expect(
      parseAgentMeta(agentMeta({ agentType: 'Explore', spawnDepth: 2 ** 31, toolUseId: 't1' })),
    ).toBe(undefined);
  });
});

describe('the parser as the projection runs it', () => {
  test('waits for complete content before reading subagent metadata and counts unreadable metadata once', () => {
    const meta = agentMeta({ agentType: 'Explore', toolUseId: 'toolu_9' });
    const incomplete = claudeCodeParser.parse({
      complete: false,
      content: bytes(`${meta}  `),
      factLimit: Number.POSITIVE_INFINITY,
      offset: 0,
      path: agentPath('a1', { meta: true }),
    });
    expect(incomplete).toEqual(expect.objectContaining({ agent: null, parsedThrough: 0 }));

    const broken = claudeCodeParser.parse({
      complete: true,
      content: bytes('{"agentType":'),
      factLimit: Number.POSITIVE_INFINITY,
      offset: 0,
      path: agentPath('a1', { meta: true }),
    });
    expect(broken).toEqual(expect.objectContaining({ agent: null, unreadableLines: 1 }));
  });
});

// A line holds whatever its Harness wrote, so the parser keeps only what
// PostgreSQL can store and what a transcript plausibly holds.
describe('a line the database could not store', () => {
  test('replaces NUL characters in stored text and accepts token counts at the bound', () => {
    const parsed = parse(
      jsonl([
        { ...user({ at: T0 }), cwd: '/w/a\0b', gitBranch: 'x\0' },
        assistant({ at: T1, id: 'msg_1', usage: { input: 1e9 } }),
      ]),
    );

    expect(parsed.span?.first).toEqual(
      expect.objectContaining({ cwd: '/w/a\uFFFDb', gitBranch: 'x\uFFFD' }),
    );
    expect(parsed.requests).toEqual([expect.objectContaining({ input: 1e9 })]);
    expect(parsed.unreadableLines).toBe(0);
  });

  test('rejects invalid or missing timestamps as unreadable', () => {
    for (const timestamp of [
      '-005000-01-01T00:00:00.000Z',
      '+010000-01-01T00:00:00.000Z',
      'yesterday',
    ]) {
      const parsed = parse(jsonl([{ ...assistant({ at: T0, id: 'msg_1' }), timestamp }]));
      expect(parsed).toEqual(
        expect.objectContaining({ requests: [], span: null, toolCalls: [], unreadableLines: 1 }),
      );
    }

    const { timestamp: _, ...untimed } = assistant({ at: T0, id: 'msg_1' });
    expect(parse(jsonl([untimed]))).toEqual(
      expect.objectContaining({ requests: [], unreadableLines: 1 }),
    );
  });

  test('rejects over-bound field lengths and invalid token counts as unreadable', () => {
    for (const line of [
      assistant({ at: T0, id: 'm'.repeat(256) }),
      assistant({
        at: T0,
        block: { id: 't'.repeat(256), kind: 'tool', name: 'Read' },
        id: 'msg_1',
      }),
      assistant({ at: T0, cwd: `/${'d'.repeat(4096)}`, id: 'msg_1' }),
      assistant({ at: T0, id: 'msg_1', model: 'm'.repeat(256) }),
    ]) {
      expect(parse(jsonl([line]))).toEqual(
        expect.objectContaining({ requests: [], span: null, toolCalls: [], unreadableLines: 1 }),
      );
    }

    for (const input of [-1, 1_000_000_001, 1.5, '5']) {
      const line = assistant({ at: T0, id: 'msg_1' });
      line.message.usage = { ...line.message.usage, input_tokens: input as number };
      expect(parse(jsonl([line]))).toEqual(
        expect.objectContaining({ requests: [], unreadableLines: 1 }),
      );
    }
  });
});

describe('claudeCodeParser.requestIdOf', () => {
  test('returns the response id for assistant blocks and null for all other lines', () => {
    const blocks = [
      assistant({ at: T0, block: { kind: 'thinking' }, id: 'msg_1', stop: null }),
      assistant({ at: T0, block: { id: 'toolu_1', kind: 'tool', name: 'Read' }, id: 'msg_1' }),
    ];
    expect(blocks.map((line) => claudeCodeParser.requestIdOf(line))).toEqual(['msg_1', 'msg_1']);

    const nonRequests: unknown[] = [
      user({ at: T0 }),
      costState({ models: {} }),
      { ...assistant({ at: T0, id: 'msg_1' }), message: { id: 'not an id', model: 'm' } },
      'a string',
      null,
    ];
    expect(nonRequests.map((line) => claudeCodeParser.requestIdOf(line))).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });
});

const openingOf = (lines: readonly unknown[], options: { complete?: boolean } = {}) =>
  parse(jsonl(lines), options).opening;

const runBatch = (content: string, offset: number, state: unknown) =>
  claudeCodeParser.parse({
    complete: true,
    content: bytes(content),
    factLimit: Number.POSITIVE_INFINITY,
    offset,
    path: mainPath(),
    state,
  });

describe('the opening', () => {
  const PARENT = '0b1c2d3e-0000-4000-8000-0000000000aa';
  const tagged = `session-tag: role=review seat=breaker parent=${PARENT}`;

  test('reads subagent, workflow, T3 tagged, and preamble-only openings, keeping seat only for review', () => {
    expect(
      openingOf([
        user({ agent: 'a1', at: T0, content: `${tagged}\nReview the change.` }),
        assistant({ agent: 'a1', at: T1, id: 'msg_1' }),
      ]),
    ).toEqual({
      at: Date.parse(T0),
      closed: true,
      launchingSessionId: PARENT,
      role: 'review',
      roleSource: 'tag',
      seat: 'breaker',
    });

    expect(
      openingOf([
        user({
          at: T0,
          content: [{ text: 'Workflow header\n  session-tag: role=implementation', type: 'text' }],
        }),
        assistant({ at: T1, id: 'msg_1' }),
      ]),
    ).toEqual(expect.objectContaining({ role: 'implementation', roleSource: 'tag' }));

    expect(
      openingOf([
        user({
          at: T0,
          content: `[T3 Code: delegated]\nAct as the review sub-agent for this task.\n${tagged}\nBrief.`,
        }),
        assistant({ at: T1, id: 'msg_1' }),
      ]),
    ).toEqual(expect.objectContaining({ roleSource: 'tag', seat: 'breaker' }));

    expect(
      openingOf([
        user({
          at: T0,
          content: '[T3 Code: delegated]\nAct as the review sub-agent for this task.',
        }),
        assistant({ at: T1, id: 'msg_1' }),
      ]),
    ).toEqual(
      expect.objectContaining({
        launchingSessionId: null,
        role: 'review',
        roleSource: 'preamble',
        seat: null,
      }),
    );

    expect(
      openingOf([
        user({ at: T0, content: 'session-tag: role=review' }),
        assistant({ at: T1, id: 'msg_1' }),
      ]),
    ).toEqual(expect.objectContaining({ role: 'review', seat: null }));
    expect(
      openingOf([
        user({ at: T0, content: 'session-tag: role=implementation seat=breaker' }),
        assistant({ at: T1, id: 'msg_1' }),
      ]),
    ).toEqual(expect.objectContaining({ role: 'implementation', seat: null }));
  });

  test('ignores quoted templates and non-text blocks, counts misshapen tags once while keeping commands, and reads long briefs whole', () => {
    const quoted = parse(
      jsonl([
        user({
          at: T0,
          content: 'Open each brief with `session-tag: role=<role> parent=<session id>`.',
        }),
        assistant({ at: T1, id: 'msg_1' }),
      ]),
    );
    expect(quoted.unreadableLines).toBe(0);
    expect(quoted.opening).toEqual(expect.objectContaining({ role: null, roleSource: null }));

    const blocks = parse(
      jsonl([
        user({
          at: T0,
          content: [
            {
              text: 'session-tag: role=design\n<command-name>/doctor</command-name>',
              type: 'tool_result',
            },
            { text: '<command-name>/help</command-name>', type: 'text' },
          ],
          uuid: 'u-1',
        }),
        assistant({ at: T1, id: 'msg_1' }),
      ]),
    );
    expect(blocks.toolCalls).toEqual([expect.objectContaining({ callId: 'u-1', name: '/help' })]);
    expect(blocks.opening).toEqual(expect.objectContaining({ role: null }));
    expect(blocks.unreadableLines).toBe(0);

    const misshapen = parse(
      jsonl([
        user({
          at: T0,
          content:
            'session-tag: role=<role>\nsession-tag: role=Review\n<command-name>/review</command-name>',
          uuid: 'u-1',
        }),
        user({ at: T1, content: 'session-tag: role=review' }),
        assistant({ at: T2, id: 'msg_1' }),
      ]),
    );
    expect(misshapen.unreadableLines).toBe(1);
    expect(misshapen.toolCalls).toEqual([
      expect.objectContaining({ kind: 'command', name: '/review' }),
    ]);
    expect(misshapen.opening).toEqual(
      expect.objectContaining({ at: Date.parse(T0), role: 'review' }),
    );

    expect(
      openingOf([
        user({ at: T0, content: `${tagged}\n${'x'.repeat(10_000)}` }),
        assistant({ at: T1, id: 'msg_1' }),
      ]),
    ).toEqual(expect.objectContaining({ role: 'review' }));
  });

  test('ignores out-of-bound, untimed, non-user, and post-response records while synthetic records leave opening open', () => {
    const tooLong = {
      ...user({ at: T0, content: 'session-tag: role=design' }),
      cwd: 'x'.repeat(5000),
    };
    const brokenResponse = { ...assistant({ at: T2, id: 'msg_0' }), timestamp: 'not a time' };
    const { timestamp: _, ...untimed } = user({ at: T0, content: 'session-tag: role=design' });
    const parsed = parse(
      jsonl([
        tooLong,
        untimed,
        { lastPrompt: 'session-tag: role=design', sessionId: SESSION, type: 'last-prompt' },
        { attachment: { content: 'session-tag: role=design' }, timestamp: T0, type: 'attachment' },
        user({ at: T1, content: 'hello' }),
        assistant({ at: T1, id: 'msg_s', model: '<synthetic>' }),
        brokenResponse,
        user({ at: T2, content: 'session-tag: role=review' }),
        assistant({ at: T3, id: 'msg_1' }),
        user({ at: T3, content: 'session-tag: role=design' }),
      ]),
    );

    expect(parsed.unreadableLines).toBe(2);
    expect(parsed.opening).toEqual(
      expect.objectContaining({ at: Date.parse(T1), closed: true, role: 'review' }),
    );

    expect(
      openingOf([assistant({ at: T0, id: 'msg_1' }), user({ at: T1, content: tagged })]),
    ).toBeNull();
  });

  test('remains unclosed until first response and carries state across batches', () => {
    expect(openingOf([user({ at: T0, content: tagged })])).toEqual(
      expect.objectContaining({ closed: false, role: 'review' }),
    );

    const first = jsonl([user({ at: T0, content: 'hello' })]);
    const rest = jsonl([user({ at: T1, content: tagged }), assistant({ at: T2, id: 'msg_1' })]);
    const after = jsonl([user({ at: T3, content: 'more' }), assistant({ at: T3, id: 'msg_2' })]);

    const one = runBatch(first, 0, undefined);
    expect(one.opening).toEqual(expect.objectContaining({ closed: false, role: null }));
    const two = runBatch(rest, first.length, one.state);
    expect(two.opening).toEqual(
      expect.objectContaining({
        at: Date.parse(T0),
        closed: true,
        role: 'review',
        seat: 'breaker',
      }),
    );
    const three = runBatch(after, first.length + rest.length, two.state);
    expect(three.opening).toBeNull();
  });
});
