import { expect, test } from 'bun:test';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { Application } from '@loomcli/core';
import { configuration } from '@loomcli/plugins/config';
import { toml } from '@loomcli/plugins/config/toml';
import { mockProcess } from '@loomcli/testing';
import { z } from 'zod';

import { serviceCommand } from './command.ts';
import type { ServiceEnvironment, ServiceSpec } from './command.ts';
import type { HttpTarget } from './http-get.ts';
import { platformSupervisor } from './platform.ts';
import { fakeLaunchd, fakeSupervisor, tempHome } from './testing.ts';

const HUB: ServiceSpec = { binary: 'hub', version: '0.2.0' };
const DASHBOARD: ServiceSpec = { binary: 'dashboard', version: '0.2.0' };
const EXECUTABLE = '/opt/heimdall/bin/heimdall-hub';

const SPOOL_NOW = Date.UTC(2026, 9, 9, 12);
const waiting: string[] = [];
const COLLECTOR: ServiceSpec = {
  binary: 'collector',
  defaultStateDir: ({ home }) => join(home, 'default-state'),
  pairedSystem: (stateDir) =>
    Promise.resolve(
      stateDir.endsWith('empty')
        ? undefined
        : { hub: 'http://hub.example:8080', system: 'laptop-1' },
    ),
  queueDepth: (stateDir) => {
    waiting.push(stateDir);
    return Promise.resolve(stateDir.endsWith('empty') ? undefined : 12);
  },
  spool: (stateDir) =>
    Promise.resolve(
      stateDir.endsWith('empty') ? undefined : { bytes: 2048, oldestAt: SPOOL_NOW - 3 * 3_600_000 },
    ),
  version: '0.2.0',
};

type Fake = ReturnType<typeof fakeSupervisor>;

const invoke = async (
  spec: ServiceSpec,
  argv: string[],
  {
    env = {},
    environment = {},
    fake = fakeSupervisor(),
    home,
  }: {
    env?: Record<string, string>;
    environment?: Partial<ServiceEnvironment>;
    fake?: Fake;
    home: string;
  },
) => {
  const app = new Application(`heimdall-${spec.binary}`, {
    description: `The ${spec.binary} service command under test.`,
    plugins: [
      configuration({
        file: `.config/heimdall/${spec.binary}.{toml,json}`,
        formats: [toml],
        schema: z.object({
          host: z.string().optional(),
          hub: z.string().optional(),
          port: z.union([z.string(), z.number()]).optional(),
          stateDir: z.string().optional(),
        }),
        strict: true,
      }).plugin,
    ],
  }).command(
    serviceCommand(spec, {
      compiled: () => true,
      executable: EXECUTABLE,
      httpGet: () =>
        Promise.resolve({ kind: 'failed', message: 'no Hub in this test', reason: 'refused' }),
      now: () => SPOOL_NOW,
      platform: 'linux',
      supervisor: () => fake.supervisor,
      ...environment,
    }),
  );
  const mock = mockProcess({ argv, cwd: home, env: { HOME: home, ...env } });
  const code = await app.run({ process: mock });
  return { calls: fake.calls, code, stderr: mock.stderr.text, stdout: mock.stdout.text };
};

const healthy = (version: string, seen: string[] = []) => ({
  httpGet: (target: HttpTarget) => {
    if ('host' in target) {
      const host = target.host.includes(':') ? `[${target.host}]` : target.host;
      seen.push(`http://${host}:${String(target.port)}${target.path}`);
    }
    return Promise.resolve({
      body: JSON.stringify({ database: 'ok', version }),
      kind: 'response',
      status: 200,
      truncated: false,
    } as const);
  },
});

const hubConfig = async (home: string, lines: string[]) => {
  await mkdir(join(home, '.config', 'heimdall'), { recursive: true });
  await writeFile(join(home, '.config', 'heimdall', 'hub.toml'), lines.join('\n'));
};

