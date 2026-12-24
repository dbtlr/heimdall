import { beforeAll, describe, expect, test } from 'bun:test';

import type { MockTerminal } from '@loomcli/testing';

import { claudeCodeParser } from './claude-code-parser.ts';
import { projectTranscripts } from './projection.ts';
import { MAX_LINE_BYTES } from './session-insight.ts';
import { agentPath, assistant, jsonl, mainPath, SESSION, user } from './testing/claude-code.ts';
import { configArgs, hubConfig, invoke } from './testing/cli.ts';
import { gzip } from './testing/hub.ts';
import type { testDatabase } from './testing/postgres.ts';
import { migratedDatabase, startTestServer } from './testing/postgres.ts';
import { writeHeldLines, writeRequestLines } from './transcript-reader.ts';
import { appendChunk, deleteTranscripts, openGeneration } from './transcripts.ts';

// A test run on its own would otherwise pay for `initdb` within its timeout.
beforeAll(startTestServer, 60_000);

const NOW = Date.UTC(2026, 9, 6, 12);
const at = (second: number) => new Date(Date.UTC(2026, 9, 6, 12, 0, second)).toISOString();

// A main conversation whose first response spans two lines, as Claude Code
// writes one line per content block, and a subagent it spawned.
const MAIN_LINES = [
  user({ at: at(0) }),
  assistant({ at: at(1), block: { kind: 'thinking' }, id: 'msg_a', stop: null }),
  assistant({ at: at(2), id: 'msg_a', usage: { input: 3, output: 5 } }),
  user({ at: at(3) }),
];
const MAIN = jsonl(MAIN_LINES);
const SUBAGENT = jsonl([user({ agent: 's1', at: at(4) })]);

// Standard output is a terminal 80 columns wide; standard error and input are not.
const A_TERMINAL: MockTerminal = { columns: 80, rows: 24, streams: ['stdout'] };

type Db = Awaited<ReturnType<typeof testDatabase>>;

// Stores `content` at `path` of laptop-1's claude-code source, one line per
// chunk as a Collector might send it, and answers its generation.
const store = async (db: Db, path: string, content: string | Uint8Array) => {
  const opened = await db.sql.begin((tx) =>
    openGeneration(tx, { now: NOW, path, source: 'claude-code', system: 'laptop-1' }),
  );
  if (opened.kind !== 'opened') {
    throw new Error(`Could not open ${path}.`);
  }
  let offset = 0;
  const lines = typeof content === 'string' ? content.split(/(?<=\n)/u) : [content];
  for (const line of lines) {
    const length = typeof line === 'string' ? Buffer.byteLength(line) : line.byteLength;
    // oxlint-disable-next-line no-await-in-loop -- chunks go in order, as the Collector sends them.
    const packed = await gzip(line);
    // oxlint-disable-next-line no-await-in-loop -- chunks go in order, as the Collector sends them.
    await db.sql.begin((tx) =>
      appendChunk(tx, {
        content: packed,
        generation: opened.generation,
        length,
        now: NOW,
        offset,
        system: 'laptop-1',
      }),
    );
    offset += length;
  }
  return opened.generation;
};

// A database holding a projected Session with one subagent, and the Hub's
// configuration file for it. `rewritten` is stored as a later generation of
// the main transcript, as when the file was replaced. `deleted` is stored as
// one more, which is marked deleted after it is projected, as when the Hub
// deletes a System's transcripts before the next projection.
const archive = async ({ deleted, rewritten }: { deleted?: string; rewritten?: string } = {}) => {
  const db = await migratedDatabase();
  const main = await store(db, mainPath(), MAIN);
  await store(db, agentPath('s1'), SUBAGENT);
  if (rewritten !== undefined) {
    await store(db, mainPath(), rewritten);
  }
  const doomed = deleted === undefined ? undefined : await store(db, mainPath(), deleted);
  await db.sql`
    INSERT INTO transcript_source_harnesses (system, source, harness, sent_at)
    VALUES ('laptop-1', 'claude-code', 'claude-code', now())
  `;
  await projectTranscripts(db.sql);
  if (doomed !== undefined) {
    await db.sql`UPDATE transcript_generations SET deleted_at = now() WHERE id = ${doomed}::bigint`;
  }
  const config = await hubConfig(db);
  return {
    config,
    db,
    main,
    [Symbol.asyncDispose]: async () => {
      await config[Symbol.asyncDispose]();
      await db[Symbol.asyncDispose]();
    },
  };
};

const show = (config: { path: string }, args: string[], terminal?: MockTerminal) =>
  invoke(['transcripts', 'show', ...args, ...configArgs(config)], { terminal });

// The lines `bytes` holds, each with its newline, in order.
const linesIn = (bytes: Buffer) =>
  bytes
    .toString()
    .split(/(?<=\n)/u)
    .filter((line) => line !== '');

