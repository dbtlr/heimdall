import { describe, expect, test } from 'bun:test';

import type { ProcessObservation } from './process-observation.ts';
import { ReportSchema, VitalsSampleSchema } from './report.ts';
import type { Report } from './report.ts';
import { sample } from './testing.ts';

const report = (): Report => ({
  collector: { arch: 'arm64', platform: 'darwin', version: '0.1.0' },
  samples: [sample(1_759_700_000_000), sample(1_759_700_015_000)],
  schemaVersion: 1,
  sentAt: 1_759_700_030_000,
  system: 'laptop-1',
});

test('process evidence preserves bounded CPU/memory readings, drops unknown fields, and discards malformed evidence alone', () => {
  const processes = {
    bootId: 'boot-a',
    census: { kind: 'complete', presentPids: [42], remainderMaxCores: 0, unknownPids: [] },
    intervalMs: 15_000,
    top: [{ cpuCores: 1.5, name: 'bun', pid: 42, rssBytes: 1024, start: '1234' }],
  } satisfies ProcessObservation;
  expect(VitalsSampleSchema.parse({ ...sample(0), processes }).processes).toEqual(processes);
  const holder = { name: 'postgres', pid: 7, rssBytes: 4096, start: '99' };
  const withMemory = { ...processes, topByMemory: [holder] };
  expect(VitalsSampleSchema.parse({ ...sample(0), processes: withMemory }).processes).toEqual(
    withMemory,
  );
  for (const topByMemory of [
    Array.from({ length: 6 }, (_, i) => ({ ...holder, pid: i + 1 })),
    [holder, holder],
  ]) {
    const parsed = VitalsSampleSchema.parse({
      ...sample(0),
      processes: { ...processes, topByMemory },
    });
    expect(parsed.processes).toBeUndefined();
    expect(parsed.memory).toEqual(sample(0).memory);
  }
  for (const invalid of [
    { ...processes, intervalMs: 15_001 },
    { ...processes, top: Array.from({ length: 6 }, () => processes.top[0]) },
    { ...processes, top: [processes.top[0], processes.top[0]] },
    { ...processes, census: { ...processes.census, presentPids: [] } },
    { ...processes, census: { ...processes.census, unknownPids: [99] } },
    { ...processes, census: { ...processes.census, unknownPids: [42] } },
    {
      ...processes,
      census: { ...processes.census, presentPids: Array.from({ length: 4097 }, () => 1) },
    },
  ]) {
    const parsed = VitalsSampleSchema.parse({ ...sample(0), processes: invalid });
    expect(parsed.processes).toBeUndefined();
    expect(parsed.cpu).toEqual(sample(0).cpu);
  }

  const partial = {
    bootId: 'boot-a',
    census: { kind: 'partial' },
    intervalMs: 15_000,
    top: [],
  } satisfies ProcessObservation;
  expect(
    VitalsSampleSchema.parse({
      ...sample(0),
      processes: { ...partial, laterField: [{ name: 'postgres', pid: 7 }] },
    }).processes,
  ).toEqual(partial);
});

test('optional memory pressure and logical CPU counts drop unknown/invalid values without costing a Report', () => {
  const pressures: NonNullable<Report['samples'][number]['memory']['pressure']>[] = [
    'normal',
    'warning',
    'critical',
  ];
  for (const pressure of pressures) {
    const reading = { ...sample(0), memory: { ...sample(0).memory, pressure } };
    expect(VitalsSampleSchema.parse(reading).memory).toEqual(reading.memory);
  }
  expect(VitalsSampleSchema.parse(sample(0))).toEqual(sample(0));
  expect(
    VitalsSampleSchema.parse({ ...sample(0), memory: { ...sample(0).memory, pressure: 'future' } })
      .memory.pressure,
  ).toBeUndefined();

  for (const cores of [
    undefined,
    1,
    8,
    65_536,
    65_537,
    2 ** 31,
    0,
    -1,
    1.5,
    '8',
    null,
    Infinity,
    NaN,
  ]) {
    const parsed = ReportSchema.parse({
      ...report(),
      samples: [{ ...sample(0), cpu: { busyPercent: 20, cores } }],
    });
    expect(parsed.samples[0]?.cpu.busyPercent).toBe(20);
    expect(parsed.samples[0]?.cpu.cores).toBe(
      cores === 1 || cores === 8 || cores === 65_536 ? cores : undefined,
    );
  }
});

