import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { repositoryOf } from './repository.ts';

let root: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'heimdall-repository-')));
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

const dir = async (...parts: string[]) => {
  const path = join(root, ...parts);
  await mkdir(path, { recursive: true });
  return path;
};

const inOuterRepository = async (name: string) => {
  await dir('outer', '.git');
  return dir('outer', name);
};

test('resolves standard repos, subdirectories, linked worktrees (abs/rel), bare repos, .bare folders, and submodules', async () => {
  const repo = await dir('project');
  await dir('project', '.git');
  expect(await repositoryOf(repo)).toBe(repo);
  expect(await repositoryOf(await dir('project', 'packages', 'app'))).toBe(repo);

  // Linked worktree (absolute and relative gitdir, CRLF/extra spaces, trailing lines).
  const gitdir = await dir('project', '.git', 'worktrees', 'feature');
  await writeFile(join(gitdir, 'commondir'), '../..\r\n');
  const linked = await dir('elsewhere', 'feature');
  await writeFile(join(linked, '.git'), `gitdir:   ${gitdir}  \r\nsomething else\n`);
  expect(await repositoryOf(linked)).toBe(repo);
  expect(await repositoryOf(await dir('elsewhere', 'feature', 'src'))).toBe(repo);

  const relLinked = await dir('project', '.worktrees', 'feature');
  await writeFile(join(relLinked, '.git'), 'gitdir: ../../.git/worktrees/feature');
  expect(await repositoryOf(relLinked)).toBe(repo);

  // Bare repo worktrees (with and without .git suffix).
  const bareGit = await dir('heimdall.git', 'worktrees', 'main');
  await writeFile(join(bareGit, 'commondir'), '../..');
  const bareTree = await dir('trees', 'main');
  await writeFile(join(bareTree, '.git'), `gitdir: ${bareGit}`);
  expect(await repositoryOf(bareTree)).toBe(join(root, 'heimdall'));

  const bareNoSuffix = await dir('store', 'worktrees', 'main');
  await writeFile(join(bareNoSuffix, 'commondir'), '../..');
  const bareTree2 = await dir('trees', 'main2');
  await writeFile(join(bareTree2, '.git'), `gitdir: ${bareNoSuffix}`);
  expect(await repositoryOf(bareTree2)).toBe(join(root, 'store'));

  // .bare project folder + worktrees share the folder.
  const dotBareProj = await dir('dotbare');
  await dir('dotbare', '.bare');
  await writeFile(join(dotBareProj, '.git'), 'gitdir: ./.bare\n');
  const dotBareWt = await dir('dotbare', '.bare', 'worktrees', 'main');
  await writeFile(join(dotBareWt, 'commondir'), '../..\n');
  const dotBareMain = await dir('dotbare', 'main');
  await writeFile(join(dotBareMain, '.git'), `gitdir: ${dotBareWt}\n`);
  expect(await repositoryOf(dotBareProj)).toBe(dotBareProj);
  expect(await repositoryOf(dotBareMain)).toBe(dotBareProj);
  expect(await repositoryOf(await dir('dotbare', 'main', 'src'))).toBe(dotBareProj);

  // Submodule is its own repo; worktree of separate git dir / submodule uses git dir.
  const outer = await dir('outer-sub');
  await dir('outer-sub', '.git', 'modules', 'inner');
  const inner = await dir('outer-sub', 'vendor', 'inner');
  await writeFile(join(inner, '.git'), 'gitdir: ../../.git/modules/inner\n');
  expect(await repositoryOf(inner)).toBe(inner);
  expect(await repositoryOf(outer)).toBe(outer);

  const subWtGit = await dir('outer-sub', '.git', 'modules', 'inner', 'worktrees', 'feat');
  await writeFile(join(subWtGit, 'commondir'), '../..\n');
  const subWt = await dir('trees', 'subfeat');
  await writeFile(join(subWt, '.git'), `gitdir: ${subWtGit}\n`);
  expect(await repositoryOf(subWt)).toBe(join(root, 'outer-sub', '.git', 'modules', 'inner'));

  const sepWork = await dir('sep-work');
  await dir('sep-store', 'work.git');
  await writeFile(join(sepWork, '.git'), `gitdir: ${join(root, 'sep-store', 'work.git')}\n`);
  const sepWtGit = await dir('sep-store', 'work.git', 'worktrees', 'feat');
  await writeFile(join(sepWtGit, 'commondir'), '../..\n');
  const sepWt = await dir('trees', 'sepfeat');
  await writeFile(join(sepWt, '.git'), `gitdir: ${sepWtGit}\n`);
  expect(await repositoryOf(sepWork)).toBe(sepWork);
  expect(await repositoryOf(sepWt)).toBe(join(root, 'sep-store', 'work'));
});

