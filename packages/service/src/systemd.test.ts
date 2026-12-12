import { expect, test } from 'bun:test';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { serviceDefinition } from './names.ts';
import type { CommandResult } from './runner.ts';
import { SupervisorError, UnitNotInstalledError } from './supervisor.ts';
import { systemdSupervisor } from './systemd.ts';
import { tempHome } from './testing.ts';
import { renderSystemdUnit } from './unit.ts';

const UNIT = 'com.dbtlr.heimdall.hub.service';
const ok = (stdout = ''): CommandResult => ({ code: 0, stderr: '', stdout });

const fakeRunner = (answer: (argv: readonly string[]) => CommandResult = () => ok()) => {
  const calls: string[] = [];
  return {
    calls,
    runner: async (argv: readonly string[]) => {
      calls.push(argv.join(' '));
      return answer(argv);
    },
  };
};

const hubDefinition = (home: string, executable = '/opt/heimdall/heimdall-hub') =>
  serviceDefinition({ binary: 'hub', executable, home });
const supervisorIn = (home: string, runner: ReturnType<typeof fakeRunner>['runner']) =>
  systemdSupervisor({ home, label: 'com.dbtlr.heimdall.hub', runner, user: '1000' });
const unitPath = (home: string) => join(home, '.config', 'systemd', 'user', UNIT);
const noManager = () => Promise.reject(new Error('Executable not found in $PATH: "systemctl"'));

const rejection = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
};

const manager =
  ({ linger = 'yes', show }: { linger?: string; show: string }) =>
  (argv: readonly string[]) =>
    argv[0] === 'loginctl' ? ok(`Linger=${linger}\n`) : ok(show);

test('install writes first unit, skips reload when unchanged unless NeedDaemonReload=yes, and reloads on change', async () => {
  await using home = await tempHome();

  const first = fakeRunner();
  expect(await supervisorIn(home.path, first.runner).install(hubDefinition(home.path))).toEqual({
    unitWritten: true,
  });
  expect(await readFile(unitPath(home.path), 'utf8')).toBe(
    renderSystemdUnit(hubDefinition(home.path)),
  );
  expect(first.calls).toEqual([
    'systemctl --user daemon-reload',
    `systemctl --user enable ${UNIT}`,
    `systemctl --user restart ${UNIT}`,
  ]);

  const before = await stat(unitPath(home.path));
  const unchanged = fakeRunner();
  expect(await supervisorIn(home.path, unchanged.runner).install(hubDefinition(home.path))).toEqual(
    { unitWritten: false },
  );
  expect((await stat(unitPath(home.path))).mtimeMs).toBe(before.mtimeMs);
  expect(unchanged.calls).toEqual([
    `systemctl --user show ${UNIT} --property=NeedDaemonReload`,
    `systemctl --user enable ${UNIT}`,
    `systemctl --user restart ${UNIT}`,
  ]);

  const needsReload = fakeRunner((argv) =>
    argv.includes('--property=NeedDaemonReload') ? ok('NeedDaemonReload=yes\n') : ok(),
  );
  expect(
    await supervisorIn(home.path, needsReload.runner).install(hubDefinition(home.path)),
  ).toEqual({ unitWritten: false });
  expect(needsReload.calls).toEqual([
    `systemctl --user show ${UNIT} --property=NeedDaemonReload`,
    'systemctl --user daemon-reload',
    `systemctl --user enable ${UNIT}`,
    `systemctl --user restart ${UNIT}`,
  ]);

  const changed = fakeRunner();
  const moved = hubDefinition(home.path, '/opt/heimdall-0.2.0/heimdall-hub');
  expect(await supervisorIn(home.path, changed.runner).install(moved)).toEqual({
    unitWritten: true,
  });
  expect(await readFile(unitPath(home.path), 'utf8')).toContain('/opt/heimdall-0.2.0/heimdall-hub');
  expect(changed.calls).toEqual([
    'systemctl --user daemon-reload',
    `systemctl --user enable ${UNIT}`,
    `systemctl --user restart ${UNIT}`,
  ]);
});

test('install surfaces failing or missing systemctl as SupervisorError', async () => {
  await using home = await tempHome();
  const fake = fakeRunner((argv) =>
    argv[2] === 'restart'
      ? { code: 1, stderr: 'Job for com.dbtlr.heimdall.hub.service failed.\n', stdout: '' }
      : ok(),
  );
  const failedErr = await rejection(
    supervisorIn(home.path, fake.runner).install(hubDefinition(home.path)),
  );
  expect(failedErr).toBeInstanceOf(SupervisorError);
  expect(failedErr).toHaveProperty(
    'message',
    'systemctl --user restart failed (exit 1): Job for com.dbtlr.heimdall.hub.service failed.',
  );

  const missingErr = await rejection(
    supervisorIn(home.path, noManager).install(hubDefinition(home.path)),
  );
  expect(String(missingErr)).toContain('systemctl is not available');
});