describe('transcripts show', () => {
  test('by request prints every line across live generations once, excluding other requests and deleted generations', async () => {
    const extra = assistant({ at: at(1), block: { kind: 'text' }, id: 'msg_a', stop: null });
    const other = assistant({ at: at(1), id: 'msg_b', usage: { input: 7, output: 9 } });
    const onlyDeleted = assistant({
      at: at(1),
      block: { kind: 'text' },
      id: 'msg_a',
      stop: 'end_turn',
    });
    await using a = await archive({
      deleted: jsonl([MAIN_LINES[0], MAIN_LINES[1], onlyDeleted, MAIN_LINES[2]]),
      rewritten: jsonl([MAIN_LINES[0], MAIN_LINES[1], extra, other, MAIN_LINES[2], MAIN_LINES[3]]),
    });

    const { bytes, code, stderr } = await show(a.config, [
      '--system',
      'laptop-1',
      '--source',
      'claude-code',
      '--request',
      'msg_a',
    ]);

    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(linesIn(bytes).toSorted()).toEqual(
      linesIn(Buffer.from(jsonl([MAIN_LINES[1], MAIN_LINES[2], extra]))).toSorted(),
    );
  });

  test('by Session, --agent, generation, and request locator print the exact matching lines', async () => {
    await using a = await archive();
    const [request] = await a.db.sql`
      SELECT system, source, path, generation, byte_offset FROM insight.requests
      WHERE request_id = 'msg_a'
    `;
    if (request === undefined) {
      throw new Error('The request was not projected.');
    }

    const bySession = await show(a.config, [
      '--system',
      'laptop-1',
      '--source',
      'claude-code',
      '--session',
      SESSION,
    ]);
    expect(bySession.code).toBe(0);
    expect(bySession.bytes.toString()).toBe(MAIN);

    const byAgent = await show(a.config, [
      '--system',
      'laptop-1',
      '--source',
      'claude-code',
      '--session',
      SESSION,
      '--agent',
      's1',
    ]);
    expect(byAgent.code).toBe(0);
    expect(byAgent.bytes.toString()).toBe(SUBAGENT);

    const byGen = await show(a.config, ['--generation', String(a.main)]);
    expect(byGen.bytes.toString()).toBe(MAIN);

    const byLocator = await show(a.config, [
      '--system',
      request.system,
      '--source',
      request.source,
      '--path',
      request.path,
      '--generation',
      request.generation,
      '--offset',
      request.byte_offset,
    ]);
    expect(byLocator.stderr).toBe('');
    expect(byLocator.code).toBe(0);
    expect(byLocator.bytes.toString()).toBe(jsonl([MAIN_LINES[2]]));
  });

  test('unknown requests, Sessions, generations, mismatched locators, and invalid offsets exit non-zero', async () => {
    await using a = await archive();
    const generation = String(a.main);

    const badRequest = await show(a.config, [
      '--system',
      'laptop-1',
      '--source',
      'claude-code',
      '--request',
      'msg_nope',
    ]);
    expect(badRequest.stderr).toContain('No request msg_nope of claude-code on laptop-1');
    expect(badRequest.bytes.byteLength).toBe(0);
    expect(badRequest.code).toBe(1);

    const badSession = await show(a.config, [
      '--system',
      'laptop-1',
      '--source',
      'claude-code',
      '--session',
      'no-such-session',
    ]);
    expect(badSession.stderr).toContain('No Session no-such-session of claude-code on laptop-1');
    expect(badSession.code).toBe(1);

    const unknownGen = await show(a.config, ['--generation', '999999']);
    expect(unknownGen.stderr).toContain('No generation 999999.');
    expect(unknownGen.bytes.byteLength).toBe(0);
    expect(unknownGen.code).toBe(1);

    for (const filter of [
      ['--system', 'server-1'],
      ['--source', 'codex'],
      ['--path', 'projects/elsewhere.jsonl'],
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one locator at a time.
      const res = await show(a.config, [...filter, '--generation', generation, '--offset', '0']);
      expect([filter, res.stderr.includes(`No generation ${generation} `), res.code]).toEqual([
        filter,
        true,
        1,
      ]);
      expect(res.bytes.byteLength).toBe(0);
    }

    const inside = await show(a.config, ['--generation', generation, '--offset', '1']);
    expect(inside.stderr).toContain(`Byte 1 of generation ${generation} does not start a line.`);
    expect(inside.code).toBe(1);

    const past = await show(a.config, [
      '--generation',
      generation,
      '--offset',
      String(Buffer.byteLength(MAIN)),
    ]);
    expect(past.stderr).toContain('past its end');
    expect(past.code).toBe(1);
  });

  test('rejects invalid flag combinations and deleted generations', async () => {
    await using a = await archive();

    const nothing = await show(a.config, []);
    const bare = await show(a.config, ['--session', SESSION]);
    const both = await show(a.config, [
      '--system',
      'laptop-1',
      '--source',
      'claude-code',
      '--session',
      SESSION,
      '--generation',
      String(a.main),
    ]);
    expect(nothing.stderr).toContain('--session');
    expect(nothing.code).not.toBe(0);
    expect(bare.stderr).toContain('--system and --source');
    expect(bare.code).not.toBe(0);
    expect(both.stderr).toContain('only one');
    expect(both.code).not.toBe(0);

    await deleteTranscripts(a.db.sql, { dryRun: false, now: NOW, system: 'laptop-1' });
    const deleted = await show(a.config, ['--generation', String(a.main)]);
    expect(deleted.stderr).toContain(`Generation ${String(a.main)} was deleted.`);
    expect(deleted.code).toBe(1);
  });

  test('on a terminal escapes control characters, and piped writes the bytes as held', async () => {
    await using a = await archive();
    const content = 'plain \u001b[31mred\u001b[0m\n';
    const generation = String(await store(a.db, 'projects/p/tool-results/out.txt', content));

    const piped = await show(a.config, ['--generation', generation]);
    const shown = await show(a.config, ['--generation', generation], A_TERMINAL);

    expect(piped.bytes.toString()).toBe(content);
    expect(shown.stdout).toBe('plain \\u001b[31mred\\u001b[0m\n');
  });

  test('on a terminal shows a sequence the generation ends inside as a replacement character', async () => {
    await using a = await archive();
    // The first byte of `é` and none of the second.
    const content = new Uint8Array([...Buffer.from('a\n'), Buffer.from('é')[0] ?? 0]);
    const generation = String(await store(a.db, 'projects/p/tool-results/cut.txt', content));

    const shown = await show(a.config, ['--generation', generation], A_TERMINAL);

    expect(shown.stdout).toBe('a\n\uFFFD');
  });
});

describe('writeHeldLines', () => {
  test('writes windowed bytes to EOF, and with oneLine stops after the first newline', async () => {
    await using db = await migratedDatabase();
    const generation = await store(db, mainPath(), MAIN);
    const held = Buffer.byteLength(MAIN);
    // A window smaller than a line, so every read stops inside one.
    const windowBytes = 7;

    const all: Uint8Array[] = [];
    await writeHeldLines(
      db.sql,
      { from: 0, generation, held, oneLine: false, windowBytes },
      async (bytes) => {
        all.push(bytes);
      },
    );
    expect(Buffer.concat(all).toString()).toBe(MAIN);

    const from = Buffer.byteLength(jsonl(MAIN_LINES.slice(0, 1)));
    const one: Uint8Array[] = [];
    await writeHeldLines(
      db.sql,
      { from, generation, held, oneLine: true, windowBytes },
      async (bytes) => {
        one.push(bytes);
      },
    );
    expect(Buffer.concat(one).toString()).toBe(jsonl([MAIN_LINES[1]]));
  });
});

describe('writeRequestLines', () => {
  test('writes windowed request lines including an unterminated tail, and skips lines over MAX_LINE_BYTES', async () => {
    await using db = await migratedDatabase();
    const last = JSON.stringify(assistant({ at: at(5), id: 'msg_a' }));
    const content = MAIN + last;
    const generation = await store(db, mainPath(), content);
    const written: Uint8Array[] = [];

    await writeRequestLines(
      db.sql,
      {
        generations: [{ generation, held: Buffer.byteLength(content) }],
        request: 'msg_a',
        requestIdOf: claudeCodeParser.requestIdOf,
        windowBytes: 7,
      },
      async (bytes) => {
        written.push(bytes);
      },
    );
    expect(Buffer.concat(written).toString()).toBe(jsonl([MAIN_LINES[1], MAIN_LINES[2]]) + last);

    const line = JSON.stringify({ ...assistant({ at: at(1), id: 'msg_a' }), pad: '' });
    // One byte over the limit, read in windows of half the limit.
    const long = `${line.slice(0, -2)}${'a'.repeat(MAX_LINE_BYTES + 1 - line.length)}"}`;
    const oversized = `${long}\n${jsonl([MAIN_LINES[2]])}`;
    const overGen = await store(db, mainPath(), oversized);
    const filtered: Uint8Array[] = [];

    await writeRequestLines(
      db.sql,
      {
        generations: [{ generation: overGen, held: Buffer.byteLength(oversized) }],
        request: 'msg_a',
        requestIdOf: claudeCodeParser.requestIdOf,
        windowBytes: MAX_LINE_BYTES / 2,
      },
      async (bytes) => {
        filtered.push(bytes);
      },
    );

    expect(Buffer.byteLength(long)).toBe(MAX_LINE_BYTES + 1);
    expect(Buffer.concat(filtered).toString()).toBe(jsonl([MAIN_LINES[2]]));
  });
});
