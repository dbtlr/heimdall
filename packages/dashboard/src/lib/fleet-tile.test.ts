import { describe, expect, test } from 'bun:test';

import type { ConditionLevel } from '@heimdall/schema';

import type { Attention, AttentionFacts } from '../server/attention-types.ts';
import { cpuTraceLevel } from './fleet-tile.ts';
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