test('returns null outside repos, for null/missing/relative cwds, and never falls back past malformed .git pointers', async () => {
  expect(await repositoryOf(await dir('plain', 'folder'))).toBeNull();
  expect(await repositoryOf(null)).toBeNull();
  expect(await repositoryOf(join(root, 'gone'))).toBeNull();

  // Relative cwds always return null even inside a repo.
  const repo = await dir('rel-check');
  await dir('rel-check', '.git');
  const before = process.cwd();
  process.chdir(repo);
  try {
    expect(await repositoryOf('.')).toBeNull();
    expect(await repositoryOf('src')).toBeNull();
  } finally {
    process.chdir(before);
  }

  // Malformed .git / commondir files inside an outer repo return null instead of walking up.
  const odd = await inOuterRepository('odd');
  await writeFile(join(odd, '.git'), 'not a pointer');
  expect(await repositoryOf(odd)).toBeNull();

  const dangling = await inOuterRepository('dangling');
  await writeFile(join(dangling, '.git'), `gitdir: ${join(root, 'missing')}`);
  expect(await repositoryOf(dangling)).toBeNull();

  const empty = await inOuterRepository('empty');
  await writeFile(join(empty, '.git'), 'gitdir:   \n');
  expect(await repositoryOf(empty)).toBeNull();

  const emptyCommonGit = await dir('proj-ec', '.git', 'worktrees', 'feature');
  await writeFile(join(emptyCommonGit, 'commondir'), '');
  const emptyCommon = await inOuterRepository('empty-common');
  await writeFile(join(emptyCommon, '.git'), `gitdir: ${emptyCommonGit}\n`);
  expect(await repositoryOf(emptyCommon)).toBeNull();
});

test('refuses non-regular .git/commondir files (FIFOs, /dev/zero, symlink loops) and enforces 4 KiB pointer cap', async () => {
  const fifoFolder = await inOuterRepository('fifo');
  expect(await Bun.spawn(['mkfifo', join(fifoFolder, '.git')]).exited).toBe(0);
  expect(await repositoryOf(fifoFolder)).toBeNull();

  const devZeroGit = await dir('proj-dz', '.git', 'worktrees', 'feature');
  await symlink('/dev/zero', join(devZeroGit, 'commondir'));
  const devZeroLinked = await inOuterRepository('devzero');
  await writeFile(join(devZeroLinked, '.git'), `gitdir: ${devZeroGit}`);
  expect(await repositoryOf(devZeroLinked)).toBeNull();

  const loopedGit = await inOuterRepository('looped');
  await symlink(join(loopedGit, '.git'), join(loopedGit, '.git'));
  expect(await repositoryOf(loopedGit)).toBeNull();

  const loopedCommonGit = await dir('proj-lc', '.git', 'worktrees', 'feature');
  await symlink(join(loopedCommonGit, 'commondir'), join(loopedCommonGit, 'commondir'));
  const loopedCommon = await inOuterRepository('looped-common');
  await writeFile(join(loopedCommon, '.git'), `gitdir: ${loopedCommonGit}`);
  expect(await repositoryOf(loopedCommon)).toBeNull();

  // 4 KiB pointer boundary: 4096 bytes succeeds, 4097 bytes returns null.
  const repo = await dir('proj-4k');
  const gitdir = await dir('proj-4k', '.git', 'worktrees', 'feature');
  await writeFile(join(gitdir, 'commondir'), '../..');
  const makePadded = async (name: string, end: number) => {
    const linked = await dir('elsewhere', name);
    const padding = ' '.repeat(end - 'gitdir:'.length - Buffer.byteLength(gitdir));
    await writeFile(join(linked, '.git'), `gitdir:${padding}${gitdir}\n${'x'.repeat(8192)}`);
    return linked;
  };
  expect(await repositoryOf(await makePadded('fit', 4096))).toBe(repo);
  expect(await repositoryOf(await makePadded('over', 4097))).toBeNull();
}, 3000);
