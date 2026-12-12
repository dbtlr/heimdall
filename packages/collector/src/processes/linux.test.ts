import { expect, test } from 'bun:test';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { tempStateDir } from '../testing/fixtures.ts';
import { createLinuxReader, nodeProcFs } from './linux.ts';
import type { ProcFs } from './linux.ts';
import { createProcessTracker } from './tracker.ts';

const PAGE_SIZE = 4096;
const CLOCK_TICKS = 100;
const BOOT_SECONDS = 1_759_000_000;
const SECRET = 'sk-live-do-not-leak';

const stat = (
  pid: number,
  comm: string,
  {
    cstime = 0,
    cutime = 0,
    ppid,
    rssPages = 0,
    startTicks = 0,
    stime = 0,
    utime = 0,
  }: {
    cstime?: number;
    cutime?: number;
    ppid: number;
    rssPages?: number;
    startTicks?: number;
    stime?: number;
    utime?: number;
  },
) => {
  const after = Array.from({ length: 50 }, () => '0');
  after[0] = 'S';
  after[1] = String(ppid);
  after[11] = String(utime);
  after[12] = String(stime);
  after[13] = String(cutime);
  after[14] = String(cstime);
  after[19] = String(startTicks);
  after[21] = String(rssPages);
  return `${String(pid)} (${comm}) ${after.join(' ')}\n`;
};

type Fixture = { cwd?: string; exe?: string; stat: string };

const fixtureFs = (processes: Record<number, Fixture>) => {
  const opened: string[] = [];
  const files = new Map<string, string>([
    ['/proc/stat', `cpu 1 2 3\nbtime ${String(BOOT_SECONDS)}\n`],
  ]);
  const links = new Map<string, string>();
  for (const [pid, p] of Object.entries(processes)) {
    files.set(`/proc/${pid}/stat`, p.stat);
    files.set(`/proc/${pid}/cmdline`, `claude\0--api-key\0${SECRET}\0`);
    files.set(`/proc/${pid}/environ`, `ANTHROPIC_API_KEY=${SECRET}\0`);
    if (p.exe !== undefined) {
      links.set(`/proc/${pid}/exe`, p.exe);
    }
    if (p.cwd !== undefined) {
      links.set(`/proc/${pid}/cwd`, p.cwd);
    }
  }
  const fs: ProcFs = {
    listDir: (path) => {
      opened.push(path);
      return Promise.resolve(['self', 'net', ...Object.keys(processes)]);
    },
    readLink: (path) => {
      opened.push(path);
      const target = links.get(path);
      return target === undefined ? Promise.reject(new Error('EACCES')) : Promise.resolve(target);
    },
    readText: (path) => {
      opened.push(path);
      const text = files.get(path);
      return text === undefined ? Promise.reject(new Error('ENOENT')) : Promise.resolve(text);
    },
  };
  return { files, fs, opened };
};

const readerOf = (fs: ProcFs) =>
  createLinuxReader({ clockTicks: CLOCK_TICKS, fs, pageSize: PAGE_SIZE });

test('never opens /proc/<pid>/cmdline or /proc/<pid>/environ and source names neither', async () => {
  const { fs, opened } = fixtureFs({
    10: {
      cwd: '/work/project',
      exe: '/opt/claude/2.1.296/claude',
      stat: stat(10, 'claude', { ppid: 1, startTicks: 100, utime: 50 }),
    },
    11: { stat: stat(11, 'zsh', { ppid: 10 }) },
  });
  const tracker = createProcessTracker({ now: () => 1_000, reader: readerOf(fs) });
  await tracker.tick();
  const section = tracker.latest();

  expect(opened.length).toBeGreaterThan(0);
  expect(opened.filter((p) => /cmdline|environ/u.test(p))).toEqual([]);
  expect(JSON.stringify(section)).not.toContain(SECRET);
  expect(section?.processes).toHaveLength(1);

  const text = await Bun.file(join(import.meta.dir, 'linux.ts')).text();
  expect(text).not.toMatch(/cmdline|\benviron\b/u);
});

