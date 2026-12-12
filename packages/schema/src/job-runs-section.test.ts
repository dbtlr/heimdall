import { describe, expect, test } from 'bun:test';

import { FUTURE_SAMPLE_TOLERANCE_MS } from './conditions.ts';
import { JobRunsSectionSchema, MAX_JOB_RUNS_PER_REPORT, takeJobRuns } from './job-runs-section.ts';
import type { JobRunsSection, SentJobRun } from './job-runs-section.ts';
import { ReportSchema } from './report.ts';
import { sample } from './testing.ts';

const report = (extra: { jobRuns?: unknown } = {}) => ({
  collector: { arch: 'x64', platform: 'linux', version: '0.12.0' },
  samples: [sample(1_792_800_000_000)],
  schemaVersion: 1,
  sentAt: 1_792_800_015_000,
  system: 'server-1',
  ...extra,
});

const FAILED: SentJobRun = {
  exitStatus: 1,
  finished: '2026-10-02T03:30:09Z',
  job: 'nightly-backup',
  started: '2026-10-02T03:30:00Z',
};
const SUCCEEDED: SentJobRun = {
  exitStatus: 0,
  finished: '2026-10-01T03:42:17Z',
  job: 'nightly-backup',
  output: { file: 'backup-2026-10-01.tar.gz', sizeBytes: 73_400_320 },
  started: '2026-10-01T03:30:00Z',
};

const ARRIVAL = Date.parse('2026-10-05T00:00:00Z');
const parsedRuns = (runs: unknown[]) => ReportSchema.safeParse(report({ jobRuns: { runs } }));
const at = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');
const nulls = (count: number) => Array.from({ length: count }, () => null);

