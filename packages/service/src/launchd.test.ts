import { expect, test } from 'bun:test';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { NO_GUI_DOMAIN } from './launchctl-captures.ts';
import { launchdSupervisor } from './launchd.ts';
import { serviceDefinition } from './names.ts';
import { renderLaunchdPlist } from './plist.ts';
import type { CommandResult } from './runner.ts';
import { SupervisorError, UnitNotInstalledError } from './supervisor.ts';
import { fakeClock, fakeLaunchd, launchctlPrint, tempHome } from './testing.ts';

const LABEL = 'com.dbtlr.heimdall.collector';
const SERVICE = `gui/501/${LABEL}`;
const PRINT = `launchctl print ${SERVICE}`;
const BOOTOUT = `launchctl bootout ${SERVICE}`;
const ENABLE = `launchctl enable ${SERVICE}`;
const KICKSTART_K = `launchctl kickstart -k ${SERVICE}`;
const NO_SESSION = 'no GUI login session; the agent loads when the user logs in';

const failed = (code: number, stderr = ''): CommandResult => ({ code, stderr, stdout: '' });
const collectorDefinition = (home: string, executable = '/opt/heimdall/bin/heimdall-collector') =>
  serviceDefinition({ binary: 'collector', executable, home });
const plistPath = (home: string) => join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
const bootstrapOf = (home: string) => `launchctl bootstrap gui/501 ${plistPath(home)}`;
const supervisorIn = (home: string, launchd: ReturnType<typeof fakeLaunchd>, clock = fakeClock()) =>
  launchdSupervisor({ ...clock, home, label: LABEL, runner: launchd.runner, uid: 501 });

const withPlist = async (home: string) => {
  const path = plistPath(home);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, renderLaunchdPlist(collectorDefinition(home)));
  return path;
};

const moved = (home: string) => collectorDefinition(home, '/opt/heimdall/v2/heimdall-collector');
const noLaunchctl = () => Promise.reject(new Error('Executable not found in $PATH: "launchctl"'));

const rejection = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
};

test('install handles first install, unchanged loaded/unloaded plists, and changed plists with bootout', async () => {
  await using home = await tempHome();
  const first = fakeLaunchd();
  expect(await supervisorIn(home.path, first).install(collectorDefinition(home.path))).toEqual({
    unitWritten: true,
  });
  expect(await readFile(plistPath(home.path), 'utf8')).toBe(
    renderLaunchdPlist(collectorDefinition(home.path)),
  );
  expect(first.calls).toEqual([PRINT, ENABLE, bootstrapOf(home.path)]);

  const before = await stat(plistPath(home.path));
  const unchangedLoaded = fakeLaunchd({ loaded: true });
  expect(
    await supervisorIn(home.path, unchangedLoaded).install(collectorDefinition(home.path)),
  ).toEqual({ unitWritten: false });
  expect((await stat(plistPath(home.path))).mtimeMs).toBe(before.mtimeMs);
  expect(unchangedLoaded.calls).toEqual([PRINT, ENABLE, KICKSTART_K]);

  const unchangedUnloaded = fakeLaunchd();
  expect(
    await supervisorIn(home.path, unchangedUnloaded).install(collectorDefinition(home.path)),
  ).toEqual({ unitWritten: false });
  expect(unchangedUnloaded.calls).toEqual([PRINT, ENABLE, bootstrapOf(home.path)]);

  const changed = fakeLaunchd({ loaded: true });
  expect(await supervisorIn(home.path, changed).install(moved(home.path))).toEqual({
    unitWritten: true,
  });
  expect(await readFile(plistPath(home.path), 'utf8')).toBe(renderLaunchdPlist(moved(home.path)));
  expect(changed.calls).toEqual([PRINT, ENABLE, BOOTOUT, PRINT, bootstrapOf(home.path)]);
});

test('install waits for slow or exit-36 bootouts before bootstrapping', async () => {
  await using home = await tempHome();
  await withPlist(home.path);
  const slow = fakeLaunchd({ lingerPrints: 2, loaded: true });
  await supervisorIn(home.path, slow).install(moved(home.path));
  expect(slow.calls).toEqual([PRINT, ENABLE, BOOTOUT, PRINT, PRINT, PRINT, bootstrapOf(home.path)]);

  await withPlist(home.path);
  const inProgress = fakeLaunchd({
    answers: { bootout: [failed(36, 'Boot-out failed: 36: Operation now in progress')] },
    lingerPrints: 1,
    loaded: true,
  });
  await supervisorIn(home.path, inProgress).install(moved(home.path));
  expect(inProgress.calls).toEqual([PRINT, ENABLE, BOOTOUT, PRINT, PRINT, bootstrapOf(home.path)]);
});

