import { expect, test } from 'bun:test';

import type { ConditionDetail } from '../server/condition-detail-types.ts';
import { conditionDetailView } from './condition-detail.ts';

const NOW = Date.UTC(2026, 11, 18, 14, 20);

// A cleared occurrence, so it reads only the fields every kind shares.
const detail = (kind: ConditionDetail['kind'], subject: string): ConditionDetail => ({
  attention: undefined,
  clearedAt: NOW,
  delivery: { alerts: [], failingSince: undefined, silencedUntil: undefined },
  from: NOW - 86_400_000,
  id: '1',
  kind,
  latestAt: NOW,
  latestReason: '',
  level: 'alert',
  limits: undefined,
  memoryHolders: undefined,
  packages: undefined,
  platform: 'linux',
  raisedAt: NOW - 3_000_000,
  series: undefined,
  subject,
  system: 'studio-1',
  to: NOW,
  transitions: [],
  vitals: undefined,
});

test('a Job Condition opens its job’s runs, and other kinds name no job', () => {
  for (const kind of ['job_failing', 'job_overdue'] as const) {
    expect(conditionDetailView(detail(kind, 'backup'), NOW).jobRuns).toEqual({
      name: 'backup',
      system: 'studio-1',
    });
  }
  expect(conditionDetailView(detail('service_down', 'relay'), NOW).jobRuns).toBeUndefined();
});
