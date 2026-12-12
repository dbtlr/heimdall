import { expect, test } from 'bun:test';

import { ProcessObservationSchema } from '@heimdall/schema';

import { memoryProcessNames } from './names.ts';
import { createProcessObserver } from './observation.ts';
import type { ProcessEntry } from './table.ts';

const entry = (pid: number, cpuMicros: number, over: Partial<ProcessEntry> = {}): ProcessEntry => ({
  cpuMicros,
  kernelStart: pid * 100,
  name: 'bun',
  pid,
  ppid: 1,
  reapedCpuMicros: 0,
  rssBytes: pid * 1000,
  startedAt: 0,
  ...over,
});

test('reports top 5 busiest processes, bounds omitted CPU, ignores reaped children, caps interval to monotonic delta, and handles census overflow', async () => {
  const observer = createProcessObserver();
  const before = Array.from({ length: 7 }, (_, i) => entry(i + 1, 0));
  expect(
    await observer.observe({
      at: 100_000,
      bootId: 'boot-a',
      entries: before,
      monotonicMs: 1000,
      presentPids: before.map((p) => p.pid),
      uptimeSeconds: 100,
    }),
  ).toMatchObject({
    census: { kind: 'complete', unknownPids: [1, 2, 3, 4, 5, 6, 7] },
    intervalMs: 0,
    top: [],
  });

  const after = before.map((p) => entry(p.pid, p.pid * 15_000_000));
  after.push(entry(8, 1_000_000_000, { reapedCpuMicros: 1_000_000_000 }));
  const observed = await observer.observe({
    at: 115_000,
    bootId: 'boot-a',
    entries: after,
    monotonicMs: 16_000,
    presentPids: after.map((p) => p.pid),
    uptimeSeconds: 115,
  });
  expect(observed.intervalMs).toBe(15_000);
  expect(observed.top.map((p) => [p.pid, p.start, p.cpuCores])).toEqual([
    [7, '700', 7],
    [6, '600', 6],
    [5, '500', 5],
    [4, '400', 4],
    [3, '300', 3],
  ]);
  expect(observed.census).toEqual({
    kind: 'complete',
    presentPids: [1, 2, 3, 4, 5, 6, 7, 8],
    remainderMaxCores: 2,
    unknownPids: [8],
  });

  // Reaped child CPU never credits parent; >4096 PIDs degrades census to partial; monotonic delta caps intervalMs.
  const obs2 = createProcessObserver();
  await obs2.observe({
    at: 100_000,
    bootId: 'boot-a',
    entries: [entry(1, 0)],
    monotonicMs: 100_000,
    presentPids: [1],
    uptimeSeconds: 100,
  });
  const monCapped = await obs2.observe({
    at: 115_000,
    bootId: 'boot-a',
    entries: [entry(1, 5_000_000)],
    monotonicMs: 105_000,
    presentPids: [1],
    uptimeSeconds: 115,
  });
  expect(monCapped.intervalMs).toBe(5000);
  expect(monCapped.top[0]?.cpuCores).toBe(1);

  const overflow = await obs2.observe({
    at: 130_000,
    bootId: 'boot-a',
    entries: [entry(1, 105_000_000, { reapedCpuMicros: 100_000_000 })],
    monotonicMs: 120_000,
    presentPids: Array.from({ length: 4097 }, (_, i) => i + 1),
    uptimeSeconds: 130,
  });
  expect(overflow.top[0]?.cpuCores).toBe(0);
  expect(overflow.census).toEqual({ kind: 'partial' });
});

