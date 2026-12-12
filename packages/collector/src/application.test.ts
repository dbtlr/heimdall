import { expect, test } from 'bun:test';
import { appendFile, chmod, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { REPORT_SCHEMA_VERSION } from '@heimdall/schema';
import { assertAssembles } from '@loomcli/testing';

import packageJson from '../package.json' with { type: 'json' };
import { app } from './application.ts';
import { givenIdentity, invoke, TOKEN } from './testing/cli.ts';
import { fakeHub } from './testing/fake-hub.ts';
import { tempStateDir } from './testing/fixtures.ts';

const startAndStop = (argv: string[], env: Record<string, string> = {}) => invoke(argv, { env });
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /u;

const homeWithConfig = async ({
  extra = [],
  paired = true,
}: { extra?: string[]; paired?: boolean } = {}) => {
  const home = await tempStateDir();
  const stateDir = join(home.path, 'state');
  await mkdir(join(home.path, '.config', 'heimdall'), { recursive: true });
  await writeFile(
    join(home.path, '.config', 'heimdall', 'collector.toml'),
    ['hub = "http://heimdall.example:8080/"', `stateDir = "${stateDir}"`, ...extra].join('\n'),
  );
  if (paired) {
    await givenIdentity(stateDir, { hub: 'http://heimdall.example:8080' });
  }
  return home;
};

const configWith = async (dir: string, extra: string[]) => {
  const stateDir = join(dir, 'state');
  await givenIdentity(stateDir, { hub: 'http://heimdall.example:8080', system: 'server-1' });
  const configFile = join(dir, 'collector.toml');
  await writeFile(
    configFile,
    ['hub = "http://heimdall.example:8080/"', `stateDir = "${stateDir}"`, ...extra].join('\n'),
  );
  return { configFile, stateDir };
};

test('the application assembles, prints --version, and rejects bare invocations', async () => {
  assertAssembles(app);

  const ver = await invoke(['--version']);
  expect(ver.stdout).toBe(
    `heimdall-collector v${packageJson.version} (Report schema v${REPORT_SCHEMA_VERSION})\n`,
  );
  expect(ver.stderr).toBe('');
  expect(ver.code).toBe(0);

  const bare = await invoke([]);
  expect(bare.stdout).toBe('');
  expect(bare.stderr).toContain('run');
  expect(bare.stderr).toContain('heimdall-collector --help');
  expect(bare.code).toBe(2);
});

test('run loads config via --config, ~/.config/heimdall/, env overrides, and logs timestamped lines without leaking token', async () => {
  await using dir = await tempStateDir();
  const stateDir = join(dir.path, 'state');
  await givenIdentity(stateDir, { hub: 'http://heimdall.example:8080', system: 'server-1' });
  const configFile = join(dir.path, 'collector.toml');
  await writeFile(
    configFile,
    ['hub = "http://heimdall.example:8080/"', `stateDir = "${stateDir}"`].join('\n'),
  );

  const explicit = await startAndStop(['run', '--config', configFile]);
  expect(explicit.stdout).toContain(
    'Sampling server-1 every 15 seconds for http://heimdall.example:8080/',
  );
  expect(explicit.stdout).toContain(
    'Transcript capture is off; collector.toml lists no sessions.sources.',
  );
  expect(explicit.stdout).not.toContain(TOKEN);
  expect(explicit.stderr).not.toContain(TOKEN);
  expect(await Bun.file(join(stateDir, 'queue.sqlite')).exists()).toBe(true);
  expect(explicit.code).toBe(130);
  for (const line of explicit.stdout.trimEnd().split('\n')) {
    expect(line).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \S/u);
  }

  // Lookup under ~/.config/heimdall/ from another cwd, plus sessions.sources.
  await using home = await homeWithConfig({ extra: ['[[sessions.sources]]', 'harness = "codex"'] });
  const elsewhere = join(home.path, 'elsewhere');
  await mkdir(elsewhere, { recursive: true });
  const fromHome = await invoke(['run'], { cwd: elsewhere, env: { HOME: home.path } });
  expect(fromHome.stdout).toContain(
    'Sampling server-1 every 15 seconds for http://heimdall.example:8080/',
  );
  expect(fromHome.stdout).toContain('Capturing transcripts from codex (');
  expect(fromHome.code).toBe(130);

  // Environment overrides config file, while HEIMDALL_SYSTEM/HEIMDALL_TOKEN are ignored.
  await using envDir = await tempStateDir();
  await givenIdentity(join(envDir.path, 'b'), { hub: 'http://b.example', system: 'server-1' });
  const jsonCfg = join(envDir.path, 'collector.json');
  await writeFile(
    jsonCfg,
    JSON.stringify({ hub: 'http://a.example/', stateDir: join(envDir.path, 'a') }),
  );
  const envRun = await startAndStop(['run', '--config', jsonCfg], {
    HEIMDALL_HUB: 'http://b.example/',
    HEIMDALL_STATE_DIR: join(envDir.path, 'b'),
    HEIMDALL_SYSTEM: 'server-8',
    HEIMDALL_TOKEN: 's3cret',
  });
  expect(envRun.stdout).toContain(`for http://b.example/; queue in ${join(envDir.path, 'b')}.`);
  expect(envRun.stdout).toContain('Sampling server-1 every');
  expect(envRun.code).toBe(130);
});