test('install and uninstall refuse uncompiled binaries before checking platform', async () => {
  await using home = await tempHome();

  const install = await invoke(HUB, ['service', 'install', '--port', '9090'], {
    environment: { compiled: () => false },
    home: home.path,
  });
  expect(install.code).toBe(1);
  expect(install.stderr).toContain('not a compiled binary');
  expect(install.calls).toEqual([]);
  expect(await Bun.file(join(home.path, '.config', 'heimdall', 'hub.toml')).exists()).toBe(false);
  expect(await Bun.file(join(home.path, '.local')).exists()).toBe(false);

  const uninstall = await invoke(HUB, ['service', 'uninstall'], {
    environment: { compiled: () => false },
    fake: fakeSupervisor({ installed: true }),
    home: home.path,
  });
  expect(uninstall.code).toBe(1);
  expect(uninstall.stderr).toContain('not a compiled binary');
  expect(uninstall.calls).toEqual([]);

  const win = await invoke(HUB, ['service', 'install'], {
    environment: { compiled: () => false, platform: 'win32' },
    home: home.path,
  });
  expect(win.code).toBe(1);
  expect(win.stderr).toContain('not a compiled binary');
});

test('install creates log dir, installs Hub/Collector units, and restarts when unchanged', async () => {
  await using home = await tempHome();
  const fake = fakeSupervisor();

  const first = await invoke(HUB, ['service', 'install'], { fake, home: home.path });
  expect(first.code).toBe(0);
  expect((await stat(join(home.path, '.local', 'state', 'heimdall'))).isDirectory()).toBe(true);
  expect(fake.calls).toEqual(['install']);
  expect(fake.state.definition).toEqual({
    arguments: ['serve', '-v'],
    description: 'Heimdall Hub (com.dbtlr.heimdall.hub)',
    executable: EXECUTABLE,
    label: 'com.dbtlr.heimdall.hub',
    log: join(home.path, '.local', 'state', 'heimdall', 'hub.log'),
    workingDirectory: home.path,
  });
  expect(first.stdout).toContain('Restarted com.dbtlr.heimdall.hub');
  expect(await Bun.file(join(home.path, '.config', 'heimdall', 'hub.toml')).exists()).toBe(false);

  const second = await invoke(HUB, ['service', 'install'], { fake, home: home.path });
  expect(second.code).toBe(0);
  expect(fake.calls).toEqual(['install', 'install']);
  expect(second.stdout).toContain('is unchanged');
  expect(second.stdout).toContain('Restarted com.dbtlr.heimdall.hub');

  const collectorFake = fakeSupervisor();
  await invoke(COLLECTOR, ['service', 'install'], { fake: collectorFake, home: home.path });
  expect(collectorFake.state.definition?.arguments).toEqual(['run', '-v']);
  expect(collectorFake.state.definition?.log).toBe(
    join(home.path, '.local', 'state', 'heimdall', 'collector.log'),
  );
});

test('install --port writes hub.toml or dashboard.toml and rejects bad ports or Collector --port', async () => {
  await using home = await tempHome();

  const hubRes = await invoke(HUB, ['service', 'install', '--port', '9090'], { home: home.path });
  expect(hubRes.code).toBe(0);
  expect(await readFile(join(home.path, '.config', 'heimdall', 'hub.toml'), 'utf8')).toBe(
    'port = 9090\n',
  );
  expect(hubRes.stdout).toContain('Set port = 9090 in ~/.config/heimdall/hub.toml.');

  await using dashHome = await tempHome();
  const dashRes = await invoke(DASHBOARD, ['service', 'install', '--port', '3100'], {
    home: dashHome.path,
  });
  expect(dashRes.code).toBe(0);
  expect(await readFile(join(dashHome.path, '.config', 'heimdall', 'dashboard.toml'), 'utf8')).toBe(
    'port = 3100\n',
  );
  expect(await Bun.file(join(dashHome.path, '.config', 'heimdall', 'hub.toml')).exists()).toBe(
    false,
  );

  await Promise.all(
    ['0', '65536', 'http'].map(async (port) => {
      const bad = await invoke(HUB, ['service', 'install', '--port', port], { home: home.path });
      expect(bad.code).toBe(2);
      expect(bad.calls).toEqual([]);
    }),
  );

  const colBad = await invoke(COLLECTOR, ['service', 'install', '--port', '9090'], {
    home: home.path,
  });
  expect(colBad.code).toBe(2);
  expect(colBad.calls).toEqual([]);
});

