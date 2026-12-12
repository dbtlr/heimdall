import { expect, test } from 'bun:test';

import { HarnessProcessesSectionSchema, MAX_HARNESS_PROCESSES } from '@heimdall/schema';

import type { ProcessEntry, ProcessReader } from './table.ts';
import { createProcessTracker } from './tracker.ts';

const BASE = 1_759_000_000_000;

const entry = (pid: number, over: Partial<ProcessEntry> = {}): ProcessEntry => ({
  cpuMicros: 0,
  kernelStart: null,
  name: 'claude',
  pid,
  ppid: 1,
  reapedCpuMicros: 0,
  rssBytes: 0,
  startedAt: BASE + pid * 1000,
  ...over,
});

const host = () => {
  const state: {
    cwds: Record<number, string | null>;
    failing?: boolean;
    repositories: Record<string, string>;
    table: ProcessEntry[];
  } = { cwds: {}, repositories: {}, table: [] };
  const reader: ProcessReader = {
    cwdOf: (pid) => Promise.resolve(state.cwds[pid] ?? null),
    table: () =>
      state.failing ? Promise.reject(new Error('ps failed')) : Promise.resolve(state.table),
  };
  const lookups: (string | null)[] = [];
  const repositoryOf = (cwd: string | null) => {
    lookups.push(cwd);
    return Promise.resolve(cwd === null ? null : (state.repositories[cwd] ?? null));
  };
  let now = BASE + 100_000;
  const tracker = createProcessTracker({ now: () => now, reader, repositoryOf });
  return {
    advance: (ms: number) => {
      now += ms;
    },
    lookups,
    now: () => now,
    state,
    tracker,
  };
};

const cpuByPid = (h: ReturnType<typeof host>) =>
  Object.fromEntries((h.tracker.latest()?.processes ?? []).map((p) => [p.pid, p.cpuMicros]));

test('tracks running Harness roots, aggregates child CPU/RSS/peakRSS, caches/updates repository & cwd, and ignores failed table reads', async () => {
  const h = host();
  expect(h.tracker.latest()).toBeUndefined();

  h.state.table = [entry(5, { name: 'sshd' })];
  await h.tracker.tick();
  expect(h.tracker.latest()).toEqual({ processes: [] });

  h.state.table = [
    entry(10, { cpuMicros: 4000, rssBytes: 100 }),
    entry(11, { cpuMicros: 1000, name: 'bun', ppid: 10, rssBytes: 50 }),
  ];
  h.state.cwds[10] = '/trees/a';
  h.state.repositories['/trees/a'] = '/work/a';
  h.state.repositories['/trees/b'] = '/work/b';
  await h.tracker.tick();
  expect(h.tracker.latest()).toEqual({
    processes: [
      {
        cpuMicros: 5000,
        cwd: '/trees/a',
        harness: 'claude-code',
        lastSeenAt: h.now(),
        peakRssBytes: 150,
        pid: 10,
        repository: '/work/a',
        rssBytes: 150,
        startedAt: BASE + 10_000,
      },
    ],
  });

  // Unchanged cwd is not re-looked-up; peakRssBytes holds maximum; moving cwd refreshes repo; null cwd keeps last known.
  h.advance(15_000);
  h.state.table = [entry(10, { cpuMicros: 6000, rssBytes: 80 })];
  await h.tracker.tick();
  await h.tracker.tick();
  expect(h.lookups).toEqual(['/trees/a']);
  expect(h.tracker.latest()?.processes[0]).toMatchObject({
    cpuMicros: 6000,
    peakRssBytes: 150,
    rssBytes: 80,
  });

  h.state.cwds[10] = '/trees/b';
  await h.tracker.tick();
  expect(h.tracker.latest()?.processes[0]?.repository).toBe('/work/b');
  h.state.cwds[10] = null;
  await h.tracker.tick();
  expect(h.tracker.latest()?.processes[0]).toMatchObject({
    cwd: '/trees/b',
    repository: '/work/b',
  });

  // Failed table read leaves state intact.
  const beforeFail = h.tracker.latest();
  h.state.failing = true;
  expect(await h.tracker.tick().catch((e: unknown) => e)).toEqual(new Error('ps failed'));
  expect(h.tracker.latest()).toBe(beforeFail);
  h.state.failing = false;

  // Ending preserves last known repository.
  h.state.table = [];
  await h.tracker.tick();
  expect(h.tracker.latest()?.processes[0]?.repository).toBe('/work/b');
});

test('marks ended processes, retains them until settled, handles PID reuse cleanly, and tolerates 1s start jitter', async () => {
  const h = host();
  h.state.table = [entry(10, { startedAt: BASE }), entry(11)];
  h.state.cwds[10] = '/trees/old';
  h.state.repositories['/trees/old'] = '/work/old';
  await h.tracker.tick();

  // 1s start jitter is still the same process.
  h.state.table = [entry(10, { startedAt: BASE + 1000 }), entry(11)];
  await h.tracker.tick();
  expect(h.tracker.latest()?.processes).toHaveLength(2);
  expect(h.tracker.latest()?.processes[0]?.startedAt).toBe(BASE);

  // PID 10 reused by new process ends old one without inheriting cwd/repo.
  h.advance(15_000);
  h.state.table = [entry(10, { startedAt: BASE + 50_000 }), entry(11)];
  h.state.cwds[10] = null;
  await h.tracker.tick();
  const afterReuse = h.tracker.latest();
  expect(afterReuse?.processes.map((p) => [p.pid, p.startedAt, p.endedAt !== undefined])).toEqual([
    [10, BASE, true],
    [10, BASE + 50_000, false],
    [11, BASE + 11_000, false],
  ]);
  expect(afterReuse?.processes.find((p) => p.pid === 10 && p.endedAt === undefined)).toMatchObject({
    cwd: null,
    repository: null,
  });

  // Settling an earlier section only clears ended processes acknowledged in that section.
  h.advance(15_000);
  h.state.table = [];
  await h.tracker.tick();
  h.tracker.settled(afterReuse ?? { processes: [] });
  await h.tracker.tick();
  expect(
    h.tracker.latest()?.processes.map((p) => [p.pid, p.startedAt, p.endedAt !== undefined]),
  ).toEqual([
    [10, BASE + 50_000, true],
    [11, BASE + 11_000, true],
  ]);

  h.tracker.settled(h.tracker.latest() ?? { processes: [] });
  await h.tracker.tick();
  expect(h.tracker.latest()).toEqual({ processes: [] });
});