test('run reads sleeps setting, tolerates unreadable records.sqlite, and rotates old logs on startup', async () => {
  await using dir = await tempStateDir();
  const { configFile: sleepsCfg, stateDir } = await configWith(dir.path, ['sleeps = true']);
  await writeFile(join(stateDir, 'records.sqlite'), 'this is not a database');
  const sleeping = await startAndStop(['run', '--config', sleepsCfg]);
  expect(sleeping.stdout).toContain(
    'This System sleeps; the Hub raises stale System after 7 days without hearing from it.',
  );
  expect(sleeping.code).toBe(130);

  await using home = await homeWithConfig();
  const logDir = join(home.path, '.local', 'state', 'heimdall');
  await mkdir(logDir, { recursive: true });
  const old = '› Ignored sleeps in collector.toml\n2020-01-01T00:00:00.000Z Sampling server-1.\n';
  await writeFile(join(logDir, 'collector.log'), old);
  const awake = await invoke(['run'], { cwd: home.path, env: { HOME: home.path } });
  expect(awake.stdout).toContain(
    'This System is always on; the Hub raises stale System after 10 minutes without hearing from it.',
  );
  expect(await readFile(join(logDir, 'collector.log.1'), 'utf8')).toBe(old);
  expect(await readFile(join(logDir, 'collector.log'), 'utf8')).toBe('');
  expect(awake.code).toBe(130);
});

test('run captures configured transcript sources and refuses duplicate names, symlink collisions, or bad updates sections', async () => {
  await using dir = await tempStateDir();
  const claude = join(dir.path, 'claude');
  const { configFile, stateDir } = await configWith(dir.path, [
    '[[sessions.sources]]',
    'harness = "claude-code"',
    `dir = "${claude}"`,
    '[[sessions.sources]]',
    'harness = "codex"',
  ]);
  const ok = await startAndStop(['run', '--config', configFile]);
  expect(ok.stdout).toContain(`Capturing transcripts from claude-code (${claude}), codex (`);
  expect(await Bun.file(join(stateDir, 'spool.sqlite')).exists()).toBe(true);
  expect(ok.code).toBe(130);

  // Duplicate source names refused (both via --config and home lookup).
  const dup = await configWith(dir.path, [
    '[[sessions.sources]]',
    'harness = "claude-code"',
    '[[sessions.sources]]',
    'harness = "claude-code"',
    `dir = "${join(dir.path, 'work')}"`,
  ]);
  const dupRes = await startAndStop(['run', '--config', dup.configFile]);
  expect(dupRes.stdout).not.toContain('Sampling');
  expect(dupRes.stderr.trim()).toMatch(ISO_TIME);
  expect(dupRes.stderr).toContain('collector.toml is not valid: ');
  expect(dupRes.stderr).toContain('"claude-code"');
  expect(dupRes.code).toBe(1);

  // Symlinked source directories refused.
  const link = join(dir.path, 'link');
  await mkdir(claude);
  await symlink(claude, link);
  const sym = await configWith(dir.path, [
    '[[sessions.sources]]',
    'harness = "claude-code"',
    `dir = "${claude}"`,
    '[[sessions.sources]]',
    'harness = "codex"',
    `dir = "${link}"`,
  ]);
  const symRes = await startAndStop(['run', '--config', sym.configFile]);
  expect(symRes.stdout).not.toContain('Sampling');
  expect(symRes.stderr).toContain('read one directory');
  expect(symRes.code).toBe(1);

  // Invalid updates section in home collector.toml refused.
  await using badHome = await homeWithConfig({ extra: ['[updates]', 'intervalHours = 0'] });
  const badUp = await invoke(['run'], { env: { HOME: badHome.path } });
  expect(badUp.stdout).not.toContain('Sampling');
  expect(badUp.stderr).toContain('collector.toml is not valid: updates.intervalHours');
  expect(badUp.code).toBe(1);
});

