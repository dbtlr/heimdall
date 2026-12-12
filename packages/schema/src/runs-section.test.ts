import { describe, expect, test } from 'bun:test';

import type { RunRecord } from './records.ts';
import { ReportSchema } from './report.ts';
import { mirrorRuns, RunsSectionSchema } from './runs-section.ts';
import type { RunsSection } from './runs-section.ts';
import { sample } from './testing.ts';

const FAILED: RunRecord = {
  exitStatus: 1,
  finished: '2026-10-02T03:30:09Z',
  started: '2026-10-02T03:30:00Z',
};
const SUCCEEDED: RunRecord = {
  exitStatus: 0,
  finished: '2026-10-01T03:42:17Z',
  output: { file: 'backup-2026-10-01.tar.gz', sizeBytes: 73_400_320 },
  started: '2026-10-01T03:30:00Z',
};

const report = (extra: { runs?: RunsSection; timeZone?: string } = {}) => ({
  collector: { arch: 'arm64', platform: 'darwin', version: '0.4.0' },
  samples: [sample(1_759_700_000_000)],
  schemaVersion: 1,
  sentAt: 1_759_700_015_000,
  system: 'laptop-1',
  ...extra,
});

const ARRIVAL = Date.parse('2026-10-02T04:00:00Z');
const mirrored = (section: RunsSection) => mirrorRuns(RunsSectionSchema.parse(section), ARRIVAL);

describe('a Report', () => {
  test('carries runs, overBudget markers, and optional absence', () => {
    const runs = {
      jobs: [{ job: 'backup', latestRun: FAILED, latestSuccess: SUCCEEDED }],
      unreadable: [],
    };
    expect(ReportSchema.parse(report({ runs })).runs).toEqual(runs);
    expect(ReportSchema.parse(report({ runs: { overBudget: { bytes: 3_000_000 } } })).runs).toEqual(
      { overBudget: { bytes: 3_000_000 } },
    );

    const parsed = ReportSchema.parse(report());
    expect(parsed.runs).toBeUndefined();
    expect(parsed.timeZone).toBeUndefined();
  });

  test('carries valid time zones and drops malformed time zones without failing the Report', () => {
    for (const timeZone of [
      'America/New_York',
      'UTC',
      'Etc/GMT+5',
      'America/Argentina/ComodRivadavia',
    ]) {
      expect(ReportSchema.parse(report({ timeZone })).timeZone).toBe(timeZone);
    }
    for (const timeZone of ['', 'America/New York', 'Europe/Paris\n', 'x'.repeat(65)]) {
      const parsed = ReportSchema.safeParse(report({ timeZone }));
      expect(parsed.success).toBe(true);
      expect(parsed.data?.timeZone).toBeUndefined();
    }
  });
});

describe('the runs a Hub mirrors', () => {
  test('mirrors latest runs, drops unknown future fields, deduplicates, and honors overBudget', () => {
    expect(
      mirrored({
        jobs: [
          { job: 'backup', latestRun: FAILED, latestSuccess: SUCCEEDED },
          { job: 'rotate', latestRun: FAILED, latestSuccess: null },
        ],
        unreadable: ['sync'],
      }),
    ).toEqual({
      jobs: [
        { job: 'backup', latestRun: FAILED, latestSuccess: SUCCEEDED },
        { job: 'rotate', latestRun: FAILED, latestSuccess: null },
      ],
      unreadable: ['sync'],
    });

    const fromNewerCollector = {
      ...SUCCEEDED,
      durationMs: 737_000,
      output: { ...SUCCEEDED.output, sha256: 'ab' },
    };
    expect(
      mirrored({
        jobs: [
          {
            job: 'backup',
            latestRun: fromNewerCollector,
            latestSuccess: fromNewerCollector,
          },
        ],
        unreadable: [],
      }),
    ).toEqual({
      jobs: [{ job: 'backup', latestRun: SUCCEEDED, latestSuccess: SUCCEEDED }],
      unreadable: [],
    });

    expect(
      mirrored({
        jobs: [
          { job: 'backup', latestRun: SUCCEEDED, latestSuccess: SUCCEEDED },
          { job: 'backup', latestRun: FAILED, latestSuccess: SUCCEEDED },
        ],
        unreadable: [],
      }),
    ).toEqual({
      jobs: [{ job: 'backup', latestRun: FAILED, latestSuccess: SUCCEEDED }],
      unreadable: [],
    });

    expect(
      mirrored({
        jobs: [{ job: 'backup', latestRun: FAILED, latestSuccess: null }],
        unreadable: ['backup', 'sync', 'sync'],
      }),
    ).toEqual({
      jobs: [{ job: 'backup', latestRun: FAILED, latestSuccess: null }],
      unreadable: ['sync'],
    });

    expect(mirrored({ overBudget: { bytes: 3_000_000 } })).toEqual({
      overBudget: { bytes: 3_000_000 },
    });
  });

  test('marks jobs with unreadable runs or timestamps past the 5-minute future tolerance as unreadable', () => {
    for (const runs of [
      { latestRun: { ...FAILED, exitStatus: 300 }, latestSuccess: SUCCEEDED },
      { latestRun: FAILED, latestSuccess: { started: 'yesterday' } },
      {
        latestRun: {
          exitStatus: 0,
          finished: '2026-10-02T04:05:02Z',
          started: '2026-10-02T04:05:01Z',
        },
        latestSuccess: null,
      },
      {
        latestRun: {
          exitStatus: 0,
          finished: '2026-10-02T04:05:01Z',
          started: '2026-10-02T03:59:00Z',
        },
        latestSuccess: null,
      },
      {
        latestRun: FAILED,
        latestSuccess: {
          exitStatus: 0,
          finished: '2026-10-02T04:05:02Z',
          started: '2026-10-02T04:05:01Z',
        },
      },
    ]) {
      expect(mirrored({ jobs: [{ job: 'backup', ...runs }], unreadable: [] })).toEqual({
        jobs: [],
        unreadable: ['backup'],
      });
    }

    const atTolerance = {
      exitStatus: 0,
      finished: '2026-10-02T04:05:00Z',
      started: '2026-10-02T04:05:00Z',
    };
    expect(
      mirrored({
        jobs: [{ job: 'backup', latestRun: atTolerance, latestSuccess: atTolerance }],
        unreadable: [],
      }),
    ).toEqual({
      jobs: [{ job: 'backup', latestRun: atTolerance, latestSuccess: atTolerance }],
      unreadable: [],
    });
  });
});
