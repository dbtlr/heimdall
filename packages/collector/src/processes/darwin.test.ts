import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { ProcessObservationSchema } from '@heimdall/schema';

import { createDarwinReader, parsePs, PS_COLUMNS } from './darwin.ts';
import { createProcessObserver } from './observation.ts';

const NOW = Date.UTC(2026, 9, 11, 12, 0, 0);

const PS = `
    1     0  12288 12-03:04:05   0:41.07 launchd
  612     1  50000     02:00:10   1:02:03.50 claude
  613   612   2048        59:59   0:00.12 zsh
  700     1 300000        05:30  10:00.25 codex
  801     1   4096        00:07   0:00.01 Google Chrome He
 bad line
`;

test('never queries command lines, environments, or lsof in PS_COLUMNS or macOS reader sources', async () => {
  expect(PS_COLUMNS).toBe('pid=,ppid=,rss=,etime=,time=,ucomm=');
  for (const file of ['darwin.ts', 'darwin-libproc.ts']) {
    // oxlint-disable-next-line no-await-in-loop -- two small files.
    const text = await readFile(join(import.meta.dir, file), 'utf8');
    expect(text).not.toMatch(/cmdline|\benviron\b|lsof|\bargs=|\bcommand=|\bcomm=/u);
  }
});

test('parsePs reads names with spaces/slashes, KiB RSS, CPU micros, and second-aligned etime starts', () => {
  expect(parsePs(PS, NOW)).toEqual([
    {
      cpuMicros: 41_070_000,
      kernelStart: null,
      name: 'launchd',
      pid: 1,
      ppid: 0,
      reapedCpuMicros: 0,
      rssBytes: 12_288 * 1024,
      startedAt: NOW - ((12 * 24 + 3) * 3600 + 4 * 60 + 5) * 1000,
    },
    {
      cpuMicros: 3_723_500_000,
      kernelStart: null,
      name: 'claude',
      pid: 612,
      ppid: 1,
      reapedCpuMicros: 0,
      rssBytes: 50_000 * 1024,
      startedAt: NOW - (2 * 3600 + 10) * 1000,
    },
    {
      cpuMicros: 120_000,
      kernelStart: null,
      name: 'zsh',
      pid: 613,
      ppid: 612,
      reapedCpuMicros: 0,
      rssBytes: 2048 * 1024,
      startedAt: NOW - 59 * 60_000 - 59_000,
    },
    {
      cpuMicros: 600_250_000,
      kernelStart: null,
      name: 'codex',
      pid: 700,
      ppid: 1,
      reapedCpuMicros: 0,
      rssBytes: 300_000 * 1024,
      startedAt: NOW - (5 * 60 + 30) * 1000,
    },
    {
      cpuMicros: 10_000,
      kernelStart: null,
      name: 'Google Chrome He',
      pid: 801,
      ppid: 1,
      reapedCpuMicros: 0,
      rssBytes: 4096 * 1024,
      startedAt: NOW - 7000,
    },
  ]);
  expect(parsePs('  9  1  1  00:01  0:00.00 a/b c\n', NOW)[0]?.name).toBe('a/b c');
  expect(parsePs(PS, NOW + 700)[0]?.startedAt).toBe(
    NOW - ((12 * 24 + 3) * 3600 + 4 * 60 + 5) * 1000,
  );
});

test('createDarwinReader runs one ps call, resolves cwd/kernelStart, and identifies native Claude versions selectively', async () => {
  const runs: (readonly string[])[] = [];
  const cwds: number[] = [];
  const askedStarts: number[] = [];
  const kernel = (NOW - 7_210_400) * 1000;
  const reader = createDarwinReader({
    cwdOf: (pid) => {
      cwds.push(pid);
      return Promise.resolve(pid === 612 ? '/Users/operator/project' : null);
    },
    kernelStartOf: (pid) => {
      askedStarts.push(pid);
      return Promise.resolve(pid === 612 ? kernel : null);
    },
    now: () => NOW,
    pathOf: () => Promise.resolve(null),
    ps: (cmd) => {
      runs.push(cmd);
      return Promise.resolve(PS);
    },
  });

  const table = await reader.table();
  expect(runs).toEqual([['/bin/ps', '-axww', '-o', PS_COLUMNS]]);
  expect(cwds).toEqual([]);
  expect(askedStarts.toSorted((a, b) => a - b)).toEqual([1, 612, 613, 700, 801]);
  expect(table.find((p) => p.pid === 612)).toMatchObject({
    kernelStart: kernel,
    startedAt: NOW - 7_211_000,
  });
  expect(table.find((p) => p.pid === 700)).toMatchObject({
    kernelStart: null,
    startedAt: NOW - (5 * 60 + 30) * 1000,
  });
  expect(await reader.cwdOf(612)).toBe('/Users/operator/project');
  expect(await reader.cwdOf(1)).toBeNull();

  // Version-named native Claude executables vs others; pathOf only asked for Harness/version names.
  const NATIVE_PS = `
  900     1   1000        00:10   0:01.00 2.1.296
  901     1   1000        00:10   0:01.00 2.1.296
  902     1   1000        00:10   0:01.00 claude
  903     1   1000        00:10   0:01.00 zsh
  904     1   1000        00:10   0:01.00 claude
`;
  const PATHS: Record<number, string> = {
    900: '/Users/operator/.local/share/claude/versions/2.1.296',
    901: '/opt/tools/other/2.1.296',
    902: '/opt/homebrew/Caskroom/claude-code/2.1.296/claude',
    903: '/bin/zsh',
  };
  const askedPaths: number[] = [];
  const native = createDarwinReader({
    cwdOf: () => Promise.resolve(null),
    kernelStartOf: () => Promise.resolve(null),
    now: () => NOW,
    pathOf: (pid) => {
      askedPaths.push(pid);
      return Promise.resolve(PATHS[pid] ?? null);
    },
    ps: () => Promise.resolve(NATIVE_PS),
  });
  expect((await native.table()).map((p) => [p.pid, p.name])).toEqual([
    [900, 'claude'],
    [901, '2.1.296'],
    [902, 'claude'],
    [903, 'zsh'],
    [904, 'claude'],
  ]);
  expect(askedPaths).toEqual([900, 901, 902, 904]);
});

test('measures root-owned hot processes via unique identity when BSD start query is denied', async () => {
  let at = NOW;
  let cpu = '0:00.00';
  const reader = createDarwinReader({
    bootId: () => Promise.resolve('macos-boot'),
    cwdOf: () => Promise.resolve(null),
    kernelStartOf: () => Promise.resolve(null),
    now: () => at,
    pathOf: () => Promise.resolve(null),
    processIdentityOf: () => Promise.resolve('18446744073709551615'),
    ps: () => Promise.resolve(`42 1 4096 00:30 ${cpu} fseventsd`),
  });
  const observer = createProcessObserver();
  const observe = async () =>
    observer.observe({
      ...(await reader.snapshot()),
      at,
      bootId: await reader.bootId(),
      monotonicMs: at - NOW,
      nameOf: reader.nameOf,
      uptimeSeconds: 1000 + (at - NOW) / 1000,
    });
  await observe();
  at += 15_000;
  cpu = '0:15.00';
  const second = await observe();
  expect(second.top).toEqual([
    {
      cpuCores: 1,
      name: 'fseventsd',
      pid: 42,
      rssBytes: 4096 * 1024,
      start: '18446744073709551615',
    },
  ]);
  expect(ProcessObservationSchema.safeParse(second).success).toBe(true);
});