const withSample = (override: object) => ({
  ...report(),
  samples: [{ ...sample(1_759_700_000_000), ...override }],
});

describe('a Report', () => {
  test('handles sleeps flag and drops unknown future fields', () => {
    expect(ReportSchema.parse({ ...report(), sleeps: true }).sleeps).toBe(true);
    expect(ReportSchema.parse(report()).sleeps).toBeUndefined();

    const badSleeps = ReportSchema.safeParse({ ...report(), sleeps: 'yes' });
    expect(badSleeps.success).toBe(true);
    expect(badSleeps.data?.sleeps).toBeUndefined();
    expect(badSleeps.data?.samples).toEqual(report().samples);

    const fromNewerCollector = {
      ...report(),
      collector: { ...report().collector, build: 'abc123' },
      samples: [
        {
          ...sample(1_759_700_000_000),
          disks: [{ ...sample(0).disks[0], fsType: 'apfs' }],
          swap: { usedBytes: 0 },
        },
      ],
      sessions: [{ harness: 'claude' }],
    };
    expect(ReportSchema.parse(fromNewerCollector)).toEqual({
      ...report(),
      samples: [sample(1_759_700_000_000)],
    });
  });

  test('accepts 1000 samples and tolerates normal OS jitter and clock adjustments', () => {
    const samples = Array.from({ length: 1000 }, (_, i) => sample(1_759_700_000_000 + i * 15_000));
    expect(ReportSchema.safeParse({ ...report(), samples }).success).toBe(true);

    for (const override of [
      { memory: { totalBytes: 34_359_738_368, usedBytes: 35e9 } },
      { disks: [{ mount: '/', totalBytes: 1, usedBytes: 2 }] },
      { cpu: { busyPercent: 100.2 } },
      { collector: { cpuPercent: 100.3, rssBytes: 41_943_040 } },
    ]) {
      expect(
        ReportSchema.safeParse({
          ...report(),
          samples: [{ ...sample(1_759_700_000_000), ...override }],
        }).success,
      ).toBe(true);
    }

    expect(ReportSchema.safeParse({ ...report(), sentAt: 1_759_699_990_000 }).success).toBe(true);
  });

  test('rejects invalid schema versions, system names, platforms, sample counts, ordering, and values', () => {
    const { uptimeSeconds: _omitted, ...withoutUptime } = sample(1_759_700_000_000);

    for (const input of [
      { ...report(), schemaVersion: 2 },
      { ...report(), system: 'LAPTOP_1' },
      { ...report(), system: 'db-' },
      { ...report(), collector: { ...report().collector, platform: 'win32' } },
      { ...report(), samples: [] },
      {
        ...report(),
        samples: Array.from({ length: 1001 }, (_, i) => sample(1_759_700_000_000 + i)),
      },
      { ...report(), samples: [sample(1_759_700_000_000), sample(1_759_700_000_000)] },
      { ...report(), samples: [sample(1_759_700_015_000), sample(1_759_700_000_000)] },
      withSample({ t: 1_759_700_000_000.5 }),
      withSample({ disks: [] }),
      withSample({ cpu: { busyPercent: -1 } }),
      withSample({ memory: { totalBytes: 34_359_738_368, usedBytes: 1.5 } }),
      withSample({ load: [-0.1, 0.9, 0.7] }),
      { ...report(), samples: [withoutUptime] },
      withSample({ t: 8_640_000_000_000_001 }),
    ]) {
      expect(ReportSchema.safeParse(input).success).toBe(false);
    }
  });
});