test('install --port refuses to shadow hub.json or XDG config files', async () => {
  await using jsonHome = await tempHome();
  const dir = join(jsonHome.path, '.config', 'heimdall');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'hub.json'), '{"database":{"url":"postgres://db/heimdall"}}');
  const jsonRes = await invoke(HUB, ['service', 'install', '--port', '9090'], {
    home: jsonHome.path,
  });
  expect(jsonRes.code).toBe(1);
  expect(jsonRes.stderr).toContain('hub.json holds the settings');
  expect(jsonRes.calls).toEqual([]);
  expect(await Bun.file(join(dir, 'hub.toml')).exists()).toBe(false);
  expect(await Bun.file(join(jsonHome.path, '.local')).exists()).toBe(false);

  await Promise.all(
    ([undefined, 'xdg'] as const).map(async (xdg) => {
      await using xdgHome = await tempHome();
      const base = xdg === undefined ? join(xdgHome.path, '.config') : join(xdgHome.path, xdg);
      await mkdir(join(base, 'heimdall-hub'), { recursive: true });
      await writeFile(
        join(base, 'heimdall-hub', 'config.toml'),
        '[database]\nurl = "postgres://x"\n',
      );
      const res = await invoke(HUB, ['service', 'install', '--port', '9090'], {
        env: xdg === undefined ? {} : { XDG_CONFIG_HOME: base },
        home: xdgHome.path,
      });
      expect(res.code).toBe(1);
      expect(res.stderr).toContain(join(base, 'heimdall-hub', 'config.toml'));
      expect(res.calls).toEqual([]);
      expect(await Bun.file(join(xdgHome.path, '.config', 'heimdall', 'hub.toml')).exists()).toBe(
        false,
      );
    }),
  );
});

test('unsupported platforms fail mutating verbs and exit 0 on status', async () => {
  await using home = await tempHome();

  await Promise.all(
    ['install', 'start'].map(async (verb) => {
      const res = await invoke(HUB, ['service', verb], {
        environment: { platform: 'win32' },
        home: home.path,
      });
      expect(res.code).toBe(1);
      expect(res.stderr).toContain(
        'Service management on win32 is not supported. heimdall-hub service works on Linux and macOS.',
      );
      expect(res.calls).toEqual([]);
    }),
  );

  const status = await invoke(HUB, ['service', 'status'], {
    environment: { platform: 'win32' },
    home: home.path,
  });
  expect(status.code).toBe(0);
  expect(status.stdout).toStartWith(
    'com.dbtlr.heimdall.hub: service management on win32 is not supported\n  log ',
  );
  expect(status.calls).toEqual([]);
});

test('uninstall, start, stop, and restart drive installed units and handle missing units', async () => {
  await using home = await tempHome();

  const rmInstalled = await invoke(HUB, ['service', 'uninstall'], {
    fake: fakeSupervisor({ installed: true }),
    home: home.path,
  });
  expect(rmInstalled.code).toBe(0);
  expect(rmInstalled.calls).toEqual(['uninstall']);
  expect(rmInstalled.stdout).toBe(
    'Removed com.dbtlr.heimdall.hub: stopped it and deleted /home/operator/.config/systemd/user/fake.service. Its config file and log stay.\n',
  );

  const rmMissing = await invoke(HUB, ['service', 'uninstall'], { home: home.path });
  expect(rmMissing.code).toBe(0);
  expect(rmMissing.stdout).toContain('com.dbtlr.heimdall.hub is not installed');

  await Promise.all(
    ['start', 'stop', 'restart'].map(async (verb) => {
      const fake = fakeSupervisor({ installed: true });
      const res = await invoke(HUB, ['service', verb], { fake, home: home.path });
      expect(res.code).toBe(0);
      expect(res.calls).toEqual([verb]);
    }),
  );

  const missingStart = await invoke(HUB, ['service', 'start'], { home: home.path });
  expect(missingStart.code).toBe(1);
  expect(missingStart.stderr).toContain(
    'com.dbtlr.heimdall.hub is not installed. Run heimdall-hub service install first.',
  );
});