test('run exits 2 on invalid config keys, types, Hub URLs, missing --hub, or removed token/system options without echoing secrets', async () => {
  await using dir = await tempStateDir();
  await givenIdentity(dir.path, { system: 'server-1' });
  await Promise.all(
    (
      [
        ['hubb = "http://heimdall.example:8080/"', 'hubb'],
        ['hub = "ftp://heimdall.example/"', 'Option "--hub"'],
        ['hub = "http://h.example/"\nsleeps = "sometimes"', 'sleeps'],
        [`hub = "http://h.example/"\ntoken = "s3cret"\nstateDir = "${dir.path}"`, 'token'],
        [`hub = "http://h.example/"\nsystem = "s3cret"\nstateDir = "${dir.path}"`, 'system'],
      ] as const
    ).map(async ([content, expected], index) => {
      const cfg = join(dir.path, `collector-${index}.toml`);
      await writeFile(cfg, content);
      const res = await startAndStop(['run', '--config', cfg]);
      expect(res.code).toBe(2);
      expect(res.stderr).toContain(expected);
      expect(res.stderr).not.toContain('s3cret');
    }),
  );

  const noHub = await startAndStop(['run', '--state-dir', dir.path]);
  expect(noHub.code).toBe(2);
  expect(noHub.stderr).toContain('--hub');

  const badHub = await startAndStop(['run', '--hub', 'ftp://h.example/', '--state-dir', dir.path]);
  expect(badHub.code).toBe(2);

  const oldFlag = await startAndStop([
    'run',
    '--hub',
    'http://h.example/',
    '--state-dir',
    dir.path,
    '--token',
    's3cret',
  ]);
  expect(oldFlag.code).toBe(2);
  expect(oldFlag.stderr).toContain('--token');
  expect(oldFlag.stderr).not.toContain('s3cret');
});

test('run refuses unpaired or malformed identity files without leaking tokens, and warns once on loose permissions', async () => {
  await using dir = await tempStateDir();

  const unpaired = await startAndStop([
    'run',
    '--hub',
    'http://h.example/',
    '--state-dir',
    dir.path,
  ]);
  expect(unpaired.code).toBe(1);
  expect(unpaired.stdout).not.toContain('Sampling');
  expect(unpaired.stderr.trim()).toMatch(ISO_TIME);
  expect(unpaired.stderr.trim()).toEndWith(
    'This System is not paired; run heimdall-collector pair <code>.',
  );
  expect(await Bun.file(join(dir.path, 'queue.sqlite')).exists()).toBe(false);

  await Promise.all(
    [
      `{"hub": "http://h.example", "system": "server-1", "token": "${TOKEN}"`,
      JSON.stringify({ hub: 'http://h.example', system: 'server-1' }),
      JSON.stringify({ system: 'server-1', token: TOKEN }),
      JSON.stringify({ hub: 'http://h.example/api', system: 'server-1', token: TOKEN }),
      JSON.stringify({ hub: 'http://h.example', system: 'Server_1', token: TOKEN }),
    ].map(async (content) => {
      await using badDir = await tempStateDir();
      await writeFile(join(badDir.path, 'identity.json'), content, { mode: 0o600 });
      const res = await startAndStop([
        'run',
        '--hub',
        'http://h.example/',
        '--state-dir',
        badDir.path,
      ]);
      expect(res.code).toBe(1);
      expect(res.stdout).not.toContain('Sampling');
      expect(res.stderr).toMatch(ISO_TIME);
      expect(res.stderr).toContain('not paired');
      expect(res.stderr).toContain(join(badDir.path, 'identity.json'));
      expect(res.stderr).not.toContain(TOKEN.slice(0, 8));
    }),
  );

  // Loose permissions warn once and still run.
  const identityPath = await givenIdentity(dir.path, { mode: 0o644 });
  await chmod(dir.path, 0o777);
  const exposed = await startAndStop([
    'run',
    '--hub',
    'http://h.example/',
    '--state-dir',
    dir.path,
  ]);
  const warnings = exposed.stdout.split('\n').filter((line) => line.includes('warning:'));
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toMatch(ISO_TIME);
  expect(warnings[0]).toContain(`${identityPath} has mode 0644`);
  expect(warnings[0]).toContain(`chmod 600 ${identityPath}`);
  expect(warnings[0]).toContain(`chmod go-w ${dir.path}`);
  expect(exposed.stdout).toContain('Sampling server-1');
  expect(exposed.code).toBe(130);
});

