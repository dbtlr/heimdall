import { expect, test } from 'bun:test';
import { mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { tempStateDir } from '../testing/fixtures.ts';
import { findSharedDirectory, parseSources } from './sources.ts';
import type { Source } from './sources.ts';

const HOME = '/home/operator';

const sourcesOf = (section: unknown) => {
  const parsed = parseSources(section, HOME);
  if (parsed.kind === 'refused') {
    throw new Error(parsed.problem);
  }
  return parsed.sources;
};

const problemOf = (section: unknown) => {
  const parsed = parseSources(section, HOME);
  if (parsed.kind === 'sources') {
    throw new Error('expected the section to be refused');
  }
  return parsed.problem;
};

const many = (count: number) => ({
  sources: Array.from({ length: count }, (_, index) => ({
    dir: `/srv/${String(index)}`,
    harness: 'codex',
    name: `s${String(index)}`,
  })),
});

const at = (dir: string, name: string): Source => ({
  dir,
  harness: 'claude-code',
  name,
  trees: ['projects'],
});

test('parses empty configs, defaults, custom names, tilde/trailing-slash normalization, and 64-source cap', () => {
  expect(sourcesOf(undefined)).toEqual([]);
  expect(sourcesOf({})).toEqual([]);
  expect(sourcesOf({ sources: [] })).toEqual([]);

  expect(sourcesOf({ sources: [{ harness: 'claude-code' }, { harness: 'codex' }] })).toEqual([
    {
      dir: '/home/operator/.claude',
      harness: 'claude-code',
      name: 'claude-code',
      trees: ['projects'],
    },
    { dir: '/home/operator/.codex', harness: 'codex', name: 'codex', trees: ['sessions'] },
  ]);

  expect(sourcesOf({ sources: [{ harness: 'codex', name: 'codex-work' }] })[0]?.name).toBe(
    'codex-work',
  );
  expect(
    sourcesOf({
      sources: [
        { dir: '~/work/.claude', harness: 'claude-code', name: 'a' },
        { dir: '~', harness: 'codex', name: 'b' },
        { dir: '/srv/agents/.codex//', harness: 'codex', name: 'c' },
      ],
    }).map((s) => s.dir),
  ).toEqual(['/home/operator/work/.claude', '/home/operator', '/srv/agents/.codex']);

  expect(sourcesOf(many(64))).toHaveLength(64);
  expect(problemOf(many(65))).toContain('64');
});

test('refuses relative paths, unknown harnesses, invalid names, duplicates, unknown keys, and bad shapes', () => {
  expect(problemOf({ sources: [{ dir: 'agents/.codex', harness: 'codex' }] })).toContain(
    '"agents/.codex"',
  );
  expect(problemOf({ sources: [{ dir: '~other/.codex', harness: 'codex' }] })).toContain(
    '"~other/.codex"',
  );
  expect(problemOf({ sources: [{ harness: 'cursor' }] })).toContain('"cursor"');
  expect(problemOf({ sources: [{ harness: 'codex', name: 'Codex Work' }] })).toContain(
    '"Codex Work"',
  );
  expect(
    problemOf({
      sources: [
        { dir: '/a', harness: 'claude-code' },
        { dir: '/b', harness: 'claude-code' },
      ],
    }),
  ).toBe('two sessions.sources share the name "claude-code"; give one a distinct name.');
  expect(
    problemOf({
      sources: [
        { harness: 'claude-code' },
        { dir: '~/.claude/', harness: 'claude-code', name: 'again' },
      ],
    }),
  ).toBe('two sessions.sources read the directory "/home/operator/.claude"; list it once.');
  expect(problemOf({ sources: [{ harness: 'codex', path: '/x' }] })).toContain('path');
  expect(problemOf({ sources: [{ dir: '/x' }] })).toContain('harness');
  expect(problemOf('codex')).toContain('sessions');
  expect(problemOf({ sources: 'codex' })).toContain('sessions.sources');
  expect(problemOf({ sources: ['codex'] })).toContain('sessions.sources');
  expect(problemOf({ sorces: [], sources: [] })).toContain('sorces');
});

test('findSharedDirectory detects symlinked aliases and ignores distinct or absent directories', async () => {
  await using root = await tempStateDir();
  await mkdir(join(root.path, 'claude'));
  await mkdir(join(root.path, 'other'));
  await symlink(join(root.path, 'claude'), join(root.path, 'alias'));

  expect(
    await findSharedDirectory([
      at(join(root.path, 'claude'), 'claude-code'),
      at(join(root.path, 'alias'), 'work'),
    ]),
  ).toContain('"claude-code" and "work" read one directory');

  expect(
    await findSharedDirectory([
      at(join(root.path, 'claude'), 'a'),
      at(join(root.path, 'other'), 'b'),
      at(join(root.path, 'gone-1'), 'c'),
      at(join(root.path, 'gone-2'), 'd'),
    ]),
  ).toBeUndefined();
});