test('Hub and Dashboard status report health, paths, notes, port 0, stopped, not installed, and supervisor errors', async () => {
  await using home = await tempHome();
  const seen: string[] = [];

  const runningHub = await invoke(HUB, ['service', 'status'], {
    environment: healthy('0.2.0', seen),
    fake: fakeSupervisor({ installed: true, unit: join(home.path, 'unit.service') }),
    home: home.path,
  });
  expect(runningHub.code).toBe(0);
  expect(runningHub.stdout).toBe(`com.dbtlr.heimdall.hub: loaded, running (pid 4182)
  health   ok, v0.2.0 (http://127.0.0.1:8080/api/health)
  unit     ~/unit.service
  log      ~/.local/state/heimdall/hub.log
  config   ~/.config/heimdall/hub.toml
`);
  expect(seen).toEqual(['http://127.0.0.1:8080/api/health']);

  seen.length = 0;
  const dashRunning = await invoke(DASHBOARD, ['service', 'status'], {
    environment: healthy('0.2.0', seen),
    fake: fakeSupervisor({ installed: true, unit: join(home.path, 'unit.service') }),
    home: home.path,
  });
  expect(dashRunning.code).toBe(0);
  expect(dashRunning.stdout).toContain('health   ok, v0.2.0 (http://127.0.0.1:3000/api/health)');
  expect(seen).toEqual(['http://127.0.0.1:3000/api/health']);

  seen.length = 0;
  const stopped = await invoke(HUB, ['service', 'status'], {
    environment: healthy('0.2.0', seen),
    fake: fakeSupervisor({ installed: true, running: false }),
    home: home.path,
  });
  expect(stopped.code).toBe(0);
  expect(stopped.stdout).toStartWith('com.dbtlr.heimdall.hub: loaded, stopped\n  unit ');
  expect(seen).toEqual([]);

  const notInstalled = await invoke(HUB, ['service', 'status'], {
    fake: fakeSupervisor({
      notes: ['linger is off; the unit stops at logout'],
      unit: join(home.path, 'unit.service'),
    }),
    home: home.path,
  });
  expect(notInstalled.code).toBe(0);
  expect(notInstalled.stdout).toContain('com.dbtlr.heimdall.hub: not installed');
  expect(notInstalled.stdout).toEndWith('  note     linger is off; the unit stops at logout\n');

  const portZero = await invoke(HUB, ['service', 'status'], {
    env: { HEIMDALL_PORT: '0' },
    fake: fakeSupervisor({ installed: true }),
    home: home.path,
  });
  expect(portZero.code).toBe(0);
  expect(portZero.stdout).toContain(
    '  health   unknown (the port setting 0 names no port to ask)\n',
  );

  const broken = fakeSupervisor({ installed: true });
  broken.supervisor.status = () => Promise.reject(new Error('the manager went away'));
  const unknown = await invoke(HUB, ['service', 'status'], {
    environment: healthy('0.2.0'),
    fake: broken,
    home: home.path,
  });
  expect(unknown.code).toBe(0);
  expect(unknown.stdout).toStartWith(
    'com.dbtlr.heimdall.hub: state unknown (the manager went away)\n',
  );
  expect(unknown.stdout).toContain('  health   ok, v0.2.0 (http://127.0.0.1:8080/api/health)\n');
});

test('Hub and Dashboard status resolve configured host and port settings', async () => {
  await Promise.all(
    (
      [
        ['host = "100.64.0.7"', 'http://100.64.0.7:9191/api/health'],
        ['host = "0.0.0.0"', 'http://127.0.0.1:9191/api/health'],
        ['host = "::"', 'http://127.0.0.1:9191/api/health'],
        ['host = "::1"', 'http://[::1]:9191/api/health'],
        ['', 'http://127.0.0.1:9191/api/health'],
      ] as const
    ).map(async ([host, url]) => {
      await using home = await tempHome();
      await hubConfig(home.path, [host, 'port = 9191']);
      const seen: string[] = [];
      await invoke(HUB, ['service', 'status'], {
        environment: healthy('0.2.0', seen),
        fake: fakeSupervisor({ installed: true }),
        home: home.path,
      });
      expect(seen).toEqual([url]);
    }),
  );

  await using dashHome = await tempHome();
  await mkdir(join(dashHome.path, '.config', 'heimdall'), { recursive: true });
  await writeFile(join(dashHome.path, '.config', 'heimdall', 'hub.toml'), 'port = 9191\n');
  await writeFile(join(dashHome.path, '.config', 'heimdall', 'dashboard.toml'), 'port = 3300\n');
  const seen: string[] = [];
  await invoke(DASHBOARD, ['service', 'status'], {
    environment: healthy('0.2.0', seen),
    fake: fakeSupervisor({ installed: true }),
    home: dashHome.path,
  });
  expect(seen).toEqual(['http://127.0.0.1:3300/api/health']);
});