test('run refuses Hub origin mismatches without contacting Hub, and accepts same-origin path differences', async () => {
  await using dir = await tempStateDir();
  await using hub = fakeHub(() => new Response(null, { status: 200 }));
  const { port } = new URL(hub.url);
  const origin = `https://127.0.0.1:${port}`;
  await givenIdentity(dir.path, { hub: origin });

  const mismatch = await startAndStop(['run', '--hub', `${hub.url}/`, '--state-dir', dir.path]);
  expect(mismatch.code).toBe(1);
  expect(mismatch.stdout).not.toContain('Sampling');
  expect(mismatch.stderr.trim()).toMatch(ISO_TIME);
  expect(mismatch.stderr.trim()).toEndWith(
    `This System was paired with ${origin}, but collector.toml names ${hub.url}; pair again with the new Hub (heimdall-collector pair <code>).`,
  );
  expect(hub.requests).toEqual([]);
  expect(await Bun.file(join(dir.path, 'queue.sqlite')).exists()).toBe(false);

  await givenIdentity(dir.path, { hub: 'http://h.example:8080' });
  const sameOrigin = await startAndStop([
    'run',
    '--hub',
    'http://H.example:8080/heimdall/api',
    '--state-dir',
    dir.path,
  ]);
  expect(sameOrigin.stdout).toContain('Sampling server-1');
  expect(sameOrigin.code).toBe(130);
});

test('service commands refuse source uninstall, report paired/unpaired/mismatched status, honor -v, and exit 2 on invalid config', async () => {
  const uninst = await invoke(['service', 'uninstall']);
  expect(uninst.code).toBe(1);
  expect(uninst.stderr).toContain('not a compiled binary');

  await using pairedHome = await homeWithConfig();
  const st = await invoke(['service', 'status', '-v'], {
    cwd: pairedHome.path,
    env: { HOME: pairedHome.path },
  });
  expect(st.code).toBe(0);
  expect(st.stdout).toStartWith('com.dbtlr.heimdall.collector: ');
  expect(st.stdout).toContain('  system   server-1 (paired with http://heimdall.example:8080)\n');
  expect(st.stdout).toContain('  queue    no queue yet; run has not started\n');
  expect(st.stdout).not.toContain(TOKEN);
  expect(st.stderr).toMatch(/› Read configuration from \S*collector\.toml\./u);

  // Unknown key, bad Hub URL, invalid TOML all exit 2 with no stdout.
  await appendFile(
    join(pairedHome.path, '.config', 'heimdall', 'collector.toml'),
    '\nstate_dir = "/srv"\n',
  );
  const badKey = await invoke(['service', 'status'], {
    cwd: pairedHome.path,
    env: { HOME: pairedHome.path },
  });
  expect(badKey.code).toBe(2);
  expect(badKey.stderr).toContain('state_dir');
  expect(badKey.stdout).toBe('');

  await Promise.all(
    (
      [
        ['hub = "ftp://h/"', 'hub'],
        ['hub = ', 'line 1'],
      ] as const
    ).map(async ([line, named]) => {
      await using badHome = await homeWithConfig();
      await writeFile(join(badHome.path, '.config', 'heimdall', 'collector.toml'), line);
      const res = await invoke(['service', 'status'], {
        cwd: badHome.path,
        env: { HOME: badHome.path },
      });
      expect(res.code).toBe(2);
      expect(res.stderr).toContain(named);
      expect(res.stdout).toBe('');
    }),
  );

  // Unpaired and Hub-mismatched status exit 0.
  await using unpairedHome = await homeWithConfig({ paired: false });
  const unpSt = await invoke(['service', 'status'], {
    cwd: unpairedHome.path,
    env: { HOME: unpairedHome.path },
  });
  expect(unpSt.code).toBe(0);
  expect(unpSt.stdout).toContain('  system   not paired; run heimdall-collector pair <code>\n');

  await givenIdentity(join(unpairedHome.path, 'state'), { hub: 'http://old.example' });
  const misSt = await invoke(['service', 'status'], {
    cwd: unpairedHome.path,
    env: { HOME: unpairedHome.path },
  });
  expect(misSt.code).toBe(0);
  expect(misSt.stdout).toContain(
    '  system   server-1, paired with http://old.example but configured for http://heimdall.example:8080; pair again\n',
  );
  expect(misSt.stdout).not.toContain(TOKEN);
});
