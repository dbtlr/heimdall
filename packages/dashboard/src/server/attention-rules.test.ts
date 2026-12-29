import { describe, expect, test } from 'bun:test';

import type { RebootObservation, UpdateManager } from '@heimdall/schema';

import { hotProcessFacts, updateFacts } from './attention.ts';
import type { ConditionRow, Held } from './attention.ts';

const NOW = Date.UTC(2026, 9, 6, 12);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const held = (parts: Partial<Held> = {}): Held => ({
  checks: undefined,
  clockOffsetAt: undefined,
  conditions: [],
  jobRuns: new Map(),
  lastSeenAt: undefined,
  reboot: undefined,
  rebootUnreadable: false,
  records: [],
  runSet: undefined,
  sample: undefined,
  sleeps: false,
  storedOf: () => undefined,
  unreadableUpdates: new Set(),
  updateManagers: [],
  ...parts,
});

const row = (kind: string, subject: string): ConditionRow => ({
  id: '1',
  kind,
  latest_at: new Date(NOW),
  latest_reason: 'the Hub reason',
  level: 'warning',
  raised_at: new Date(NOW - HOUR),
  subject,
  system: 'server-1',
});

const sampleAt = (t: number, process_coverage: unknown) => ({
  sample: {
    cpu_known: true,
    disks: [],
    memory_known: true,
    process_coverage,
    system: 'server-1',
    t: new Date(t),
  },
});

const rebootAvailable = (required: boolean, observedAt = NOW): RebootObservation => ({
  kind: 'available',
  observedAt,
  required,
});

const manager = (
  observedAt: number,
  result: UpdateManager['result'],
  name = 'apt',
): UpdateManager =>
  ({ installation: 'system', manager: name, observedAt, result }) as UpdateManager;

const updatesAvailable = (metadataAt: number | null, count = 1): UpdateManager['result'] => ({
  kind: 'available',
  metadataAt,
  updates: Array.from({ length: count }, () => ({
    available: '2',
    installed: '1',
    name: 'openssl',
    security: null,
  })),
});

describe('attention evidence rules', () => {
  test('hotProcessFacts judges coverage and the 2-hour sample freshness boundary', () => {
    const SUBJECT = JSON.stringify(['boot-1', 42, '123', 'compiler']);
    const judge = (parts: Partial<Held>) =>
      hotProcessFacts(held(parts), row('hot_process', SUBJECT), NOW);

    expect(judge(sampleAt(NOW, { [SUBJECT]: true }))).toEqual({
      checkedAt: NOW,
      evidence: 'current',
      facts: { kind: 'hot_process', reason: 'the Hub reason' },
    });
    for (const coverage of [{ [SUBJECT]: false }, { other: true }, null, undefined]) {
      expect(judge(sampleAt(NOW, coverage)).evidence).toBe('unknown');
    }
    expect(judge(sampleAt(NOW - 2 * HOUR, { [SUBJECT]: true })).evidence).toBe('current');
    expect(judge(sampleAt(NOW - 2 * HOUR - 1, { [SUBJECT]: true })).evidence).toBe('old');
    expect(judge({})).toMatchObject({ checkedAt: undefined, evidence: 'old' });
  });

  test('updateFacts for reboot_required judges freshness, clock tolerance, and availability', () => {
    const judge = (reboot: RebootObservation | undefined) =>
      updateFacts(held({ reboot }), row('reboot_required', ''), NOW);

    expect(judge(rebootAvailable(true, NOW - MINUTE))).toEqual({
      checkedAt: NOW - MINUTE,
      evidence: 'current',
      facts: { kind: 'reboot_required', reason: 'the Hub reason' },
    });
    expect(judge(rebootAvailable(true, NOW - DAY)).evidence).toBe('current');
    expect(judge(rebootAvailable(false)).evidence).toBe('unknown');
    expect(judge({ kind: 'unavailable', observedAt: NOW, reason: 'denied' }).evidence).toBe(
      'unknown',
    );
    expect(judge(rebootAvailable(true, NOW - DAY - 1)).evidence).toBe('old');
    expect(judge(rebootAvailable(true, NOW + 5 * MINUTE + 1)).evidence).toBe('old');
    expect(judge(undefined)).toMatchObject({ checkedAt: undefined, evidence: 'old' });
  });

  test('updateFacts for pending_update is current within 24h query and 7d metadata edges', () => {
    const judge = (...updateManagers: UpdateManager[]) =>
      updateFacts(held({ updateManagers }), row('pending_update', '["apt","system"]'), NOW);

    expect(judge(manager(NOW - HOUR, updatesAvailable(NOW)))).toEqual({
      checkedAt: NOW - HOUR,
      evidence: 'current',
      facts: { kind: 'pending_update', reason: 'the Hub reason' },
    });
    expect(judge(manager(NOW - DAY, updatesAvailable(NOW))).evidence).toBe('current');
    expect(judge(manager(NOW, updatesAvailable(NOW - 7 * DAY))).evidence).toBe('current');
  });

  test('updateFacts for pending_update is old past query/metadata/clock edges or when unmatched', () => {
    const judge = (...updateManagers: UpdateManager[]) =>
      updateFacts(held({ updateManagers }), row('pending_update', '["apt","system"]'), NOW);

    expect(judge(manager(NOW - DAY - 1, updatesAvailable(NOW))).evidence).toBe('old');
    expect(judge(manager(NOW, updatesAvailable(NOW - 7 * DAY - 1))).evidence).toBe('old');
    expect(judge(manager(NOW, updatesAvailable(null))).evidence).toBe('old');
    expect(judge(manager(NOW + 5 * MINUTE + 1, updatesAvailable(NOW))).evidence).toBe('old');
    expect(judge()).toMatchObject({ checkedAt: undefined, evidence: 'old' });
    expect(judge(manager(NOW, updatesAvailable(NOW), 'brew'))).toMatchObject({
      checkedAt: undefined,
      evidence: 'old',
    });
  });

  test('updateFacts for pending_update is unknown when fresh query has no updates or failed', () => {
    const judge = (...updateManagers: UpdateManager[]) =>
      updateFacts(held({ updateManagers }), row('pending_update', '["apt","system"]'), NOW);

    expect(judge(manager(NOW, updatesAvailable(NOW, 0))).evidence).toBe('unknown');
    expect(judge(manager(NOW, { kind: 'unavailable', reason: 'no network' })).evidence).toBe(
      'unknown',
    );
  });
});