test('enforces MAX_HARNESS_PROCESSES budget dropping oldest ended processes first while keeping running ones', async () => {
  const h = host();
  for (let pid = 1; pid <= MAX_HARNESS_PROCESSES + 5; pid += 1) {
    h.state.table = [entry(pid)];
    // oxlint-disable-next-line no-await-in-loop -- sequential ticks.
    await h.tracker.tick();
    h.advance(1000);
  }
  h.state.table = [entry(9000), entry(9001)];
  await h.tracker.tick();

  const section = h.tracker.latest();
  const processes = section?.processes ?? [];
  expect(HarnessProcessesSectionSchema.safeParse(section).success).toBe(true);
  expect(processes).toHaveLength(MAX_HARNESS_PROCESSES);
  expect(processes.filter((p) => p.endedAt === undefined).map((p) => p.pid)).toEqual([9000, 9001]);
  expect(processes.at(-3)?.pid).toBe(MAX_HARNESS_PROCESSES + 5);
});

test('avoids double-counting nested root CPU across reaps, delayed reaps, orphans, macOS, and reparented descendants', async () => {
  // Two-deep nested root reaping.
  const h1 = host();
  h1.state.table = [
    entry(10, { cpuMicros: 1, name: 'codex' }),
    entry(11, { cpuMicros: 10, ppid: 10 }),
    entry(12, { cpuMicros: 100, name: 'codex', ppid: 11 }),
  ];
  await h1.tracker.tick();
  h1.state.table = [
    entry(10, { cpuMicros: 1, name: 'codex' }),
    entry(11, { cpuMicros: 110, ppid: 10, reapedCpuMicros: 100 }),
  ];
  await h1.tracker.tick();
  expect(cpuByPid(h1)).toEqual({ 10: 1, 11: 10, 12: 100 });
  h1.state.table = [entry(10, { cpuMicros: 111, name: 'codex', reapedCpuMicros: 110 })];
  await h1.tracker.tick();
  expect(cpuByPid(h1)).toEqual({ 10: 1, 11: 10, 12: 100 });

  // macOS (no reapedCpuMicros) takes nothing from parent.
  const h2 = host();
  h2.state.table = [
    entry(10, { cpuMicros: 1, name: 'codex' }),
    entry(11, { cpuMicros: 100, ppid: 10 }),
  ];
  await h2.tracker.tick();
  h2.state.table = [entry(10, { cpuMicros: 2, name: 'codex' })];
  await h2.tracker.tick();
  expect(cpuByPid(h2)).toEqual({ 10: 2, 11: 100 });

  // Delayed reap by one tick still counted once.
  const h3 = host();
  h3.state.table = [
    entry(10, { cpuMicros: 1, name: 'codex' }),
    entry(11, { cpuMicros: 100, ppid: 10 }),
  ];
  await h3.tracker.tick();
  h3.state.table = [entry(10, { cpuMicros: 1, name: 'codex' })];
  await h3.tracker.tick();
  const beforeReaped = cpuByPid(h3)[10];
  h3.state.table = [entry(10, { cpuMicros: 101, name: 'codex', reapedCpuMicros: 100 })];
  await h3.tracker.tick();
  expect([beforeReaped, cpuByPid(h3)[10]]).toEqual([1, 1]);

  // Unreaped orphan expires; later unrelated child reap belongs to parent.
  const h4 = host();
  h4.state.table = [
    entry(10, { cpuMicros: 1, name: 'codex' }),
    entry(11, { cpuMicros: 100, ppid: 10 }),
  ];
  await h4.tracker.tick();
  h4.state.table = [entry(10, { cpuMicros: 1, name: 'codex' })];
  await h4.tracker.tick();
  await h4.tracker.tick();
  h4.state.table = [entry(10, { cpuMicros: 51, name: 'codex', reapedCpuMicros: 50 })];
  await h4.tracker.tick();
  expect(cpuByPid(h4)[10]).toBe(51);

  // Reparented descendant never lowers parent CPU or cancels ended nested root reap.
  const h5 = host();
  h5.state.table = [
    entry(10, { cpuMicros: 10, name: 'codex' }),
    entry(20, { cpuMicros: 30, name: 'bun', ppid: 10, reapedCpuMicros: 30 }),
    entry(11, { cpuMicros: 100, ppid: 10 }),
  ];
  await h5.tracker.tick();
  h5.state.table = [
    entry(10, { cpuMicros: 10, name: 'codex' }),
    entry(20, { cpuMicros: 30, name: 'bun' }),
  ];
  await h5.tracker.tick();
  expect(cpuByPid(h5)[10]).toBe(40);
  h5.state.table = [entry(10, { cpuMicros: 110, name: 'codex', reapedCpuMicros: 100 })];
  await h5.tracker.tick();
  h5.state.table = [entry(10, { cpuMicros: 200, name: 'codex', reapedCpuMicros: 100 })];
  await h5.tracker.tick();
  expect(cpuByPid(h5)[10]).toBe(100);
});
