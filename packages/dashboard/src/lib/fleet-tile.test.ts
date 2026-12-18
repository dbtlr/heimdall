import { describe, expect, test } from 'bun:test';

import type { ConditionLevel } from '@heimdall/schema';

import type { Attention, AttentionFacts } from '../server/attention-types.ts';
import type { TileGlance } from '../server/home-types.ts';
import { rowStatus } from './fleet-board.ts';
import { cpuTraceLevel, tileStatus } from './fleet-tile.ts';
import type { SystemTile } from './fleet-tile.ts';

const NOW = Date.UTC(2026, 9, 6, 16, 0);

type ConditionFacts = Exclude<AttentionFacts, { kind: 'checks_missing' | 'file_unreadable' }>;

const condition = (facts: ConditionFacts, level: ConditionLevel, subject = ''): Attention => ({
  ...facts,
  checkedAt: NOW,
  conditionId: `condition-${facts.kind}`,
  evidence: 'current',
  firstDetected: NOW,
  level,
  subject,
  system: 'server-1',
  unpaired: false,
});

const JOB_FAILING = condition(
  {
    job: undefined,
    kind: 'job_failing',
    latestRun: { exitStatus: 3, finished: NOW - 60_000, started: NOW - 120_000 },
    reason: 'backup exited with status 3.',
  },
  'alert',
  'backup',
);

const HIGH_CPU = condition({ kind: 'high_cpu', reason: 'CPU busy above 90%.' }, 'warning');

// A reporting System's tile whose worst level is the failing job's alert.
const tile = (items: Attention[]): SystemTile => ({
  asleep: false,
  items,
  lane: {
    lastSeenAt: NOW,
    latest: { cpuBusyPercent: 12, disks: [], memoryUsedPercent: 40, t: NOW },
    name: 'server-1',
    silencedUntil: undefined,
    sleeps: false,
    status: 'needs_you',
  },
  level: 'alert',
});

describe('cpuTraceLevel', () => {
  test('a failing job leaves the CPU trace neutral though it makes the System an alert', () => {
    expect(cpuTraceLevel(tile([JOB_FAILING]))).toBeUndefined();
  });

  test('a High CPU Condition gives the CPU trace its own level, not the System worst', () => {
    expect(cpuTraceLevel(tile([JOB_FAILING, HIGH_CPU]))).toBe('warning');
  });
});

// A quiet tile: a paired System heard from now, with one Service up and no
// open item, changed by `lane` and `asleep`.
const plainTile = (
  lane: Partial<TileGlance> = {},
  { asleep = false, items = [] }: { asleep?: boolean; items?: Attention[] } = {},
): SystemTile<TileGlance> => ({
  asleep,
  items,
  lane: {
    cpu: [],
    gaps: [],
    lastSeenAt: NOW,
    latest: { cpuBusyPercent: 12, disks: [], memoryUsedPercent: 40, t: NOW },
    name: 'server-1',
    services: { total: 1, unknown: 0, up: 1 },
    silencedUntil: undefined,
    sleeps: false,
    status: 'up',
    ...lane,
  },
  level: items.some((item) => item.level === 'alert') ? 'alert' : undefined,
});

describe('tileStatus', () => {
  test('a quiet System is healthy only with a current Report and every Service known, as its Fleet row says', () => {
    const row = (current: boolean, unknown: number) =>
      rowStatus({
        asleep: false,
        lastSeenAt: NOW,
        latest: { current },
        open: { alert: 0, warning: 0 },
        services: { unknown },
      });
    expect(tileStatus(plainTile(), NOW)).toEqual({ mark: 'up', words: 'Healthy' });
    expect(tileStatus(plainTile({ lastSeenAt: NOW - 5 * 60_000 }), NOW)).toEqual(row(false, 0));
    expect(tileStatus(plainTile({ services: { total: 2, unknown: 1, up: 1 } }), NOW)).toEqual(
      row(true, 1),
    );
    expect(row(false, 0)).toEqual({ mark: 'unknown', words: 'Not reporting' });
    expect(row(true, 1)).toEqual({ mark: 'unknown', words: '1 Service unknown' });
  });

  test('a System with a lastSeenAt but no Vitals sample is not reporting', () => {
    expect(tileStatus(plainTile({ latest: undefined }), NOW)).toEqual({
      mark: 'unknown',
      words: 'Not reporting',
    });
  });

  test('no Report yet, asleep for how long, and unpaired keep their words', () => {
    expect(
      tileStatus(
        plainTile({ lastSeenAt: undefined, latest: undefined, status: 'never_seen' }),
        NOW,
      ),
    ).toEqual({ mark: 'unknown', words: 'No Report yet' });
    expect(
      tileStatus(
        plainTile(
          { lastSeenAt: NOW - 20 * 3_600_000, sleeps: true, status: 'asleep' },
          { asleep: true },
        ),
        NOW,
      ),
    ).toEqual({ mark: 'asleep', words: 'Asleep 20 h' });
    expect(tileStatus(plainTile({ lastSeenAt: NOW - 3_600_000, status: 'unpaired' }), NOW)).toEqual(
      { mark: 'unknown', words: 'Unpaired' },
    );
  });

  test('an open alert outranks every coverage state', () => {
    expect(
      tileStatus(plainTile({ lastSeenAt: NOW - 5 * 60_000 }, { items: [JOB_FAILING] }), NOW).mark,
    ).toBe('alert');
  });
});