describe('a Report', () => {
  test('carries job runs, allows omitting jobRuns, strips unknown future fields, and preserves order', () => {
    const jobRuns: JobRunsSection = {
      runs: [SUCCEEDED, FAILED, { ...FAILED, job: 'rotate-logs' }],
    };
    expect(ReportSchema.parse(report({ jobRuns })).jobRuns).toEqual(jobRuns);
    expect(JobRunsSectionSchema.parse(jobRuns)).toEqual(jobRuns);

    const parsed = ReportSchema.safeParse(report());
    expect(parsed.success).toBe(true);
    expect(parsed.data?.jobRuns).toBeUndefined();

    const fromNewerCollector = {
      ...SUCCEEDED,
      durationMs: 737_000,
      output: { ...SUCCEEDED.output, sha256: 'ab' },
    };
    expect(takeJobRuns([fromNewerCollector], ARRIVAL)).toEqual({ dropped: [], taken: [SUCCEEDED] });
    expect(takeJobRuns([FAILED, SUCCEEDED], ARRIVAL).taken).toEqual([FAILED, SUCCEEDED]);
  });

  test('deduplicates by key without letting an invalid run shadow a valid one', () => {
    const dup = takeJobRuns([FAILED, { ...FAILED, exitStatus: 0 }], ARRIVAL);
    expect(dup.taken).toEqual([FAILED]);
    expect(dup.dropped).toEqual([
      { job: FAILED.job, reason: expect.stringContaining('repeats'), started: FAILED.started },
    ]);

    const invalid = { ...FAILED, exitStatus: 256 };
    const shadowed = takeJobRuns([invalid, FAILED], ARRIVAL);
    expect(shadowed.taken).toEqual([FAILED]);
    expect(shadowed.dropped).toHaveLength(1);
  });

  test('drops non-object entries and only names string job/started metadata on drops', () => {
    const { dropped, taken } = takeJobRuns([null, 'backup', 7, [], SUCCEEDED], ARRIVAL);
    expect(taken).toEqual([SUCCEEDED]);
    expect(dropped).toEqual(Array.from({ length: 4 }, () => ({ reason: expect.any(String) })));

    const badMeta = takeJobRuns([{ job: 'Not A Name', started: 5 }], ARRIVAL);
    expect(badMeta.dropped).toEqual([
      { job: 'Not A Name', reason: expect.stringContaining('job') },
    ]);
  });

  test('enforces the 5-minute future tolerance on both started and finished timestamps and accepts year 0000', () => {
    const run = (started: number): SentJobRun => ({
      ...FAILED,
      finished: at(started),
      started: at(started),
    });
    const startEdge = run(ARRIVAL + FUTURE_SAMPLE_TOLERANCE_MS);
    const startOver = run(ARRIVAL + FUTURE_SAMPLE_TOLERANCE_MS + 1000);
    const startRes = takeJobRuns([startEdge, startOver], ARRIVAL);
    expect(startRes.taken).toEqual([startEdge]);
    expect(startRes.dropped).toEqual([
      { job: FAILED.job, reason: expect.stringContaining('5 minutes'), started: startOver.started },
    ]);

    const finEdge = {
      ...FAILED,
      finished: at(ARRIVAL + FUTURE_SAMPLE_TOLERANCE_MS),
      started: at(ARRIVAL),
    };
    const finOver = {
      ...finEdge,
      finished: at(ARRIVAL + FUTURE_SAMPLE_TOLERANCE_MS + 1000),
      job: 'other',
    };
    const finRes = takeJobRuns([finEdge, finOver], ARRIVAL);
    expect(finRes.taken).toEqual([finEdge]);
    expect(finRes.dropped).toEqual([
      { job: 'other', reason: expect.stringContaining('finishes'), started: finOver.started },
    ]);

    const endless = { ...FAILED, finished: '9999-12-31T23:59:59Z', started: at(ARRIVAL) };
    const soon = { ...FAILED, finished: at(ARRIVAL + 4 * 60_000), started: at(ARRIVAL) };
    expect(takeJobRuns([endless, soon], ARRIVAL).taken).toEqual([soon]);

    const ancient = {
      ...FAILED,
      finished: '0000-01-01T00:00:00Z',
      started: '0000-01-01T00:00:00Z',
    };
    expect(takeJobRuns([ancient], ARRIVAL).taken).toEqual([ancient]);
  });

  test('drops runs with invalid fields and strict schema rejects invalid or duplicate runs', () => {
    for (const change of [
      { exitStatus: 256 },
      { exitStatus: -1 },
      { exitStatus: 1.5 },
      { started: '2026-10-02T03:30:00.500Z' },
      { started: '2026-10-02T05:30:00+02:00' },
      { finished: '2026-10-02T03:29:59Z' },
      { finished: undefined },
      { job: undefined },
      { job: 'Not A Name' },
      { output: { file: 'out/backup.tar', sizeBytes: 1 } },
      { output: { file: '..', sizeBytes: 1 } },
      { output: { file: 'backup.tar', sizeBytes: -1 } },
    ]) {
      const { dropped, taken } = takeJobRuns([{ ...FAILED, ...change }], ARRIVAL);
      expect(taken).toEqual([]);
      expect(dropped).toHaveLength(1);
    }

    expect(JobRunsSectionSchema.safeParse({ runs: [{ ...FAILED, exitStatus: 256 }] }).success).toBe(
      false,
    );
    expect(JobRunsSectionSchema.safeParse({ runs: [FAILED, FAILED] }).success).toBe(false);
  });
});

describe('jobRuns envelope validation', () => {
  test('rejects malformed envelopes, caps at 1,000 entries, and forwards invalid entries to Hub', () => {
    for (const jobRuns of ['runs', null, { runs: 'x' }, {}]) {
      expect(ReportSchema.safeParse(report({ jobRuns })).success).toBe(false);
    }
    expect(parsedRuns(nulls(MAX_JOB_RUNS_PER_REPORT)).success).toBe(true);
    expect(parsedRuns(nulls(MAX_JOB_RUNS_PER_REPORT + 1)).success).toBe(false);

    const broken = { ...FAILED, exitStatus: 256 };
    expect(parsedRuns([broken, null]).data?.jobRuns).toEqual({ runs: [broken, null] });
  });
});