test('uninstall stops, disables before deleting unit, reloads, preserves logs/config, and no-ops when absent', async () => {
  await using home = await tempHome();
  const absent = fakeRunner();
  expect(await supervisorIn(home.path, absent.runner).uninstall()).toEqual({ removed: false });
  expect(absent.calls).toEqual([]);

  await supervisorIn(home.path, fakeRunner().runner).install(hubDefinition(home.path));
  const log = join(home.path, '.local', 'state', 'heimdall', 'hub.log');
  const config = join(home.path, '.config', 'heimdall', 'hub.toml');
  await mkdir(join(home.path, '.local', 'state', 'heimdall'), { recursive: true });
  await mkdir(join(home.path, '.config', 'heimdall'), { recursive: true });
  await writeFile(log, 'a log line\n');
  await writeFile(config, 'port = 8080\n');
  const fake = fakeRunner();
  let unitPresentAtDisable = false;
  const watching = async (argv: readonly string[]) => {
    if (argv[2] === 'disable') {
      unitPresentAtDisable = await Bun.file(unitPath(home.path)).exists();
    }
    return fake.runner(argv);
  };

  expect(await supervisorIn(home.path, watching).uninstall()).toEqual({ removed: true });
  expect(fake.calls).toEqual([
    `systemctl --user stop ${UNIT}`,
    `systemctl --user disable ${UNIT}`,
    'systemctl --user daemon-reload',
  ]);
  expect(unitPresentAtDisable).toBe(true);
  expect(await Bun.file(unitPath(home.path)).exists()).toBe(false);
  expect(await readFile(log, 'utf8')).toBe('a log line\n');
  expect(await readFile(config, 'utf8')).toBe('port = 8080\n');
});

test('start, stop, and restart invoke systemctl when installed and reject when not installed', async () => {
  await using home = await tempHome();
  await Promise.all(
    (['start', 'stop', 'restart'] as const).map(async (verb) => {
      const fake = fakeRunner();
      expect(await rejection(supervisorIn(home.path, fake.runner)[verb]())).toBeInstanceOf(
        UnitNotInstalledError,
      );
      expect(fake.calls).toEqual([]);
    }),
  );

  await supervisorIn(home.path, fakeRunner().runner).install(hubDefinition(home.path));
  await Promise.all(
    (['start', 'stop', 'restart'] as const).map(async (verb) => {
      const fake = fakeRunner();
      await supervisorIn(home.path, fake.runner)[verb]();
      expect(fake.calls).toEqual([`systemctl --user ${verb} ${UNIT}`]);
    }),
  );
});

test('status reports running pid, inactive/failed/activating/not-found states, and not-installed', async () => {
  await using home = await tempHome();
  const absent = fakeRunner(manager({ show: '' }));
  expect(await supervisorIn(home.path, absent.runner).status()).toEqual({
    installed: false,
    notes: [],
    running: false,
    stateKnown: true,
    summary: 'not installed',
    unit: unitPath(home.path),
  });
  expect(absent.calls).toEqual(['loginctl show-user 1000 --property=Linger']);

  await supervisorIn(home.path, fakeRunner().runner).install(hubDefinition(home.path));
  const running = fakeRunner(
    manager({ show: 'MainPID=4182\nLoadState=loaded\nActiveState=active\nSubState=running\n' }),
  );
  expect(await supervisorIn(home.path, running.runner).status()).toEqual({
    installed: true,
    notes: [],
    running: true,
    stateKnown: true,
    summary: 'loaded, running (pid 4182)',
    unit: unitPath(home.path),
  });
  expect(running.calls).toEqual([
    `systemctl --user show ${UNIT} --property=LoadState,ActiveState,SubState,MainPID`,
    'loginctl show-user 1000 --property=Linger',
  ]);

  await Promise.all(
    (
      [
        ['MainPID=0\nLoadState=loaded\nActiveState=inactive\nSubState=dead\n', 'loaded, stopped'],
        ['MainPID=0\nLoadState=loaded\nActiveState=failed\nSubState=failed\n', 'loaded, failed'],
        [
          'MainPID=0\nLoadState=loaded\nActiveState=activating\nSubState=auto-restart\n',
          'loaded, activating (auto-restart)',
        ],
        [
          'MainPID=0\nLoadState=not-found\nActiveState=inactive\nSubState=dead\n',
          'not-found, stopped',
        ],
      ] as const
    ).map(async ([show, summary]) => {
      const st = await supervisorIn(home.path, fakeRunner(manager({ show })).runner).status();
      expect(st.summary).toBe(summary);
      expect(st.running).toBe(false);
    }),
  );
});

test('status notes when linger is off without enabling it, and reports unreachable manager as unknown', async () => {
  await using home = await tempHome();
  const noLinger = fakeRunner(manager({ linger: 'no', show: '' }));
  const lingered = await supervisorIn(home.path, noLinger.runner).status();
  expect(lingered.notes).toEqual(['linger is off; the unit stops at logout']);
  expect(noLinger.calls.filter((call) => call.includes('enable-linger'))).toEqual([]);

  await supervisorIn(home.path, fakeRunner().runner).install(hubDefinition(home.path));
  const unreachable = await supervisorIn(home.path, noManager).status();
  expect(unreachable).toMatchObject({
    installed: true,
    notes: [],
    running: false,
    stateKnown: false,
    summary: 'state unknown (systemctl is not available)',
  });
});