test('status exits 2 on invalid settings in hub.toml, dashboard.toml, or collector.toml', async () => {
  await Promise.all(
    (
      [
        ['hub', 'port = "eighty"', 'port', HUB],
        ['hub', 'port = 70000', 'port', HUB],
        ['dashboard', 'port = "eighty"', 'port', DASHBOARD],
        ['collector', 'hub = "ftp://h/"', 'hub', COLLECTOR],
      ] as const
    ).map(async ([binary, line, key, spec]) => {
      await using home = await tempHome();
      await mkdir(join(home.path, '.config', 'heimdall'), { recursive: true });
      await writeFile(join(home.path, '.config', 'heimdall', `${binary}.toml`), line);

      const result = await invoke(spec, ['service', 'status'], {
        fake: fakeSupervisor({ installed: true }),
        home: home.path,
      });

      expect(result.code).toBe(2);
      expect(result.stderr).toContain(key);
      expect(result.stdout).toBe('');
    }),
  );
});

test('Collector status reports identity, queue, spool, stateDir overrides, hub mismatches, and unreadable state', async () => {
  await using home = await tempHome();
  waiting.length = 0;

  const normal = await invoke(COLLECTOR, ['service', 'status'], {
    fake: fakeSupervisor({ installed: true, unit: join(home.path, 'unit.service') }),
    home: home.path,
  });
  expect(normal.code).toBe(0);
  expect(normal.stdout).toBe(`com.dbtlr.heimdall.collector: loaded, running (pid 4182)
  system   laptop-1 (paired with http://hub.example:8080)
  queue    12 samples waiting
  spool    2.0 KiB waiting, oldest spooled 3 h ago
  unit     ~/unit.service
  log      ~/.local/state/heimdall/collector.log
  config   ~/.config/heimdall/collector.toml
`);
  expect(waiting).toEqual([join(home.path, 'default-state')]);

  waiting.length = 0;
  await mkdir(join(home.path, '.config', 'heimdall'), { recursive: true });
  await writeFile(
    join(home.path, '.config', 'heimdall', 'collector.toml'),
    `hub = "http://hub.example/"\nstateDir = "${join(home.path, 'empty')}"\n`,
  );
  const empty = await invoke(COLLECTOR, ['service', 'status'], { home: home.path });
  expect(empty.code).toBe(0);
  expect(empty.stdout).toContain(
    '  system   not paired; run heimdall-collector pair <code>\n  queue    no queue yet; run has not started\n',
  );
  expect(waiting).toEqual([join(home.path, 'empty')]);

  await Promise.all(
    (
      [
        ['http://hub.example:8080/heimdall/', 'laptop-1 (paired with http://hub.example:8080)'],
        [
          'https://hub.example/',
          'laptop-1, paired with http://hub.example:8080 but configured for https://hub.example; pair again',
        ],
      ] as const
    ).map(async ([configured, words]) => {
      await using cmpHome = await tempHome();
      await mkdir(join(cmpHome.path, '.config', 'heimdall'), { recursive: true });
      await writeFile(
        join(cmpHome.path, '.config', 'heimdall', 'collector.toml'),
        `hub = "${configured}"\n`,
      );
      const compared = await invoke(COLLECTOR, ['service', 'status'], { home: cmpHome.path });
      expect(compared.code).toBe(0);
      expect(compared.stdout).toContain(`  system   ${words}\n`);
    }),
  );

  await using errHome = await tempHome();
  const badId = await invoke(
    {
      ...COLLECTOR,
      pairedSystem: () => Promise.reject(new Error('identity.json is not a valid identity')),
    },
    ['service', 'status'],
    { home: errHome.path },
  );
  expect(badId.code).toBe(0);
  expect(badId.stdout).toContain(
    '  system   not paired (identity.json is not a valid identity); run heimdall-collector pair <code>\n',
  );

  const badQueue = await invoke(
    { ...COLLECTOR, queueDepth: () => Promise.reject(new Error('file is not a database')) },
    ['service', 'status'],
    { home: errHome.path },
  );
  expect(badQueue.code).toBe(0);
  expect(badQueue.stdout).toContain('  queue    unreadable (file is not a database)\n');

  const badSpool = await invoke(
    { ...COLLECTOR, spool: () => Promise.reject(new Error('spool is locked')) },
    ['service', 'status'],
    { home: errHome.path },
  );
  expect(badSpool.code).toBe(0);
  expect(badSpool.stdout).toContain('  spool    unreadable (spool is locked)\n');
});

