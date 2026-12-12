import { describe, expect, test } from 'bun:test';

import type { ServiceRecord } from '@heimdall/schema';
import { httpGet } from '@heimdall/service';
import {
  NO_GUI_DOMAIN,
  NOT_FOUND_IN_GUI,
  NOT_FOUND_IN_SYSTEM,
  NOT_RUNNING_AGENT,
  RUNNING_AGENT,
  SYSTEM_DAEMON,
} from '@heimdall/service/testing';

import type { CommandResult } from '../subprocess.ts';
import { checkService } from './services.ts';

const WEB: ServiceRecord = {
  label: 'com.dbtlr.heimdall.collector',
  name: 'collector',
  supervisor: 'launchd',
};
const UID = 501;
const GUI = 'gui/501/com.dbtlr.heimdall.collector';
const SYSTEM = 'system/com.dbtlr.heimdall.collector';

const printed = (stdout: string): CommandResult => ({
  exitCode: 0,
  kind: 'exited',
  stderr: '',
  stdout,
});
const failed = (exitCode: number, stderr: string): CommandResult => ({
  exitCode,
  kind: 'exited',
  stderr,
  stdout: '',
});
const TIMED_OUT: CommandResult = { kind: 'timed out' };
const notFoundIn = (domain: 'gui' | 'system') =>
  failed(113, domain === 'gui' ? NOT_FOUND_IN_GUI : NOT_FOUND_IN_SYSTEM);