test('invalid timing, boot changes, backwards CPU, or identity changes cannot create a busy interval', async () => {
  for (const change of [
    { at: 145_000, monotonicMs: 115_000, uptimeSeconds: 115 },
    { at: 99_000, monotonicMs: 115_000, uptimeSeconds: 115 },
    { at: 115_000, monotonicMs: 115_000, uptimeSeconds: 1 },
    { at: 115_000, bootId: 'boot-b', monotonicMs: 115_000, uptimeSeconds: 115 },
    { at: 115_000, entries: [entry(1, 0)], monotonicMs: 115_000, uptimeSeconds: 115 },
    {
      at: 115_000,
      entries: [entry(1, 20_000_000, { kernelStart: 101 })],
      monotonicMs: 115_000,
      uptimeSeconds: 115,
    },
  ]) {
    const observer = createProcessObserver();
    // oxlint-disable-next-line no-await-in-loop -- sequential.
    await observer.observe({
      at: 100_000,
      bootId: 'boot-a',
      entries: [entry(1, 1_000_000)],
      monotonicMs: 100_000,
      presentPids: [1],
      uptimeSeconds: 100,
    });
    // oxlint-disable-next-line no-await-in-loop -- sequential.
    const invalid = await observer.observe({
      bootId: 'boot-a',
      entries: [entry(1, 20_000_000)],
      presentPids: [1],
      ...change,
    });
    expect(invalid.top).toEqual([]);
    expect(invalid.census).toMatchObject({ kind: 'complete', unknownPids: [1] });
  }
});

test('retains lifetime labels across prctl renames and transient unreadable gaps, resets on confirmed exec change, and preserves uint64 observationStart', async () => {
  const observer = createProcessObserver();
  let fallback = 'worker';
  let executable: string | null = null;
  let visible = true;
  const observe = (at: number) =>
    observer.observe({
      at,
      bootId: 'boot-a',
      entries: visible ? [entry(1, (at - 100_000) * 1000, { name: fallback })] : [],
      monotonicMs: at,
      nameOf: () => Promise.resolve(executable),
      presentPids: [1],
      uptimeSeconds: at / 1000,
    });

  await observe(100_000);
  expect((await observe(115_000)).top[0]?.name).toBe('worker');
  fallback = 'renamed-by-prctl';
  expect((await observe(130_000)).top[0]).toMatchObject({ cpuCores: 1, name: 'worker' });
  executable = 'actual-worker';
  expect((await observe(145_000)).top[0]?.name).toBe('worker');
  visible = false;
  await observe(160_000);
  visible = true;
  executable = null;
  expect((await observe(175_000)).top).toEqual([]);
  expect((await observe(190_000)).top[0]?.name).toBe('worker');
  executable = 'replacement';
  const replaced = await observe(205_000);
  expect(replaced.top).toEqual([]);
  expect(replaced.census).toMatchObject({ kind: 'complete', unknownPids: [1] });
  expect((await observe(220_000)).top[0]?.name).toBe('replacement');

  // Empty/oversized process names isolate only that PID and recover later.
  for (const invalidName of ['', 'x'.repeat(1025)]) {
    const obs = createProcessObserver();
    let name = invalidName;
    const step = (at: number) =>
      obs.observe({
        at,
        bootId: 'boot-a',
        entries: [entry(1, (at - 100_000) * 2000, { name }), entry(2, (at - 100_000) * 1000)],
        monotonicMs: at,
        nameOf: async () => null,
        presentPids: [1, 2],
        uptimeSeconds: at / 1000,
      });
    // oxlint-disable-next-line no-await-in-loop -- sequential.
    await step(100_000);
    // oxlint-disable-next-line no-await-in-loop -- sequential.
    const res = await step(115_000);
    expect(ProcessObservationSchema.safeParse(res).success).toBe(true);
    expect(res.top.map((p) => p.pid)).toEqual([2]);
    expect(res.census).toMatchObject({ kind: 'complete', unknownPids: [1] });
    name = 'valid-later';
    // oxlint-disable-next-line no-await-in-loop -- sequential.
    expect((await step(130_000)).top.find((p) => p.pid === 1)?.name).toBe('valid-later');
  }

  // Exact uint64 observationStart takes precedence over BSD kernelStart.
  const obsId = createProcessObserver();
  const stepId = (at: number, observationStart: string | null, kernelStart: number) =>
    obsId.observe({
      at,
      bootId: 'boot-a',
      entries: [entry(1, (at - 100_000) * 1000, { kernelStart, observationStart })],
      monotonicMs: at,
      presentPids: [1],
      uptimeSeconds: at / 1000,
    });
  await stepId(100_000, '18446744073709551614', 100);
  expect((await stepId(115_000, '18446744073709551614', 200)).top[0]).toMatchObject({
    cpuCores: 1,
    start: '18446744073709551614',
  });
  expect((await stepId(130_000, '18446744073709551615', 200)).top).toEqual([]);
  expect((await stepId(145_000, null, 200)).top).toEqual([]);
});

