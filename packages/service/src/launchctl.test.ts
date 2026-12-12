import { describe, expect, test } from 'bun:test';

import {
  NO_GUI_DOMAIN,
  NOT_FOUND_IN_GUI,
  NOT_RUNNING_AGENT,
  RUNNING_AGENT,
  SYSTEM_DAEMON,
} from './launchctl-captures.ts';
import { isDomainMissing, isServiceNotLoaded, readPrintedService } from './launchctl.ts';

const result = (code: number, stderr = '', stdout = '') => ({ code, stderr, stdout });
const printed = (lines: string[]) => `gui/501/x = {\n${lines.join('\n')}\n}\n`;

describe('launchctl error classification', () => {
  test('isServiceNotLoaded matches exit 113 with service-not-found text on stdout or stderr', () => {
    expect(isServiceNotLoaded(result(113, NOT_FOUND_IN_GUI))).toBe(true);
    expect(isServiceNotLoaded(result(113, '', 'COULD NOT FIND SERVICE "x"'))).toBe(true);
    expect(isServiceNotLoaded(result(113, 'could not find service "x"'))).toBe(true);
    for (const answer of [
      result(3, 'Could not find service "x"'),
      result(112, NO_GUI_DOMAIN),
      result(113),
      result(0, '', 'Could not find service'),
    ]) {
      expect(isServiceNotLoaded(answer)).toBe(false);
    }
  });

  test('isDomainMissing matches exit 112 with domain-not-found text on stdout or stderr', () => {
    expect(isDomainMissing(result(112, NO_GUI_DOMAIN))).toBe(true);
    expect(isDomainMissing(result(112, '', 'could not find domain for user gui: 501'))).toBe(true);
    expect(isDomainMissing(result(112, 'COULD NOT FIND DOMAIN'))).toBe(true);
    for (const answer of [
      result(113, NO_GUI_DOMAIN),
      result(112),
      result(112, NOT_FOUND_IN_GUI),
      result(0, '', 'Could not find domain'),
    ]) {
      expect(isDomainMissing(answer)).toBe(false);
    }
  });
});

describe('readPrintedService', () => {
  test('reads captured running, not-running, and system daemon outputs', () => {
    expect(readPrintedService(RUNNING_AGENT)).toEqual({
      exitCode: '143',
      pid: 59_099,
      running: true,
      runs: 4,
      signal: undefined,
      state: 'running',
    });
    expect(readPrintedService(NOT_RUNNING_AGENT)).toEqual({
      exitCode: '0',
      pid: undefined,
      running: false,
      runs: 4,
      signal: undefined,
      state: 'not running',
    });
    expect(readPrintedService(SYSTEM_DAEMON)).toMatchObject({
      exitCode: '(never exited)',
      pid: 165,
      running: true,
    });
  });

  test('handles pid, state, runs edge cases and ignores nested coalition blocks', () => {
    expect(readPrintedService(printed(['\tstate = running'])).runs).toBeUndefined();
    expect(readPrintedService(printed(['\tstate = running', '\truns = 4x'])).runs).toBeUndefined();

    const noPid = readPrintedService(printed(['\tstate = running']));
    expect(noPid.running).toBe(true);
    expect(noPid.pid).toBeUndefined();

    expect(readPrintedService(printed(['\tstate = xpc proxy', '\tpid = 4182']))).toMatchObject({
      pid: 4182,
      running: true,
      state: 'xpc proxy',
    });

    const nonNumericPid = readPrintedService(printed(['\tstate = not running', '\tpid = (none)']));
    expect(nonNumericPid).toMatchObject({ running: false, state: 'not running' });
    expect(nonNumericPid.pid).toBeUndefined();
    expect(readPrintedService(printed(['\tstate = not running', '\tpid = 12abc'])).running).toBe(
      false,
    );

    const nested = NOT_RUNNING_AGENT.replaceAll(
      '\t\tstate = active\n',
      '\t\tstate = running\n\t\tpid = 1\n\t\tlast exit code = 99\n',
    ).replace(
      '\tlast exit code = 0\n',
      '\tlast exit code = 78\n\tlast terminating signal = Killed: 9\n',
    );
    expect(readPrintedService(nested)).toEqual({
      exitCode: '78',
      pid: undefined,
      running: false,
      runs: 4,
      signal: 'Killed: 9',
      state: 'not running',
    });

    expect(readPrintedService(printed(['\tstate =    ']))).toMatchObject({ running: false });
    expect(readPrintedService(printed(['\tstate =    '])).state).toBeUndefined();
    expect(readPrintedService(printed([])).state).toBeUndefined();
  });
});