const check = async (
  answers: Record<string, CommandResult | Error>,
  options: { record?: ServiceRecord; uid?: number | undefined } = {},
) => {
  const ran: string[][] = [];
  const outcomes = await checkService(options.record ?? WEB, {
    httpGet,
    run: (cmd) => {
      ran.push([...cmd]);
      const answer = answers[cmd.at(-1) ?? ''] ?? notFoundIn('gui');
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
    systemctl: undefined,
    ...('uid' in options ? { uid: options.uid } : { uid: UID }),
  });
  return { outcomes, ran };
};

describe('a launchd Service', () => {
  test('checks gui/<uid> then falls back to system domain, and reports running/stopped/not-loaded with exit code & signal', async () => {
    const running = await check({ [GUI]: printed(RUNNING_AGENT) });
    expect(running.outcomes).toMatchObject([
      { check: 'supervisor', detail: 'state = running', state: 'up' },
    ]);
    expect(running.ran).toEqual([['/bin/launchctl', 'print', GUI]]);

    expect((await check({ [GUI]: printed(NOT_RUNNING_AGENT) })).outcomes).toMatchObject([
      {
        check: 'supervisor',
        detail: 'state = not running, last exit code = 0',
        state: 'stopped',
      },
    ]);
    expect(
      (await check({ [GUI]: printed(NOT_RUNNING_AGENT.replace('\tlast exit code = 0\n', '')) }))
        .outcomes,
    ).toMatchObject([{ check: 'supervisor', detail: 'state = not running', state: 'stopped' }]);

    expect(
      (
        await check({
          [GUI]: printed(
            NOT_RUNNING_AGENT.replace(
              '\tlast exit code = 0\n',
              '\tlast exit code = (never exited)\n\tlast terminating signal = Killed: 9\n',
            ),
          ),
        })
      ).outcomes,
    ).toMatchObject([
      {
        check: 'supervisor',
        detail:
          'state = not running, last exit code = (never exited), last terminating signal = Killed: 9',
        state: 'stopped',
      },
    ]);

    const sysDaemon = await check({
      [GUI]: notFoundIn('gui'),
      [SYSTEM]: printed(SYSTEM_DAEMON),
    });
    expect(sysDaemon.outcomes).toMatchObject([
      { check: 'supervisor', detail: 'state = running', state: 'up' },
    ]);
    expect(sysDaemon.ran).toEqual([
      ['/bin/launchctl', 'print', GUI],
      ['/bin/launchctl', 'print', SYSTEM],
    ]);

    expect(
      (await check({ [GUI]: notFoundIn('gui'), [SYSTEM]: notFoundIn('system') })).outcomes,
    ).toMatchObject([{ check: 'supervisor', detail: 'not loaded', state: 'stopped' }]);
  });

  test('uses process uid (including root uid 0) and reports unknown on missing uid, no GUI domain, or launchctl failures', async () => {
    expect((await check({}, { uid: 1000 })).ran[0]).toEqual([
      '/bin/launchctl',
      'print',
      'gui/1000/com.dbtlr.heimdall.collector',
    ]);
    expect((await check({}, { uid: 0 })).ran[0]).toEqual([
      '/bin/launchctl',
      'print',
      'gui/0/com.dbtlr.heimdall.collector',
    ]);

    const noUid = await check({}, { uid: undefined });
    expect(noUid.outcomes).toMatchObject([
      { check: 'supervisor', detail: 'no user id for the gui domain', state: 'unknown' },
    ]);
    expect(noUid.ran).toEqual([]);

    await Promise.all(
      [
        failed(1, 'launchctl: something went wrong\n'),
        printed(''),
        TIMED_OUT,
        new Error('ENOENT'),
        { ...failed(1, 'oops'), stdout: NOT_RUNNING_AGENT },
      ].map(async (answer) => {
        expect((await check({ [GUI]: answer })).outcomes).toMatchObject([
          { check: 'supervisor', state: 'unknown' },
        ]);
      }),
    );

    // Account domain error does not fall back to system domain; system domain failure after not-found is unknown.
    const acctFail = await check({ [GUI]: failed(1, 'boom\n'), [SYSTEM]: printed(RUNNING_AGENT) });
    expect(acctFail.outcomes).toMatchObject([{ state: 'unknown' }]);
    expect(acctFail.ran).toHaveLength(1);

    const noGui = await check(
      {
        [SYSTEM]: printed(SYSTEM_DAEMON),
        'gui/4242424/com.dbtlr.heimdall.collector': failed(112, NO_GUI_DOMAIN),
      },
      { uid: 4_242_424 },
    );
    expect(noGui.outcomes).toMatchObject([
      { check: 'supervisor', detail: 'launchctl exited 112', state: 'unknown' },
    ]);
    expect(noGui.ran).toEqual([
      ['/bin/launchctl', 'print', 'gui/4242424/com.dbtlr.heimdall.collector'],
    ]);

    expect((await check({ [GUI]: notFoundIn('gui'), [SYSTEM]: TIMED_OUT })).outcomes).toMatchObject(
      [{ check: 'supervisor', detail: 'launchctl timed out', state: 'unknown' }],
    );
  });

  test('extracts launchd stopFacts for running, stopped, signal, out-of-range, unloaded, missing runs, and unknown checks', async () => {
    expect((await check({ [GUI]: printed(RUNNING_AGENT) })).outcomes[0]?.stopFacts).toEqual({
      exitStatus: 143,
      pid: 59_099,
      result: 'exit-code',
      running: true,
      runs: 4,
    });
    expect((await check({ [GUI]: printed(NOT_RUNNING_AGENT) })).outcomes[0]?.stopFacts).toEqual({
      exitStatus: 0,
      pid: null,
      result: 'success',
      running: false,
      runs: 4,
    });
    expect(
      (
        await check({
          [GUI]: printed(
            NOT_RUNNING_AGENT.replace(
              '\tlast exit code = 0\n',
              '\tlast exit code = 0\n\tlast terminating signal = Terminated: 15\n',
            ),
          ),
        })
      ).outcomes[0]?.stopFacts,
    ).toMatchObject({ exitStatus: 15, result: 'signal' });

    expect(
      (await check({ [SYSTEM]: printed(SYSTEM_DAEMON) })).outcomes[0]?.stopFacts,
    ).toMatchObject({ exitStatus: null, result: null });
    expect(
      (
        await check({
          [GUI]: printed(
            NOT_RUNNING_AGENT.replace('last exit code = 0', 'last exit code = 9999999999'),
          ),
        })
      ).outcomes[0]?.stopFacts,
    ).toMatchObject({ exitStatus: null, result: null });
    expect(
      (
        await check({
          [GUI]: printed(
            NOT_RUNNING_AGENT.replace(
              '\tlast exit code = 0\n',
              '\tlast terminating signal = Signal: 12345678901\n',
            ),
          ),
        })
      ).outcomes[0]?.stopFacts,
    ).toMatchObject({ exitStatus: null, result: 'signal' });

    expect((await check({})).outcomes[0]?.stopFacts).toEqual({
      exitStatus: null,
      pid: null,
      result: null,
      running: false,
      runs: 0,
    });
    expect(
      (await check({ [GUI]: printed(NOT_RUNNING_AGENT.replace('\truns = 4\n', '')) })).outcomes,
    ).toEqual([
      { check: 'supervisor', detail: 'state = not running, last exit code = 0', state: 'stopped' },
    ]);
    expect((await check({ [GUI]: TIMED_OUT })).outcomes[0]?.stopFacts).toBeUndefined();
  });
});