test('emits topByMemory on monotonic 1-minute cadence, sorts largest-first with PID ties, and reuses recorded names without mutating them', async () => {
  const observer = createProcessObserver();
  const observe = (at: number, monotonicMs: number) =>
    observer.observe({
      at,
      bootId: 'boot-a',
      entries: [entry(1, 0)],
      monotonicMs,
      presentPids: [1],
      uptimeSeconds: 100 + monotonicMs / 1000,
    });
  const carried: number[] = [];
  for (const [at, mon] of [
    [10_000_000, 0],
    [13_615_000, 15_000],
    [10_059_999, 59_999],
    [6_400_000, 60_000],
    [6_415_000, 75_000],
    [6_470_000, 130_000],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- sequential.
    if ((await observe(at, mon)).topByMemory !== undefined) {
      carried.push(mon);
    }
  }
  expect(carried).toEqual([0, 60_000, 130_000]);
  observer.reset();
  expect((await observe(6_480_000, 140_000)).topByMemory).toBeUndefined();

  // Top 5 identifiable holders largest first, ties by PID.
  const holders = [
    entry(9, 0, { rssBytes: 100 }),
    entry(8, 0, { rssBytes: 900 }),
    entry(7, 0, { kernelStart: null, rssBytes: 5000 }),
    entry(6, 0, { name: '', rssBytes: 4000 }),
    entry(5, 0, { rssBytes: 500 }),
    entry(4, 0, { rssBytes: 900 }),
    entry(3, 0, { rssBytes: 700 }),
    entry(2, 0, { rssBytes: 300 }),
    entry(1, 0, { rssBytes: 50 }),
  ];
  const ranked = await createProcessObserver().observe({
    at: 100_000,
    bootId: 'boot-a',
    entries: holders,
    monotonicMs: 1000,
    nameOf: async () => null,
    presentPids: holders.map((p) => p.pid),
    uptimeSeconds: 100,
  });
  expect(ranked.topByMemory?.map((p) => [p.pid, p.rssBytes, p.start])).toEqual([
    [4, 900, '400'],
    [8, 900, '800'],
    [3, 700, '300'],
    [5, 500, '500'],
    [2, 300, '200'],
  ]);
  expect(ProcessObservationSchema.parse(ranked)).toEqual(ranked);

  // Holders use recorded names without recording new ones, unless executable changed.
  const names = memoryProcessNames();
  const obsNames = createProcessObserver({ names });
  const executables: Record<number, string | null> = { 1: 'api-server', 2: 'postgres', 3: null };
  let accounting = 'kworker';
  const stepNames = (at: number) =>
    obsNames.observe({
      at,
      bootId: 'boot-a',
      entries: [
        entry(1, (at - 100_000) * 1000, { name: 'api', rssBytes: 1000 }),
        entry(2, 0, { rssBytes: 3000 }),
        entry(3, 0, { name: accounting, rssBytes: 2000 }),
      ],
      monotonicMs: at,
      nameOf: async (pid) => executables[pid] ?? null,
      presentPids: [1, 2, 3],
      uptimeSeconds: at / 1000,
    });
  expect((await stepNames(100_000)).topByMemory?.map((p) => p.name)).toEqual([
    'postgres',
    'kworker',
    'api-server',
  ]);
  expect(names.list()).toEqual([]);
  expect((await stepNames(115_000)).top.map((p) => p.name)).toEqual([
    'api-server',
    'postgres',
    'kworker',
  ]);
  const recorded = names.list();
  executables[1] = 'replacement';
  accounting = 'kworker/2';
  obsNames.reset();
  const changed = await stepNames(160_000);
  expect(changed.topByMemory?.map((p) => [p.pid, p.name])).toEqual([
    [2, 'postgres'],
    [3, 'kworker'],
    [1, 'replacement'],
  ]);
  expect(names.list()).toEqual(recorded);
});
