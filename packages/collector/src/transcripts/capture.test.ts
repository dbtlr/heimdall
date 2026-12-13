import { describe, expect, test } from 'bun:test';
import { closeSync, openSync, writeFileSync, writeSync } from 'node:fs';
import {
  appendFile,
  chmod,
  mkdir,
  open,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { tempStateDir } from '../testing/fixtures.ts';
import { memoryHub } from '../testing/memory-hub.ts';
import { createCapture } from './capture.ts';
import type { TranscriptHub } from './hub-client.ts';
import { startCapture } from './loop.ts';
import { parseSources } from './sources.ts';
import type { Source } from './sources.ts';
import { openSpool } from './spool.ts';
import type { Spool } from './spool.ts';

const NOW = Date.UTC(2026, 9, 9, 12);
const SESSION = 'projects/my-project/0b1c.jsonl';

const setUp = async ({
  chunkLimit,
  readBytes,
  signal,
  wrapSpool = (spool) => spool,
}: {
  chunkLimit?: number;
  readBytes?: number;
  signal?: AbortSignal;
  wrapSpool?: (spool: Spool) => Spool;
} = {}) => {
  const root = await tempStateDir();
  const source: Source = {
    dir: join(root.path, 'claude'),
    harness: 'claude-code',
    name: 'claude-code',
    trees: ['projects'],
  };
  await mkdir(join(source.dir, 'projects'), { recursive: true });
  const stateDir = join(root.path, 'state');
  const remote = memoryHub();
  const warnings: string[] = [];
  const clock = { now: NOW };
  const spool = await openSpool({ stateDir });
  const capture = (sources: Source[] = [source], hub: TranscriptHub = remote.hub) =>
    createCapture({
      chunkLimit,
      hub,
      log: { warn: (message) => warnings.push(message) },
      now: () => clock.now,
      readBytes,
      signal,
      sources,
      spool: wrapSpool(spool),
    });
  const write = async (path: string, content: string) => {
    await mkdir(dirname(join(source.dir, path)), { recursive: true });
    await writeFile(join(source.dir, path), content);
  };
  const append = (path: string, content: string) => appendFile(join(source.dir, path), content);
  const tick = async (c = capture()) => {
    await c.scan();
    return c.drain();
  };
  return {
    append,
    capture,
    clock,
    remote,
    root,
    source,
    spool,
    stateDir,
    tick,
    warnings,
    write,
    [Symbol.asyncDispose]: async () => {
      spool.close();
      await root[Symbol.asyncDispose]();
    },
  };
};

const overwrite = async (path: string, position: number, text: string) => {
  const handle = await open(path, 'r+');
  try {
    await handle.write(text, position);
  } finally {
    await handle.close();
  }
};

test('Antigravity captures only full conversation logs and appends resumed turns', async () => {
  await using t = await setUp();
  const parsed = parseSources({ sources: [{ harness: 'antigravity' }] }, t.root.path);
  if (parsed.kind === 'refused') {
    throw new Error(parsed.problem);
  }
  const capture = t.capture(parsed.sources);
  const conversation = 'brain/0b1c2d3e-0000-4000-8000-000000000001';
  const logs = `${conversation}/.system_generated/logs`;
  const full = `${logs}/transcript_full.jsonl`;
  const dir = join(t.root.path, '.gemini/antigravity-cli');
  await mkdir(join(dir, logs), { recursive: true });
  await mkdir(join(dir, 'brain/other/.system_generated/logs'), { recursive: true });
  for (const path of [
    full,
    `${logs}/transcript.jsonl`,
    `${conversation}/transcript_full.jsonl`,
    'brain/other/.system_generated/logs/transcript_full.jsonl',
    'settings.json',
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- a handful of fixture files.
    await writeFile(join(dir, path), '1\n');
  }
  await t.tick(capture);
  await appendFile(join(dir, full), '2\n');
  await t.tick(capture);
  expect(t.remote.opens).toEqual([`antigravity/${full}`]);
  expect(t.remote.contents('antigravity', full)).toEqual(['1\n2\n']);
});

describe('JSONL and non-JSONL capture', () => {
  test('uploads JSONL transcripts, appends in one generation, holds partial last line, and splits/joins chunks', async () => {
    await using t = await setUp();
    const c = t.capture();
    await t.write(SESSION, '{"a":1}\n{"b":');
    expect(await t.tick(c)).toEqual({ kind: 'drained' });
    expect(t.remote.contents('claude-code', SESSION)).toEqual(['{"a":1}\n']);

    // Partial line settles on next unchanged scan; subsequent append stays in same generation.
    await t.tick(c);
    expect(t.remote.contents('claude-code', SESSION)).toEqual(['{"a":1}\n{"b":']);
    await t.append(SESSION, '2}\n');
    await t.tick(c);
    expect(t.remote.contents('claude-code', SESSION)).toEqual(['{"a":1}\n{"b":2}\n']);
    expect(t.remote.opens).toHaveLength(1);

    // Oversized lines split and outage chunks coalesce within chunkLimit.
    await using t2 = await setUp({ chunkLimit: 8 });
    const c2 = t2.capture();
    await t2.write('projects/long.jsonl', `${'x'.repeat(20)}\n{"b":2}\n`);
    await t2.tick(c2);
    expect(t2.remote.contents('claude-code', 'projects/long.jsonl')).toEqual([
      `${'x'.repeat(20)}\n{"b":2}\n`,
    ]);

    t2.remote.state.down = true;
    await t2.write(SESSION, 'a\n');
    for (const line of ['b\n', 'c\n', 'd\n', 'e\n', 'f\n']) {
      // oxlint-disable-next-line no-await-in-loop -- one scan per line.
      await t2.tick(c2);
      // oxlint-disable-next-line no-await-in-loop -- one scan per line.
      await t2.append(SESSION, line);
    }
    t2.remote.state.down = false;
    await t2.tick(c2);
    expect(t2.remote.contents('claude-code', SESSION)).toEqual(['a\nb\nc\nd\ne\nf\n']);
    expect(t2.remote.sends.slice(-2).map((s) => s.offset)).toEqual([0, 8]);
  });

  test('uploads non-JSONL files whole only after holding still, and opens new generations on change or append', async () => {
    const META = 'projects/my-project/0b1c/subagents/agent-1.meta.json';
    const TXT = 'projects/p/out.txt';
    await using t = await setUp();
    const c = t.capture();
    await t.write(META, '{"kind":"meta"');
    await t.write(TXT, 'line 1\nline 2\n');
    await t.tick(c);
    expect(t.remote.opens).toEqual([]);

    await t.tick(c);
    expect(t.remote.contents('claude-code', META)).toEqual(['{"kind":"meta"']);
    expect(t.remote.contents('claude-code', TXT)).toEqual(['line 1\nline 2\n']);

    await t.write(META, '{"kind":"meta","more":true}');
    await t.append(TXT, 'line 3\n');
    await t.tick(c);
    expect(t.remote.contents('claude-code', META)).toEqual(['{"kind":"meta"']);
    await t.tick(c);
    expect(t.remote.contents('claude-code', META)).toEqual([
      '{"kind":"meta"',
      '{"kind":"meta","more":true}',
    ]);
    expect(t.remote.contents('claude-code', TXT)).toEqual([
      'line 1\nline 2\n',
      'line 1\nline 2\nline 3\n',
    ]);
  });
});

describe('generations and in-place rewrites', () => {
  test('opens a new generation on shrink, rename replacement, prefix mutation, empty spool, or Hub ahead', async () => {
    await using t = await setUp();
    const c = t.capture();
    await t.write(SESSION, '{"a":1}\n{"b":2}\n');
    await t.tick(c);

    // Shrink.
    await t.write(SESSION, '{"c":3}\n');
    await t.tick(c);
    expect(t.remote.contents('claude-code', SESSION)).toEqual(['{"a":1}\n{"b":2}\n', '{"c":3}\n']);

    // Rename replacement.
    await t.write('projects/other.jsonl', '{"c":3}\n{"z":9}\n');
    await rename(join(t.source.dir, 'projects/other.jsonl'), join(t.source.dir, SESSION));
    await t.tick(c);
    expect(t.remote.contents('claude-code', SESSION)).toHaveLength(3);

    // Mutation of already-uploaded bytes never splices.
    await t.write(SESSION, '{"C":3}\n{"z":9}\n{"q":1}\n');
    await t.tick(c);
    expect(t.remote.contents('claude-code', SESSION)).toHaveLength(3);
    await t.tick(c);
    expect(t.remote.contents('claude-code', SESSION)).toHaveLength(4);
    expect(t.remote.contents('claude-code', SESSION).at(-1)).toBe('{"C":3}\n{"z":9}\n{"q":1}\n');

    // Hub claiming higher offset triggers new generation.
    let lied = false;
    const ahead: TranscriptHub = {
      open: t.remote.hub.open,
      send: async (chunk) => {
        if (!lied) {
          lied = true;
          return { held: 1000, kind: 'elsewhere' };
        }
        return t.remote.hub.send(chunk);
      },
    };
    await t.append(SESSION, '{"w":2}\n');
    await t.tick(t.capture([t.source], ahead));
    await t.tick(c);
    expect(t.remote.contents('claude-code', SESSION).at(-1)).toBe(
      '{"C":3}\n{"z":9}\n{"q":1}\n{"w":2}\n',
    );

    // Fresh spool with no record opens a new generation.
    t.spool.close();
    await rm(t.stateDir, { force: true, recursive: true });
    const fresh = await openSpool({ stateDir: t.stateDir });
    try {
      const c2 = createCapture({
        hub: t.remote.hub,
        log: { warn: () => {} },
        now: () => NOW,
        sources: [t.source],
        spool: fresh,
      });
      await c2.scan();
      await c2.drain();
    } finally {
      fresh.close();
    }
    expect(t.remote.contents('claude-code', SESSION)).toHaveLength(6);
  });

  test('detects head and tail window mutations on long files without reopening on normal growth', async () => {
    const LONG = `${'h'.repeat(4096)}\n${'m'.repeat(8192)}\n${'t'.repeat(4096)}\n`;
    await using t = await setUp();
    const c = t.capture();
    await t.write(SESSION, LONG);
    await t.tick(c);
    for (const line of ['{"i":0}\n', '{"i":1}\n']) {
      // oxlint-disable-next-line no-await-in-loop -- sequential scans.
      await t.append(SESSION, line);
      // oxlint-disable-next-line no-await-in-loop -- sequential scans.
      await t.tick(c);
    }
    expect(t.remote.opens).toHaveLength(1);

    // Mutate head window.
    await overwrite(join(t.source.dir, SESSION), 10, 'Z');
    await t.append(SESSION, '{"b":2}\n');
    await t.tick(c);
    await t.tick(c);
    expect(t.remote.contents('claude-code', SESSION)).toHaveLength(2);

    // Mutate tail window.
    await overwrite(join(t.source.dir, SESSION), LONG.length - 10, 'Q');
    await t.append(SESSION, '{"c":3}\n');
    await t.tick(c);
    await t.tick(c);
    expect(t.remote.contents('claude-code', SESSION)).toHaveLength(3);
  });

  test('never splices when rewritten in place between blocks of a multi-block read (body and head)', async () => {
    const v1 = 'a\n'.repeat(200);
    const v2 = 'b\n'.repeat(200);
    let appended1 = 0;
    const file1 = { path: '' };
    await using t1 = await setUp({
      chunkLimit: 16,
      readBytes: 64,
      wrapSpool: (spool) => ({
        ...spool,
        append: (...args) => {
          spool.append(...args);
          appended1 += 1;
          if (appended1 === 1) {
            // oxlint-disable-next-line node/no-sync -- mid-read rewrite.
            writeFileSync(file1.path, v2);
          }
        },
      }),
    });
    file1.path = join(t1.source.dir, SESSION);
    await t1.write(SESSION, v1);
    const c1 = t1.capture();
    for (let i = 0; i < 3; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential.
      await t1.tick(c1);
    }
    const held1 = t1.remote.contents('claude-code', SESSION);
    expect(held1.every((content) => v1.startsWith(content) || v2.startsWith(content))).toBe(true);
    expect(held1.at(-1)).toBe(v2);

    // Rewrite byte 0 past the head window.
    const long1 = `${'a'.repeat(5000)}\n${'c\n'.repeat(3000)}`;
    const long2 = `Z${long1.slice(1)}`;
    let appended2 = 0;
    const file2 = { path: '' };
    await using t2 = await setUp({
      chunkLimit: 1024,
      readBytes: 1024,
      wrapSpool: (spool) => ({
        ...spool,
        append: (...args) => {
          spool.append(...args);
          appended2 += 1;
          if (appended2 === 7) {
            // oxlint-disable-next-line node/no-sync -- mid-read rewrite.
            const handle = openSync(file2.path, 'r+');
            // oxlint-disable-next-line node/no-sync -- mid-read rewrite.
            writeSync(handle, 'Z', 0);
            // oxlint-disable-next-line node/no-sync -- mid-read rewrite.
            closeSync(handle);
          }
        },
      }),
    });
    file2.path = join(t2.source.dir, SESSION);
    await t2.write(SESSION, long1);
    const c2 = t2.capture();
    for (let i = 0; i < 3; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential.
      await t2.tick(c2);
    }
    const held2 = t2.remote.contents('claude-code', SESSION);
    expect(appended2).toBeGreaterThan(7);
    expect(held2.every((content) => long1.startsWith(content) || long2.startsWith(content))).toBe(
      true,
    );
    expect(held2.at(-1)).toBe(long2);
  });
});

describe('spool durability, Hub errors, and deletions', () => {
  test('spools through Hub outages even if source file is deleted or source is removed, and tracks oldestAt', async () => {
    await using t = await setUp();
    const c = t.capture();
    t.remote.state.down = true;
    await t.write(SESSION, '{"a":1}\n');
    expect(await t.tick(c)).toEqual({ kind: 'failed', reason: 'Hub down' });
    t.clock.now = NOW + 60_000;
    await t.append(SESSION, '{"b":2}\n');
    await t.tick(c);

    const summary = t.spool.summary();
    expect(summary.oldestAt).toBe(NOW);
    expect(summary.bytes).toBeGreaterThan(0);

    await rm(join(t.source.dir, SESSION));
    t.remote.state.down = false;
    await t.tick(t.capture([]));
    await t.tick(t.capture([]));
    expect(t.remote.contents('claude-code', SESSION)).toEqual(['{"a":1}\n{"b":2}\n']);
    expect(t.spool.summary()).toEqual({ bytes: 0, oldestAt: null });
  });

  test('respects Hub path deletions permanently and recovers from Hub generation deletion or data loss', async () => {
    await using t1 = await setUp();
    const c1 = t1.capture();
    await t1.write(SESSION, '{"a":1}\n');
    await t1.tick(c1);
    t1.remote.deletePath('claude-code', SESSION);
    await t1.append(SESSION, '{"b":2}\n');
    await t1.tick(c1);
    expect(t1.remote.opens).toEqual([`claude-code/${SESSION}`, `claude-code/${SESSION}`]);
    await t1.append(SESSION, '{"c":3}\n');
    await c1.scan();
    expect(t1.spool.summary().bytes).toBe(0);
    await c1.drain();
    expect(t1.remote.opens).toHaveLength(2);

    // Deleted generation, forgotten Hub, and truncated Hub all re-upload whole file in a new generation.
    await using t2 = await setUp();
    const c2 = t2.capture();
    await t2.write(SESSION, '{"a":1}\n');
    await t2.tick(c2);
    t2.remote.deleteGeneration(1);
    await t2.append(SESSION, '{"b":2}\n');
    await t2.tick(c2);
    await t2.tick(c2);
    expect(t2.remote.contents('claude-code', SESSION)).toEqual(['{"a":1}\n{"b":2}\n']);

    t2.remote.forgetAll();
    await t2.append(SESSION, '{"c":3}\n');
    await t2.tick(c2);
    await t2.tick(c2);
    expect(t2.remote.contents('claude-code', SESSION)).toEqual(['{"a":1}\n{"b":2}\n{"c":3}\n']);

    await using t3 = await setUp();
    const c3 = t3.capture();
    await t3.write(SESSION, '{"a":1}\n');
    await t3.tick(c3);
    t3.remote.truncate(1, 3);
    await t3.append(SESSION, '{"b":2}\n');
    await t3.tick(c3);
    await t3.tick(c3);
    expect(t3.remote.contents('claude-code', SESSION)).toEqual(['{"a', '{"a":1}\n{"b":2}\n']);
  });

  test('isolates refused files and avoids looping when Hub forgets newly opened generations', async () => {
    await using t = await setUp();
    const picky: TranscriptHub = {
      open: async (file) =>
        file.path.includes('bad')
          ? { kind: 'refused', reason: 'Hub answered 422' }
          : t.remote.hub.open(file),
      send: t.remote.hub.send,
    };
    await t.write('projects/a-bad.jsonl', '{"a":1}\n');
    await t.write('projects/b-good.jsonl', '{"b":1}\n');
    expect(await t.tick(t.capture([t.source], picky))).toEqual({
      kind: 'failed',
      reason: 'Hub answered 422',
    });
    expect(t.remote.contents('claude-code', 'projects/b-good.jsonl')).toEqual(['{"b":1}\n']);
    expect(t.spool.summary().bytes).toBeGreaterThan(0);
    expect(t.warnings.some((w) => w.includes('a-bad.jsonl'))).toBe(true);

    await using t2 = await setUp();
    const forgetful: TranscriptHub = {
      open: t2.remote.hub.open,
      send: () => Promise.resolve({ kind: 'unknown' }),
    };
    await t2.write(SESSION, '{"a":1}\n');
    expect((await t2.tick(t2.capture([t2.source], forgetful))).kind).toBe('failed');
    expect(t2.spool.summary().bytes).toBeGreaterThan(0);
  });
});

describe('source walking, safety, and resume', () => {
  test('reads only session trees, ignores symlinks, skips unreadable/non-UTF-8 files, and tolerates shrink to zero', async () => {
    await using t = await setUp();
    const c = t.capture();
    await t.write('history.jsonl', '{"prompt":"x"}\n');
    await t.write('elsewhere/secret.jsonl', '{"s":1}\n');
    await symlink(join(t.source.dir, 'elsewhere'), join(t.source.dir, 'projects/link'));
    await symlink(
      join(t.source.dir, 'elsewhere/secret.jsonl'),
      join(t.source.dir, 'projects/s.jsonl'),
    );
    await t.write('projects/unreadable.jsonl', '{"u":1}\n');
    await chmod(join(t.source.dir, 'projects/unreadable.jsonl'), 0o000);
    await t.write(SESSION, '{"a":1}\n');
    if (process.platform !== 'darwin') {
      const bad = Buffer.concat([
        Buffer.from(join(t.source.dir, 'projects/bad')),
        Buffer.from([255]),
        Buffer.from('.jsonl'),
      ]);
      await writeFile(bad, '{"a":1}\n');
    }
    try {
      await t.tick(c);
      await t.tick(c);
    } finally {
      await chmod(join(t.source.dir, 'projects/unreadable.jsonl'), 0o600);
    }

    expect(t.remote.opens).toEqual([`claude-code/${SESSION}`]);
    expect(t.warnings.some((w) => w.includes('unreadable.jsonl'))).toBe(true);
    if (process.platform !== 'darwin') {
      expect(t.warnings.filter((w) => w.includes('not UTF-8'))).toHaveLength(1);
    }

    await truncate(join(t.source.dir, SESSION), 0);
    const prevWarnings = t.warnings.length;
    expect(await t.tick(c)).toEqual({ kind: 'drained' });
    expect(t.warnings).toHaveLength(prevWarnings);
  });

  test('reports capturing, absent, unreadable, empty, and mid-scan absent sources accurately', async () => {
    const reported: string[] = [];
    const holder: { capture?: ReturnType<typeof createCapture> } = {};
    await using t = await setUp({
      wrapSpool: (spool) => ({
        ...spool,
        append: (...args) => {
          spool.append(...args);
          const gone = holder.capture?.section().sources.find((s) => s.name === 'gone');
          if (gone !== undefined) {
            reported.push(gone.status);
          }
        },
      }),
    });
    const empty = t.capture([]);
    await empty.scan();
    expect(empty.section()).toEqual({ sources: [], spool: { bytes: 0, oldestAt: null } });

    const absent: Source = { ...t.source, dir: join(t.root.path, 'nowhere'), name: 'gone' };
    const locked: Source = { ...t.source, dir: join(t.root.path, 'locked'), name: 'locked' };
    await mkdir(locked.dir);
    await chmod(locked.dir, 0o000);
    await t.write(SESSION, '{"a":1}\n');
    try {
      holder.capture = t.capture([t.source, absent, locked]);
      await holder.capture.scan();
      expect(holder.capture.section().sources).toEqual([
        { harness: 'claude-code', name: 'claude-code', status: 'capturing' },
        { harness: 'claude-code', name: 'gone', status: 'absent' },
        { harness: 'claude-code', name: 'locked', status: 'unreadable' },
      ]);
      expect(reported).toEqual(['absent']);
    } finally {
      await chmod(locked.dir, 0o700);
    }

    // Unreadable session subtree marks source unreadable.
    await chmod(join(t.source.dir, 'projects'), 0o000);
    try {
      const c = t.capture();
      await c.scan();
      expect(c.section().sources[0]?.status).toBe('unreadable');
    } finally {
      await chmod(join(t.source.dir, 'projects'), 0o700);
    }
  });

  test('skips reopening unchanged files and resumes partial reads after interruption', async () => {
    const observed: string[] = [];
    await using t = await setUp({
      wrapSpool: (spool) => ({
        ...spool,
        observe: (...args) => {
          observed.push(args[1]);
          return spool.observe(...args);
        },
      }),
    });
    const c = t.capture();
    await t.write(SESSION, '{"a":1}\n');
    await t.tick(c);
    await t.tick(c);
    const settled = observed.length;
    for (let i = 0; i < 4; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential.
      await t.tick(c);
    }
    expect(settled).toBeGreaterThan(0);
    expect(observed).toHaveLength(settled);

    // Partial read cut short by abort resumes to end on next run.
    const lines = '{"a":12345678}\n'.repeat(8);
    await using t2 = await setUp({ chunkLimit: 16, readBytes: 16 });
    await t2.write(SESSION, lines);
    const stopAfterOneChunk = async () => {
      const stopping = new AbortController();
      const cap = createCapture({
        chunkLimit: 16,
        hub: t2.remote.hub,
        log: { warn: () => {} },
        now: () => NOW,
        readBytes: 16,
        signal: stopping.signal,
        sources: [t2.source],
        spool: {
          ...t2.spool,
          append: (...args) => {
            t2.spool.append(...args);
            stopping.abort();
          },
        },
      });
      await cap.scan();
    };
    await stopAfterOneChunk();
    await stopAfterOneChunk();
    await t2.tick();
    expect(t2.remote.contents('claude-code', SESSION)).toEqual([lines]);
  });

  test('stops scans, drains, and capture loop cleanly on abort without logging spurious upload failures', async () => {
    const FOUR_BLOCKS = '{"a":12345678}\n'.repeat(4);
    const WRITTEN = ['a', 'b', 'c'];

    // Scan stops after current block.
    const stopScan = new AbortController();
    const observed: string[] = [];
    let appended = 0;
    await using t1 = await setUp({
      chunkLimit: 16,
      readBytes: 16,
      signal: stopScan.signal,
      wrapSpool: (spool) => ({
        ...spool,
        append: (...args) => {
          spool.append(...args);
          appended += 1;
          if (appended === 2) {
            stopScan.abort();
          }
        },
        observe: (...args) => {
          observed.push(args[1]);
          return spool.observe(...args);
        },
      }),
    });
    await Promise.all(WRITTEN.map((name) => t1.write(`projects/${name}.jsonl`, FOUR_BLOCKS)));
    await t1.capture().scan();
    expect(appended).toBe(2);
    expect(observed).toEqual(['projects/a.jsonl']);

    // Drain stops after in-flight request.
    const stopDrain = new AbortController();
    await using t2 = await setUp({ chunkLimit: 16, readBytes: 16, signal: stopDrain.signal });
    await Promise.all(WRITTEN.map((name) => t2.write(`projects/${name}.jsonl`, FOUR_BLOCKS)));
    const c2 = t2.capture([t2.source], {
      open: t2.remote.hub.open,
      send: async (chunk) => {
        const answer = await t2.remote.hub.send(chunk);
        stopDrain.abort();
        return answer;
      },
    });
    await c2.scan();
    await c2.drain();
    expect(t2.remote.sends).toHaveLength(1);
    expect(t2.spool.summary().bytes).toBeGreaterThan(0);

    // Loop suppresses aborted request warning.
    const stopLoop = new AbortController();
    const sent = Promise.withResolvers<undefined>();
    const logged: string[] = [];
    await using t3 = await setUp({ chunkLimit: 16, signal: stopLoop.signal });
    await t3.write(SESSION, FOUR_BLOCKS);
    const c3 = t3.capture([t3.source], {
      open: t3.remote.hub.open,
      send: () => {
        stopLoop.abort();
        sent.resolve(undefined);
        return Promise.resolve({ kind: 'failed', reason: 'The request was aborted' });
      },
    });
    const stop = startCapture({
      capture: c3,
      intervalMs: 5,
      log: { info: (m) => logged.push(m), warn: (m) => logged.push(m) },
      now: () => NOW,
      signal: stopLoop.signal,
    });
    await sent.promise;
    await stop();
    expect(logged).toEqual([]);
  });
});
