import { expect, test } from 'bun:test';
import { constants } from 'node:fs';
import { chmod, mkdir, open, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { HarnessesSectionSchema, MAX_HARNESS_INSTALLS } from '@heimdall/schema';

import { fileReader, findHarnessInstalls } from './harness-installs.ts';
import type { DirEntry, InstallReader } from './harness-installs.ts';
import { tempStateDir } from './testing/fixtures.ts';

const HOME = '/home/operator';
const MISE = `${HOME}/.local/share/mise/installs`;

type Node =
  | { kind: 'dir' }
  | { kind: 'file'; text: string }
  | { kind: 'link' }
  | { kind: 'denied' };

const parentsOf = (path: string) => {
  const parts = path.split('/').slice(1);
  return parts.slice(0, -1).map((_, i) => `/${parts.slice(0, i + 1).join('/')}`);
};

const tree = ({
  denied = [],
  dirs = [],
  files = {},
  links = [],
}: {
  denied?: string[];
  dirs?: string[];
  files?: Record<string, string>;
  links?: string[];
}): InstallReader => {
  const nodes = new Map<string, Node>();
  const add = (path: string, node: Node) => {
    for (const parent of parentsOf(path)) {
      if (!nodes.has(parent)) {
        nodes.set(parent, { kind: 'dir' });
      }
    }
    nodes.set(path, node);
  };
  for (const path of dirs) {
    add(path, { kind: 'dir' });
  }
  for (const [path, text] of Object.entries(files)) {
    add(path, { kind: 'file', text });
  }
  for (const path of links) {
    add(path, { kind: 'link' });
  }
  for (const path of denied) {
    add(path, { kind: 'denied' });
  }
  return {
    readDir: (path) => {
      const node = nodes.get(path);
      if (node?.kind === 'denied') {
        return Promise.reject(new Error('EACCES'));
      }
      if (node?.kind !== 'dir') {
        return Promise.resolve(undefined);
      }
      const entries: DirEntry[] = [];
      for (const [child, found] of nodes) {
        if (child.startsWith(`${path}/`) && !child.slice(path.length + 1).includes('/')) {
          entries.push({
            isDirectory: found.kind === 'dir',
            isSymlink: found.kind === 'link',
            name: child.slice(path.length + 1),
          });
        }
      }
      return Promise.resolve(entries);
    },
    readText: (path) => {
      const node = nodes.get(path);
      if (node?.kind === 'denied') {
        return Promise.reject(new Error('EACCES'));
      }
      return Promise.resolve(node?.kind === 'file' ? node.text : undefined);
    },
  };
};

const find = (
  reader: InstallReader,
  platform: 'darwin' | 'linux' = 'linux',
  env: Record<string, string | undefined> = {},
) => findHarnessInstalls({ env, home: HOME, platform, reader });

test('finding installs takes only a filesystem reader, so no Harness binary can run', async () => {
  const source = await readFile(join(import.meta.dir, 'harness-installs.ts'), 'utf8');

  expect(findHarnessInstalls.length).toBe(1);
  expect(source).not.toMatch(/child_process|Bun\.spawn|Bun\.\$|subprocess|execFile/u);
});

test('reads mise, native, npm, and Homebrew installs with platform isolation and deduplication', async () => {
  expect(
    await find(tree({ dirs: [`${HOME}/.config`, '/usr/lib/node_modules/typescript'] })),
  ).toEqual([]);

  // Mise installs, npm-backed tool name, symlinks for full versions vs aliases.
  expect(
    await find(
      tree({
        dirs: [
          `${MISE}/claude/2.1.296`,
          `${MISE}/claude/2.0.5`,
          `${MISE}/codex/0.162.1`,
          `${MISE}/npm-openai-codex/0.160.0`,
          `${MISE}/node/22.1.0`,
        ],
        links: [
          `${MISE}/claude/2`,
          `${MISE}/claude/2.1`,
          `${MISE}/claude/latest`,
          `${MISE}/claude/2.2.0`,
          `${MISE}/codex/latest`,
        ],
      }),
    ),
  ).toEqual([
    { harness: 'claude-code', location: 'mise', version: '2.0.5' },
    { harness: 'claude-code', location: 'mise', version: '2.1.296' },
    { harness: 'claude-code', location: 'mise', version: '2.2.0' },
    { harness: 'codex', location: 'mise', version: '0.160.0' },
    { harness: 'codex', location: 'mise', version: '0.162.1' },
  ]);

  // Native installer versions.
  const nativeDir = `${HOME}/.local/share/claude/versions`;
  expect(
    await find(
      tree({
        files: {
          [`${nativeDir}/2.1.290`]: '',
          [`${nativeDir}/2.1.296`]: '',
          [`${nativeDir}/.lock`]: '',
        },
        links: [`${nativeDir}/current`],
      }),
      'linux',
    ),
  ).toEqual([
    { harness: 'claude-code', location: 'native', version: '2.1.290' },
    { harness: 'claude-code', location: 'native', version: '2.1.296' },
  ]);

  // Global/local npm roots & platform scoping & dedup.
  await Promise.all(
    (
      [
        ['linux', '/usr/lib/node_modules', 'claude-code', '@anthropic-ai/claude-code', '2.1.1'],
        ['darwin', '/opt/homebrew/lib/node_modules', 'codex', '@openai/codex', '0.6.0'],
        ['linux', `${HOME}/.npm-global/lib/node_modules`, 'codex', '@openai/codex', '0.7.0'],
        [
          'linux',
          `${HOME}/.claude/local/node_modules`,
          'claude-code',
          '@anthropic-ai/claude-code',
          '1.0.9',
        ],
      ] as const
    ).map(async ([platform, root, harness, pkg, version]) => {
      expect(
        await find(
          tree({ files: { [`${root}/${pkg}/package.json`]: JSON.stringify({ version }) } }),
          platform,
        ),
      ).toEqual([{ harness, location: 'npm', version }]);
    }),
  );
  expect(
    await find(
      tree({
        files: {
          '/opt/homebrew/lib/node_modules/@openai/codex/package.json': '{"version":"0.6.0"}',
          [`${HOME}/.claude/local/node_modules/@openai/codex/package.json`]: '{"version":"0.5.0"}',
        },
      }),
      'linux',
    ),
  ).toEqual([]);
  expect(
    await find(
      tree({
        files: {
          '/usr/lib/node_modules/@openai/codex/package.json': '{"version":"0.5.0"}',
          '/usr/local/lib/node_modules/@openai/codex/package.json': '{"version":"0.5.0"}',
        },
      }),
    ),
  ).toEqual([{ harness: 'codex', location: 'npm', version: '0.5.0' }]);

  // Homebrew Cellar/Caskroom + keg revisions + multi-location stable order.
  expect(
    await find(
      tree({
        dirs: [
          '/home/linuxbrew/.linuxbrew/Cellar/codex/0.5.0_1',
          '/home/linuxbrew/.linuxbrew/Cellar/codex/0.6.0',
          '/home/linuxbrew/.linuxbrew/Cellar/wget/1.2.3',
        ],
      }),
      'linux',
    ),
  ).toEqual([
    { harness: 'codex', location: 'homebrew', version: '0.5.0' },
    { harness: 'codex', location: 'homebrew', version: '0.6.0' },
  ]);
  expect(
    await find(
      tree({
        dirs: [`${MISE}/claude/2.1.296`, '/opt/homebrew/Caskroom/claude-code/2.1.200'],
        files: {
          '/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/package.json':
            '{"version":"2.0.0"}',
        },
      }),
      'darwin',
    ),
  ).toEqual([
    { harness: 'claude-code', location: 'homebrew', version: '2.1.200' },
    { harness: 'claude-code', location: 'mise', version: '2.1.296' },
    { harness: 'claude-code', location: 'npm', version: '2.0.0' },
  ]);
});

test('reports unknown for malformed/unreadable installs and ignores empty, non-version, or plain-file entries', async () => {
  const pkg = '/usr/lib/node_modules/@openai/codex';
  await Promise.all(
    (
      [
        {},
        { 'package.json': 'not json' },
        { 'package.json': '{"version":5}' },
        { 'package.json': '{"version":"latest!"}' },
      ] as Record<string, string>[]
    ).map(async (files) => {
      expect(
        await find(
          tree({
            dirs: [pkg],
            files: Object.fromEntries(
              Object.entries(files).map(([name, text]) => [`${pkg}/${name}`, text]),
            ),
          }),
        ),
      ).toEqual([{ harness: 'codex', location: 'npm', version: 'unknown' }]);
    }),
  );

  expect(await find(tree({ denied: [`${pkg}/package.json`], dirs: [pkg] }))).toEqual([
    { harness: 'codex', location: 'npm', version: 'unknown' },
  ]);
  expect(await find(tree({ denied: [pkg] }))).toEqual([
    { harness: 'codex', location: 'npm', version: 'unknown' },
  ]);
  expect(await find(tree({ denied: [`${MISE}/claude`], dirs: [`${MISE}/codex/0.162.1`] }))).toEqual(
    [
      { harness: 'claude-code', location: 'mise', version: 'unknown' },
      { harness: 'codex', location: 'mise', version: '0.162.1' },
    ],
  );
  expect(await find(tree({ denied: [`${HOME}/.local/share/claude/versions`] }))).toEqual([
    { harness: 'claude-code', location: 'native', version: 'unknown' },
  ]);
  expect(
    await find(
      tree({
        dirs: [`${MISE}/claude/ref-main`, '/home/linuxbrew/.linuxbrew/Cellar/codex/HEAD-1a2b3c4'],
      }),
    ),
  ).toEqual([
    { harness: 'claude-code', location: 'mise', version: 'unknown' },
    { harness: 'codex', location: 'homebrew', version: 'unknown' },
  ]);

  expect(await find(tree({ dirs: [`${MISE}/claude`] }))).toEqual([]);
  expect(
    await find(tree({ dirs: [`${MISE}/claude/backup`, `${MISE}/claude/2.1.296.old dir`] })),
  ).toEqual([]);
  expect(
    await find(
      tree({
        files: {
          [`${MISE}/claude/2.1.296`]: '',
          '/home/linuxbrew/.linuxbrew/Cellar/codex/0.5.0': '',
        },
      }),
    ),
  ).toEqual([]);
});

test('sorts versions numerically with stable ties, respects MISE_DATA_DIR/XDG_DATA_HOME, and enforces per-harness caps and version length', async () => {
  expect(
    (
      await find(
        tree({ dirs: [`${MISE}/claude/2.10.0`, `${MISE}/claude/2.9.0`, `${MISE}/claude/2.100.0`] }),
      )
    ).map((i) => i.version),
  ).toEqual(['2.9.0', '2.10.0', '2.100.0']);

  const forward = tree({ dirs: [`${MISE}/claude/1.1.0`, `${MISE}/claude/1.01.0`] });
  const backward = tree({ dirs: [`${MISE}/claude/1.01.0`, `${MISE}/claude/1.1.0`] });
  expect(await find(forward)).toEqual(await find(backward));

  // Env overrides (ignoring relative paths).
  const envTree = tree({
    dirs: [
      '/data/mise/installs/claude/2.1.296',
      '/xdg/mise/installs/codex/0.5.0',
      `${MISE}/claude/2.0.0`,
    ],
    files: { '/xdg/claude/versions/2.1.290': '' },
  });
  expect(await find(envTree, 'linux', { MISE_DATA_DIR: '/data/mise' })).toEqual([
    { harness: 'claude-code', location: 'mise', version: '2.1.296' },
  ]);
  expect(await find(envTree, 'linux', { XDG_DATA_HOME: '/xdg' })).toEqual([
    { harness: 'claude-code', location: 'native', version: '2.1.290' },
    { harness: 'codex', location: 'mise', version: '0.5.0' },
  ]);
  expect(await find(envTree, 'linux', { MISE_DATA_DIR: 'relative', XDG_DATA_HOME: '' })).toEqual([
    { harness: 'claude-code', location: 'mise', version: '2.0.0' },
  ]);

  // Caps: one Harness never crowds out another, keeps newest, drops unknown first.
  const crowded = [
    ...Array.from(
      { length: MAX_HARNESS_INSTALLS + 10 },
      (_, i) => `${MISE}/claude/1.0.${String(i)}`,
    ),
    `${MISE}/codex/0.5.0`,
  ];
  const foundCrowded = await find(tree({ dirs: crowded }));
  expect(foundCrowded.filter((i) => i.harness === 'codex')).toHaveLength(1);
  expect(foundCrowded.length).toBeLessThanOrEqual(MAX_HARNESS_INSTALLS);

  const manyClaude = Array.from(
    { length: MAX_HARNESS_INSTALLS / 2 + 5 },
    (_, i) => `${MISE}/claude/1.0.${String(i)}`,
  );
  const keptVersions = (await find(tree({ dirs: manyClaude }))).map((i) => i.version);
  expect(keptVersions).toHaveLength(MAX_HARNESS_INSTALLS / 2);
  expect(keptVersions).toContain(`1.0.${String(MAX_HARNESS_INSTALLS / 2 + 4)}`);
  expect(keptVersions).not.toContain('1.0.0');

  const withUnknown = [
    ...Array.from(
      { length: MAX_HARNESS_INSTALLS / 2 },
      (_, i) => `${MISE}/claude/1.0.${String(i)}`,
    ),
    `${MISE}/claude/ref-main`,
  ];
  const keptNoUnknown = (await find(tree({ dirs: withUnknown }))).map((i) => i.version);
  expect(keptNoUnknown).toHaveLength(MAX_HARNESS_INSTALLS / 2);
  expect(keptNoUnknown).toContain('1.0.0');
  expect(keptNoUnknown).not.toContain('unknown');

  // Overlong version dropped so section stays schema-valid.
  const long = `1.2.${'9'.repeat(70)}`;
  const installs = await find(
    tree({
      dirs: [`${MISE}/claude/${long}`],
      files: {
        '/usr/lib/node_modules/@openai/codex/package.json': JSON.stringify({ version: long }),
      },
    }),
  );
  expect(installs).toEqual([{ harness: 'codex', location: 'npm', version: 'unknown' }]);
  expect(HarnessesSectionSchema.safeParse({ installs }).success).toBe(true);
});

test('real fileReader handles directories, symlinks, absent paths, FIFOs, oversized package.json, and unreadable parents', async () => {
  await using dir = await tempStateDir();
  await mkdir(join(dir.path, 'versions'));
  await writeFile(join(dir.path, 'versions', '2.1.296'), 'binary');
  await symlink('2.1.296', join(dir.path, 'versions', 'current'));
  await mkdir(join(dir.path, 'versions', '2.0.0'));

  const entries = await fileReader.readDir(join(dir.path, 'versions'));
  expect(entries?.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual([
    { isDirectory: true, isSymlink: false, name: '2.0.0' },
    { isDirectory: false, isSymlink: false, name: '2.1.296' },
    { isDirectory: false, isSymlink: true, name: 'current' },
  ]);
  expect(await fileReader.readText(join(dir.path, 'versions', '2.1.296'))).toBe('binary');
  expect(await fileReader.readDir(join(dir.path, 'absent'))).toBeUndefined();
  expect(await fileReader.readText(join(dir.path, 'absent'))).toBeUndefined();

  // FIFO package.json (empty and populated) never hangs and is refused.
  const pkg = join(dir.path, '.npm-global/lib/node_modules/@openai/codex');
  await mkdir(pkg, { recursive: true });
  const fifo = join(pkg, 'package.json');
  expect(await Bun.spawn(['mkfifo', fifo]).exited).toBe(0);
  expect(
    await findHarnessInstalls({ env: {}, home: dir.path, platform: 'linux', reader: fileReader }),
  ).toEqual([{ harness: 'codex', location: 'npm', version: 'unknown' }]);

  const writer = await open(fifo, constants.O_RDWR);
  try {
    await writer.write('{"version":"0.5.0"}');
    expect(
      await findHarnessInstalls({ env: {}, home: dir.path, platform: 'linux', reader: fileReader }),
    ).toEqual([{ harness: 'codex', location: 'npm', version: 'unknown' }]);
  } finally {
    await writer.close();
  }

  // Oversized package.json reports unknown.
  await using dir2 = await tempStateDir();
  const pkg2 = join(dir2.path, '.npm-global/lib/node_modules/@openai/codex');
  await mkdir(pkg2, { recursive: true });
  await writeFile(join(pkg2, 'package.json'), `{"version":"0.5.0"}${' '.repeat(100_000)}`);
  expect(
    await findHarnessInstalls({ env: {}, home: dir2.path, platform: 'linux', reader: fileReader }),
  ).toEqual([{ harness: 'codex', location: 'npm', version: 'unknown' }]);

  // Unreadable parent (.linuxbrew) and unreadable npm scope (@openai) report nothing.
  await using dir3 = await tempStateDir();
  const brew = join(dir3.path, '.linuxbrew');
  const scope = join(dir3.path, '.npm-global/lib/node_modules/@openai');
  await mkdir(brew, { recursive: true });
  await mkdir(scope, { recursive: true });
  await chmod(brew, 0o000);
  await chmod(scope, 0o000);
  try {
    expect(
      await findHarnessInstalls({
        env: {},
        home: dir3.path,
        platform: 'linux',
        reader: fileReader,
      }),
    ).toEqual([]);
  } finally {
    await chmod(brew, 0o700);
    await chmod(scope, 0o700);
  }
});
