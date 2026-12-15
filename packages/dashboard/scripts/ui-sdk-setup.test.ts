import { afterEach, describe, expect, test } from 'bun:test';
import {
  appendFile,
  cp,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checkUiSdkSetup } from './ui-sdk-setup.ts';
import type { SetupPaths } from './ui-sdk-setup.ts';

const dashboard = join(import.meta.dir, '..');
const repo = join(dashboard, '../..');
const installed = {
  '@ui-sdk/core': await realpath(join(dashboard, 'node_modules/@ui-sdk/core')),
  '@ui-sdk/react': await realpath(join(dashboard, 'node_modules/@ui-sdk/react')),
};

// The files the check reads, copied out of the checkout so a test can break
// one. The installed packages stay where they are.
const COPIED = [
  'bun.lock',
  'CLAUDE.md',
  'skills',
  '.agents/skills/ui-sdk',
  '.claude/skills/ui-sdk',
  'packages/dashboard/package.json',
  'packages/dashboard/AGENTS.md',
  'packages/dashboard/CLAUDE.md',
];
const copies: string[] = [];

const copyCheckout = async (): Promise<SetupPaths> => {
  const root = await mkdtemp(join(tmpdir(), 'ui-sdk-setup-'));
  copies.push(root);
  await Promise.all(
    COPIED.map(async (path) =>
      cp(join(repo, path), join(root, path), { recursive: true, verbatimSymlinks: true }),
    ),
  );
  return { dashboard: join(root, 'packages/dashboard'), installed, repo: root };
};

afterEach(async () => {
  await Promise.all(copies.splice(0).map(async (root) => rm(root, { recursive: true })));
});

describe('the UI SDK setup', () => {
  test('this checkout has none of the problems', async () => {
    expect(await checkUiSdkSetup({ dashboard, installed, repo })).toEqual([]);
  });

  test('a changed, missing or extra skill file fails', async () => {
    const copy = await copyCheckout();
    const references = join(copy.repo, 'skills/ui-sdk/references');
    await appendFile(join(references, 'testing.md'), '\nA local edit.\n');
    await unlink(join(references, 'patterns.md'));
    await writeFile(join(references, 'extra.md'), '# Extra\n');
    expect(await checkUiSdkSetup(copy)).toEqual([
      'skills/ui-sdk/references/patterns.md is missing',
      'skills/ui-sdk/references/extra.md is not in the installed skill',
      'skills/ui-sdk/references/testing.md differs from the installed skill',
    ]);
  });

  test('a missing license fails', async () => {
    const copy = await copyCheckout();
    await unlink(join(copy.repo, 'skills/ui-sdk.LICENSE'));
    expect(await checkUiSdkSetup(copy)).toEqual([
      'skills/ui-sdk.LICENSE is not the installed package license',
    ]);
  });

  test('a broken or missing discovery link fails', async () => {
    const copy = await copyCheckout();
    await unlink(join(copy.repo, '.claude/skills/ui-sdk'));
    await symlink('../skills/ui-sdk', join(copy.repo, '.claude/skills/ui-sdk'));
    await unlink(join(copy.repo, 'packages/dashboard/CLAUDE.md'));
    expect(await checkUiSdkSetup(copy)).toEqual([
      '.claude/skills/ui-sdk links to ../skills/ui-sdk, not ../../skills/ui-sdk',
      'packages/dashboard/CLAUDE.md links to undefined, not AGENTS.md',
    ]);
  });

  test('a guide without an instruction, or a root without the pointer, fails', async () => {
    const copy = await copyCheckout();
    const guide = join(copy.dashboard, 'AGENTS.md');
    await writeFile(
      guide,
      (await readFile(guide, 'utf8')).replace('Do not expose a runtime bridge.', ''),
    );
    const root = join(copy.repo, 'CLAUDE.md');
    await writeFile(
      root,
      (await readFile(root, 'utf8')).replaceAll('(packages/dashboard/AGENTS.md)', '(elsewhere)'),
    );
    expect(await checkUiSdkSetup(copy)).toEqual([
      'packages/dashboard/AGENTS.md does not say "Do not expose a runtime bridge."',
      'CLAUDE.md does not link to packages/dashboard/AGENTS.md',
    ]);
  });

  test('a loose or mismatched pin fails', async () => {
    const copy = await copyCheckout();
    const manifest = join(copy.dashboard, 'package.json');
    const text = await readFile(manifest, 'utf8');
    await writeFile(
      manifest,
      text.replace(/"@ui-sdk\/react": "[^"]+"/u, '"@ui-sdk/react": "^0.1.0-beta.24"'),
    );
    const problems = await checkUiSdkSetup(copy);
    expect(problems).toContain('@ui-sdk/react is pinned as ^0.1.0-beta.24, not an exact version');
    expect(
      problems.some((line) => line.startsWith('@ui-sdk/core 0.1.0-beta.25 and @ui-sdk/react')),
    ).toBe(true);
    expect(problems).toContain(
      '@ui-sdk/react 0.1.0-beta.25 is installed, but the pin is ^0.1.0-beta.24',
    );
  });
});