test('install preserves the old plist when bootout fails or times out after 15 s', async () => {
  await using home = await tempHome();
  await withPlist(home.path);
  const failedBootout = fakeLaunchd({
    answers: { bootout: [failed(1, 'Boot-out failed: 1: Operation not permitted')] },
    loaded: true,
  });
  const err1 = await rejection(supervisorIn(home.path, failedBootout).install(moved(home.path)));
  expect(err1).toBeInstanceOf(SupervisorError);
  expect((err1 as Error).message).toBe(
    'launchctl bootout failed (exit 1): Boot-out failed: 1: Operation not permitted',
  );
  expect(await readFile(plistPath(home.path), 'utf8')).toBe(
    renderLaunchdPlist(collectorDefinition(home.path)),
  );
  expect(failedBootout.calls).not.toContain(bootstrapOf(home.path));

  const clock = fakeClock();
  const stuck = fakeLaunchd({ lingerPrints: 1000, loaded: true });
  const err2 = await rejection(supervisorIn(home.path, stuck, clock).install(moved(home.path)));
  expect(err2).toBeInstanceOf(SupervisorError);
  expect((err2 as Error).message).toBe(`${LABEL} is still loaded 15 s after launchctl bootout`);
  expect(clock.now()).toBeGreaterThanOrEqual(15_000);
  expect(clock.now()).toBeLessThan(16_000);
  expect(await readFile(plistPath(home.path), 'utf8')).toBe(
    renderLaunchdPlist(collectorDefinition(home.path)),
  );
});

test('install retries settling bootstrap errors (5, 37), times out at 5 s, and surfaces immediate or missing-binary errors', async () => {
  await Promise.all(
    (
      [
        [5, 'Bootstrap failed: 5: Input/output error'],
        [37, 'Bootstrap failed: 37: Operation already in progress'],
      ] as const
    ).map(async ([code, said]) => {
      await using home = await tempHome();
      const launchd = fakeLaunchd({
        answers: { bootstrap: [failed(code, said), failed(code, said)] },
      });
      await supervisorIn(home.path, launchd).install(collectorDefinition(home.path));
      expect(launchd.calls).toEqual([
        PRINT,
        ENABLE,
        bootstrapOf(home.path),
        bootstrapOf(home.path),
        bootstrapOf(home.path),
      ]);
      expect(launchd.state.loaded).toBe(true);
    }),
  );

  await using home = await tempHome();
  const clock = fakeClock();
  const stuck = fakeLaunchd({
    answers: {
      bootstrap: Array.from({ length: 1000 }, () =>
        failed(5, 'Bootstrap failed: 5: Input/output error'),
      ),
    },
  });
  const timeoutErr = await rejection(
    supervisorIn(home.path, stuck, clock).install(collectorDefinition(home.path)),
  );
  expect(timeoutErr).toBeInstanceOf(SupervisorError);
  expect((timeoutErr as Error).message).toBe(
    'launchctl bootstrap failed (exit 5): Bootstrap failed: 5: Input/output error',
  );
  expect(clock.now()).toBeGreaterThanOrEqual(5000);
  expect(clock.now()).toBeLessThan(6000);

  const immediate = fakeLaunchd({
    answers: { bootstrap: [failed(1, 'Bootstrap failed: 1: Operation not permitted\n')] },
  });
  const immErr = await rejection(
    supervisorIn(home.path, immediate).install(collectorDefinition(home.path)),
  );
  expect((immErr as Error).message).toBe(
    'launchctl bootstrap failed (exit 1): Bootstrap failed: 1: Operation not permitted',
  );
  expect(immediate.calls.filter((call) => call.startsWith('launchctl bootstrap'))).toHaveLength(1);

  const missingErr = await rejection(
    launchdSupervisor({ home: home.path, label: LABEL, runner: noLaunchctl, uid: 501 }).install(
      collectorDefinition(home.path),
    ),
  );
  expect(missingErr).toBeInstanceOf(SupervisorError);
  expect((missingErr as Error).message).toContain('launchctl is not available');
});

test('uninstall boots out loaded/unloaded agents, preserves plist on error, and no-ops without plist', async () => {
  await using home = await tempHome();

  const missing = fakeLaunchd();
  expect(await supervisorIn(home.path, missing).uninstall()).toEqual({ removed: false });
  expect(missing.calls).toEqual([]);

  const path = await withPlist(home.path);
  const loaded = fakeLaunchd({ loaded: true });
  expect(await supervisorIn(home.path, loaded).uninstall()).toEqual({ removed: true });
  expect(loaded.calls).toEqual([BOOTOUT, PRINT]);
  expect(await Bun.file(path).exists()).toBe(false);

  await withPlist(home.path);
  const unloaded = fakeLaunchd();
  expect(await supervisorIn(home.path, unloaded).uninstall()).toEqual({ removed: true });
  expect(unloaded.calls).toEqual([BOOTOUT]);
  expect(await Bun.file(path).exists()).toBe(false);

  await withPlist(home.path);
  const failing = fakeLaunchd({
    answers: { bootout: [failed(1, 'Boot-out failed: 1')] },
    loaded: true,
  });
  expect(await rejection(supervisorIn(home.path, failing).uninstall())).toBeInstanceOf(
    SupervisorError,
  );
  expect(await Bun.file(path).exists()).toBe(true);
});

