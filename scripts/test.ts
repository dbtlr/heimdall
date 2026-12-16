// Runs the workspace test suite in four parallel shards against one shared
// PostgreSQL server, keeping packages/dashboard/lint-fixtures out of bun test
// discovery. Any CLI arguments forward straight to `bun test`.
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { stopTestServer, testServerUrl } from '../packages/hub/src/testing/postgres.ts';

const TEST_FILE = /(?:[._]test|[._]spec)\.tsx?$/u;
const ROOT = join(import.meta.dir, '..');

type Shard = { name: string; targets: string[] };

type Counts = {
  expects: number;
  fail: number;
  files: number;
  pass: number;
  skip: number;
};

const exists = async (path: string) => {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
};

const testFilesUnder = async (dir: string) => {
  const entries = await readdir(join(ROOT, dir), { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && TEST_FILE.test(entry.name))
    .map((entry) => join(dir, entry.parentPath.slice(join(ROOT, dir).length), entry.name))
    .toSorted();
};

const packageTargets = async (pkg: string) => {
  const candidates = [join('packages', pkg, 'src'), join('packages', pkg, 'scripts')];
  const present = await Promise.all(
    candidates.map(async (dir) => ((await exists(join(ROOT, dir))) ? dir : undefined)),
  );
  return present.filter((dir): dir is string => dir !== undefined);
};

const buildShards = async (): Promise<Shard[]> => {
  const packages = (await readdir(join(ROOT, 'packages'), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();

  const hubFiles = await testFilesUnder('packages/hub/src');
  const hubOdd: string[] = [];
  const hubEven: string[] = [];
  for (const [index, file] of hubFiles.entries()) {
    (index % 2 === 0 ? hubEven : hubOdd).push(file);
  }

  const dashboardTargets = await packageTargets('dashboard');
  const otherTargets = (
    await Promise.all(
      packages
        .filter((pkg) => pkg !== 'hub' && pkg !== 'dashboard')
        .map((pkg) => packageTargets(pkg)),
    )
  ).flat();

  return [
    { name: 'hub-1', targets: hubEven },
    { name: 'hub-2', targets: hubOdd },
    { name: 'dashboard', targets: dashboardTargets },
    { name: 'packages', targets: otherTargets },
  ].filter((shard) => shard.targets.length > 0);
};

const parseCounts = (output: string): Counts => {
  const match = (pattern: RegExp) => Number(pattern.exec(output)?.[1] ?? 0);
  return {
    expects: match(/^\s*(\d+)\s+expect\(\)\s+calls$/mu),
    fail: match(/^\s*(\d+)\s+fail$/mu),
    files: match(/Ran\s+\d+\s+tests\s+across\s+(\d+)\s+files\./u),
    pass: match(/^\s*(\d+)\s+pass$/mu),
    skip: match(/^\s*(\d+)\s+skip$/mu),
  };
};

const runShard = async (shard: Shard, env: Record<string, string | undefined>) => {
  const started = performance.now();
  const child = Bun.spawn([process.execPath, 'test', ...shard.targets], {
    cwd: ROOT,
    env,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const output = `${stdout}${stderr}`;
  return {
    code,
    counts: parseCounts(output),
    elapsedMs: performance.now() - started,
    name: shard.name,
    output,
  };
};

const forwardArgs = process.argv.slice(2);
if (forwardArgs.length > 0) {
  const child = Bun.spawn([process.execPath, 'test', ...forwardArgs], {
    cwd: ROOT,
    stderr: 'inherit',
    stdin: 'inherit',
    stdout: 'inherit',
  });
  process.exit(await child.exited);
}

const ownServer = (process.env.HEIMDALL_TEST_DATABASE_URL ?? '') === '';
const started = performance.now();
let serverUrl = process.env.HEIMDALL_TEST_DATABASE_URL;

const cleanup = async () => {
  if (!ownServer) {
    return;
  }
  try {
    await stopTestServer();
  } catch {
    // Best-effort cleanup on shutdown; the orphan sweep handles any survivor.
  }
};

const onSignal = (signal: NodeJS.Signals) => {
  void (async () => {
    try {
      await cleanup();
    } finally {
      process.exit(signal === 'SIGINT' ? 130 : 143);
    }
  })();
};
process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);

try {
  if (ownServer) {
    serverUrl = (await testServerUrl()).href;
  }
  const shards = await buildShards();
  const env = { ...process.env, HEIMDALL_TEST_DATABASE_URL: serverUrl };
  const results = await Promise.all(shards.map((shard) => runShard(shard, env)));

  const totals: Counts = { expects: 0, fail: 0, files: 0, pass: 0, skip: 0 };
  let failed = false;
  for (const result of results) {
    totals.pass += result.counts.pass;
    totals.skip += result.counts.skip;
    totals.fail += result.counts.fail;
    totals.expects += result.counts.expects;
    totals.files += result.counts.files;
    const status = result.code === 0 ? 'pass' : 'FAIL';
    const seconds = (result.elapsedMs / 1000).toFixed(2);
    console.log(
      `[${status}] ${result.name.padEnd(9)} ${seconds.padStart(6)}s  ${String(result.counts.pass)} pass, ${String(result.counts.skip)} skip, ${String(result.counts.fail)} fail (${String(result.counts.files)} files)`,
    );
    if (result.code !== 0) {
      failed = true;
      console.error(`\n--- ${result.name} output ---\n${result.output}`);
    }
  }

  const totalSeconds = ((performance.now() - started) / 1000).toFixed(2);
  console.log(
    `\nTotal: ${String(totals.pass)} pass, ${String(totals.skip)} skip, ${String(totals.fail)} fail, ${String(totals.expects)} expect() calls across ${String(totals.files)} files [${totalSeconds}s]`,
  );
  if (failed) {
    process.exitCode = 1;
  }
} finally {
  process.off('SIGINT', onSignal);
  process.off('SIGTERM', onSignal);
  await cleanup();
}
