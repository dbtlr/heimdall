// Lints the fixtures under lint-fixtures/, which mirror the dashboard's own
// paths, with the repository's lint configuration. Each file outside the
// primitives that imports UI SDK, and each primitive that imports a root,
// internal, compiled or installed path or the runtime agent bridge, must fail.
import { expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';

const repo = join(import.meta.dir, '../../..');
const fixtures = join(import.meta.dir, '../lint-fixtures');
const ALLOWED = ['src/components/ui/allowed-agent.test.tsx', 'src/components/ui/allowed-entry.tsx'];

type Diagnostic = { code: string; filename: string };

test('UI SDK imports outside the primitives, or past their entries, fail lint', async () => {
  const files = (await readdir(fixtures, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(fixtures, join(entry.parentPath, entry.name)))
    .toSorted();
  const lint = Bun.spawn(
    [join(repo, 'node_modules/.bin/vp'), 'lint', 'packages/dashboard/lint-fixtures', '-f', 'json'],
    { cwd: repo, env: { ...process.env, HEIMDALL_LINT_FIXTURES: '1' }, stderr: 'pipe' },
  );
  const report = JSON.parse(await new Response(lint.stdout).text()) as {
    diagnostics: Diagnostic[];
    number_of_files: number;
  };
  await lint.exited;
  expect(report.number_of_files).toBe(files.length);
  const restricted = new Set(
    report.diagnostics
      .filter((diagnostic) => diagnostic.code === 'eslint(no-restricted-imports)')
      .map((diagnostic) => relative('packages/dashboard/lint-fixtures', diagnostic.filename)),
  );
  expect(files.filter((file) => !restricted.has(file))).toEqual(ALLOWED);
  expect(restricted.size).toBe(files.length - ALLOWED.length);
}, 120_000);