test('parses /proc/<pid>/stat, parenthesized comms, exe/native-version names, cwd, bootId, and snapshot census', async () => {
  const { files, fs, opened } = fixtureFs({
    1: { exe: '/opt/tools/claude/2.1.296/claude', stat: stat(1, 'claude', { ppid: 0 }) },
    10: { stat: 'garbage' },
    2: { exe: '/opt/bin/codex (deleted)', stat: stat(2, 'codex', { ppid: 0 }) },
    3: { stat: stat(3, 'codex', { ppid: 0 }) },
    4: { exe: '/usr/bin/node', stat: stat(4, 'claude', { ppid: 0 }) },
    42: {
      cwd: '/work/project',
      stat: stat(42, 'claude', {
        cstime: 50,
        cutime: 150,
        ppid: 7,
        rssPages: 100,
        startTicks: 12_345,
        stime: 200,
        utime: 300,
      }),
    },
    5: {
      exe: '/home/operator/.local/share/claude/versions/2.1.296',
      stat: stat(5, 'claude', { ppid: 0 }),
    },
    6: {
      exe: '/srv/data/claude/versions/2.1.300 (deleted)',
      stat: stat(6, 'claude', { ppid: 0 }),
    },
    7: {
      exe: '/home/operator/.local/share/other/versions/2.1.296',
      stat: stat(7, 'claude', { ppid: 0 }),
    },
    8: {
      exe: '/home/operator/.local/share/claude/versions/2.1.296',
      stat: stat(8, 'codex', { ppid: 0 }),
    },
    9: {
      cwd: '/work/tree (deleted)',
      exe: '/usr/bin/sleep',
      stat: stat(9, 'a (b) c', { ppid: 1 }),
    },
  });
  files.set('/proc/sys/kernel/random/boot_id', 'boot-a\n');
  const reader = readerOf(fs);

  const snap = await reader.snapshot();
  expect(snap.presentPids).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 42]);
  expect(snap.entries.map((p) => [p.pid, p.name])).toEqual([
    [1, 'claude'],
    [2, 'codex'],
    [3, 'codex'],
    [4, 'node'],
    [5, 'claude'],
    [6, 'claude'],
    [7, '2.1.296'],
    [8, '2.1.296'],
    [9, 'a (b) c'],
    [42, 'claude'],
  ]);
  expect(snap.entries.find((p) => p.pid === 42)).toEqual({
    cpuMicros: 7_000_000,
    kernelStart: 12_345,
    name: 'claude',
    pid: 42,
    ppid: 7,
    reapedCpuMicros: 2_000_000,
    rssBytes: 100 * PAGE_SIZE,
    startedAt: (BOOT_SECONDS + 123) * 1000,
  });
  // Only potential Harness processes have /exe read (not pid 9 'a (b) c').
  expect(opened.includes('/proc/9/exe')).toBe(false);
  expect(opened.includes('/proc/1/exe')).toBe(true);

  expect(await reader.cwdOf(42)).toBe('/work/project');
  expect(await reader.cwdOf(9)).toBe('/work/tree');
  expect(await reader.cwdOf(3)).toBeNull();
  expect(await reader.bootId()).toBe('boot-a');
  files.set('/proc/stat', 'btime 123\n');
  expect(await reader.bootId()).toBe('boot-a');
});

test('bounds concurrent stat reads to 64 and real nodeProcFs reads files and symlinks', async () => {
  const processes = Object.fromEntries(
    Array.from({ length: 300 }, (_, i) => [i + 1, { stat: stat(i + 1, 'sleep', { ppid: 0 }) }]),
  );
  const { fs } = fixtureFs(processes);
  let open = 0;
  let most = 0;
  const counting: ProcFs = {
    ...fs,
    readText: async (path) => {
      open += 1;
      most = Math.max(most, open);
      await Bun.sleep(0);
      open -= 1;
      return fs.readText(path);
    },
  };
  expect(await readerOf(counting).table()).toHaveLength(300);
  expect(most).toBeLessThanOrEqual(64);
  expect(most).toBeGreaterThan(1);

  await using dir = await tempStateDir();
  await mkdir(join(dir.path, '7'));
  await writeFile(join(dir.path, '7', 'stat'), 'x');
  await symlink('/work/project', join(dir.path, '7', 'cwd'));
  expect(await nodeProcFs.listDir(dir.path)).toEqual(['7']);
  expect(await nodeProcFs.readText(join(dir.path, '7', 'stat'))).toBe('x');
  expect(await nodeProcFs.readLink(join(dir.path, '7', 'cwd'))).toBe('/work/project');
});

test('handles btime wall-clock shifts without splitting processes, and detects sub-second PID reuse via startTicks', async () => {
  const { files, fs } = fixtureFs({
    10: { exe: '/opt/bin/claude', stat: stat(10, 'claude', { ppid: 1, startTicks: 5000 }) },
  });
  let now = (BOOT_SECONDS + 3600) * 1000;
  const tracker = createProcessTracker({ now: () => now, reader: readerOf(fs) });
  await tracker.tick();

  files.set('/proc/stat', `cpu 1 2 3\nbtime ${String(BOOT_SECONDS + 30)}\n`);
  now += 15_000;
  await tracker.tick();
  expect(tracker.latest()?.processes).toEqual([
    expect.objectContaining({ pid: 10, startedAt: (BOOT_SECONDS + 50) * 1000 }),
  ]);
  expect(tracker.latest()?.processes[0]).not.toHaveProperty('endedAt');

  // Sub-second PID reuse distinguished by startTicks.
  files.set('/proc/10/stat', stat(10, 'claude', { ppid: 1, startTicks: 5090 }));
  await tracker.tick();
  expect(tracker.latest()?.processes.map((p) => p.endedAt !== undefined)).toEqual([true, false]);
});