test('start, stop, and restart drive loaded/unloaded agents and reject when no plist exists', async () => {
  await using home = await tempHome();
  await Promise.all(
    (['start', 'stop', 'restart'] as const).map(async (verb) => {
      const launchd = fakeLaunchd();
      expect(await rejection(supervisorIn(home.path, launchd)[verb]())).toBeInstanceOf(
        UnitNotInstalledError,
      );
      expect(launchd.calls).toEqual([]);
    }),
  );

  await withPlist(home.path);

  const stopLoaded = fakeLaunchd({ loaded: true });
  await supervisorIn(home.path, stopLoaded).stop();
  expect(stopLoaded.calls).toEqual([BOOTOUT, PRINT]);
  expect(stopLoaded.state.loaded).toBe(false);

  const stopUnloaded = fakeLaunchd();
  await supervisorIn(home.path, stopUnloaded).stop();
  expect(stopUnloaded.calls).toEqual([BOOTOUT]);

  const startUnloaded = fakeLaunchd();
  await supervisorIn(home.path, startUnloaded).start();
  expect(startUnloaded.calls).toEqual([PRINT, bootstrapOf(home.path)]);

  const startLoaded = fakeLaunchd({ loaded: true });
  await supervisorIn(home.path, startLoaded).start();
  expect(startLoaded.calls).toEqual([PRINT, `launchctl kickstart ${SERVICE}`]);

  const restartLoaded = fakeLaunchd({ loaded: true });
  await supervisorIn(home.path, restartLoaded).restart();
  expect(restartLoaded.calls).toEqual([PRINT, KICKSTART_K]);

  const restartStopped = fakeLaunchd();
  await supervisorIn(home.path, restartStopped).restart();
  expect(restartStopped.calls).toEqual([PRINT, bootstrapOf(home.path)]);
});

test('status reports running, stopped, custom states, and not-installed without calling launchctl', async () => {
  await using home = await tempHome();
  const noPlist = fakeLaunchd();
  expect(await supervisorIn(home.path, noPlist).status()).toEqual({
    installed: false,
    notes: [],
    running: false,
    stateKnown: true,
    summary: 'not installed',
    unit: plistPath(home.path),
  });
  expect(noPlist.calls).toEqual([]);

  await withPlist(home.path);

  const running = fakeLaunchd({ loaded: true });
  expect(await supervisorIn(home.path, running).status()).toEqual({
    installed: true,
    notes: [],
    running: true,
    stateKnown: true,
    summary: 'loaded, running (pid 4182)',
    unit: plistPath(home.path),
  });
  expect(running.calls).toEqual([PRINT]);

  const notRunning = fakeLaunchd({ answers: { print: [launchctlPrint(LABEL, 'not running')] } });
  expect(await supervisorIn(home.path, notRunning).status()).toMatchObject({
    running: false,
    stateKnown: true,
    summary: 'loaded, stopped',
  });

  const scheduled = fakeLaunchd({
    answers: { print: [launchctlPrint(LABEL, 'spawn scheduled')] },
  });
  expect(await supervisorIn(home.path, scheduled).status()).toMatchObject({
    running: false,
    summary: 'loaded, spawn scheduled',
  });
});

test('status reports not loaded with optional GUI session notes and handles unknown/error states', async () => {
  await using home = await tempHome();
  await withPlist(home.path);

  const unloaded = fakeLaunchd();
  expect(await supervisorIn(home.path, unloaded).status()).toMatchObject({
    installed: true,
    notes: [],
    running: false,
    stateKnown: true,
    summary: 'not loaded, stopped',
  });
  expect(unloaded.calls).toEqual([PRINT, 'launchctl print gui/501']);

  const noDomain = fakeLaunchd({ domain: false });
  expect(await supervisorIn(home.path, noDomain).status()).toMatchObject({
    notes: [NO_SESSION],
    summary: 'not loaded, stopped',
  });

  await Promise.all(
    [
      failed(113, 'Bad request.\nCould not find domain for user gui: 501'),
      failed(124, 'timed out after 5 s'),
    ].map(async (domainAnswer) => {
      const launchd = fakeLaunchd({ answers: { 'print-domain': [domainAnswer] } });
      expect((await supervisorIn(home.path, launchd).status()).notes).toEqual([]);
    }),
  );

  await Promise.all(
    [
      failed(112, NO_GUI_DOMAIN.replace('4242424', '501')),
      failed(113, 'Bad request.\n'),
      failed(3, 'Could not find service "x" in domain'),
    ].map(async (answer) => {
      const launchd = fakeLaunchd({ answers: { print: [answer] } });
      expect(await supervisorIn(home.path, launchd).status()).toMatchObject({
        running: false,
        stateKnown: false,
      });
    }),
  );

  const timedOut = fakeLaunchd({
    answers: { print: [failed(124, `launchctl print ${SERVICE} timed out after 5 s`)] },
  });
  expect(await supervisorIn(home.path, timedOut).status()).toMatchObject({
    installed: true,
    notes: [],
    running: false,
    stateKnown: false,
    summary: 'state unknown (launchctl print failed (exit 124))',
  });

  expect(
    await launchdSupervisor({
      home: home.path,
      label: LABEL,
      runner: noLaunchctl,
      uid: 501,
    }).status(),
  ).toMatchObject({
    stateKnown: false,
    summary: 'state unknown (launchctl is not available)',
  });
});