const AGENT = 'com.dbtlr.heimdall.collector';
const PLIST_SHOWN = `~/Library/LaunchAgents/${AGENT}.plist`;
const onMacOS = (launchd: ReturnType<typeof fakeLaunchd>): Partial<ServiceEnvironment> => ({
  executable: '/opt/heimdall/bin/heimdall-collector',
  platform: 'darwin',
  supervisor: (place) => platformSupervisor({ ...place, runner: launchd.runner, uid: 501 }),
});
const onMac = (verb: string, launchd: ReturnType<typeof fakeLaunchd>, home: string) =>
  invoke(COLLECTOR, ['service', verb], { environment: onMacOS(launchd), home });

test('macOS install/uninstall manage LaunchAgents plists and preserve old plist on failed bootout', async () => {
  await using home = await tempHome();
  const launchd = fakeLaunchd();
  const plist = join(home.path, 'Library', 'LaunchAgents', `${AGENT}.plist`);

  const install = await onMac('install', launchd, home.path);
  expect(install.code).toBe(0);
  expect(install.stdout).toBe(
    `Wrote ${PLIST_SHOWN}.\nRestarted ${AGENT}; it logs to ~/.local/state/heimdall/collector.log.\n`,
  );
  expect((await stat(join(home.path, '.local', 'state', 'heimdall'))).isDirectory()).toBe(true);
  expect(await readFile(plist, 'utf8')).toContain(
    '<string>/opt/heimdall/bin/heimdall-collector</string>\n    <string>run</string>\n    <string>-v</string>',
  );
  expect(launchd.calls).toEqual([
    `launchctl print gui/501/${AGENT}`,
    `launchctl enable gui/501/${AGENT}`,
    `launchctl bootstrap gui/501 ${plist}`,
  ]);

  launchd.calls.length = 0;
  const uninstall = await onMac('uninstall', launchd, home.path);
  expect(uninstall.code).toBe(0);
  expect(uninstall.stdout).toBe(
    `Removed ${AGENT}: stopped it and deleted ${PLIST_SHOWN}. Its config file, log, and queue stay.\n`,
  );
  expect(launchd.calls).toEqual([
    `launchctl bootout gui/501/${AGENT}`,
    `launchctl print gui/501/${AGENT}`,
  ]);
  expect(await Bun.file(plist).exists()).toBe(false);

  await mkdir(dirname(plist), { recursive: true });
  await writeFile(plist, 'the plist an older install wrote');
  const failingLaunchd = fakeLaunchd({
    answers: {
      bootout: [{ code: 1, stderr: 'Boot-out failed: 1: Operation not permitted', stdout: '' }],
    },
    loaded: true,
  });
  const failed = await onMac('install', failingLaunchd, home.path);
  expect(failed.code).toBe(1);
  expect(failed.stderr).toContain(`Could not install ${AGENT}: launchctl bootout failed (exit 1)`);
  expect(await readFile(plist, 'utf8')).toBe('the plist an older install wrote');
});

test('Linux chooses the systemd backend and its user unit file', () => {
  const supervisor = platformSupervisor({
    home: '/home/operator',
    label: 'com.dbtlr.heimdall.hub',
    platform: 'linux',
    runner: () => Promise.reject(new Error('not run')),
    uid: 1000,
  });

  expect(supervisor.unit).toBe(
    '/home/operator/.config/systemd/user/com.dbtlr.heimdall.hub.service',
  );
});
