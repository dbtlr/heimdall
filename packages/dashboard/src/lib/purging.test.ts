import { expect, test } from 'bun:test';

import type { SystemPurge } from '../server/collectors-types.ts';
import { byText, historyTexts, isPurging, purgeOf, sessionsText } from './purging.ts';

const NOW = Date.UTC(2026, 11, 23, 22, 36);
const HOUR = 3_600_000;

const purge = (over: Partial<SystemPurge> = {}): SystemPurge => ({
  at: NOW - HOUR,
  by: { kind: 'device', name: 'Desk Firefox' },
  id: '9',
  outcome: 'applied',
  reason: undefined,
  system: 'build-2',
  ...over,
});
const readWith = (...purges: SystemPurge[]) => ({
  collectors: [],
  newSystemCodes: [],
  now: NOW,
  purged: [],
  purges,
  retired: [],
});

const isPurgingWith = (startedId: string | undefined, ...purges: SystemPurge[]) =>
  isPurging(readWith(...purges), { startedId, system: 'build-2' });

test('a purge is spoken of for a day, and for as long as it runs', () => {
  expect(purgeOf(readWith(purge()), 'build-2')?.id).toBe('9');
  expect(purgeOf(readWith(purge()), 'laptop-1')).toBeUndefined();
  const old = { at: NOW - 25 * HOUR };
  expect(purgeOf(readWith(purge(old)), 'build-2')).toBeUndefined();
  expect(purgeOf(readWith(purge({ ...old, outcome: 'running' })), 'build-2')?.id).toBe('9');
});

test('a System is being purged while a read says so, or is older than the purge asked for', () => {
  expect(isPurgingWith(undefined)).toBe(false);
  expect(isPurgingWith(undefined, purge({ outcome: 'running' }))).toBe(true);
  expect(isPurgingWith('10')).toBe(true);
  expect(isPurgingWith('10', purge({ id: '9' }))).toBe(true);
  expect(isPurgingWith('10', purge({ id: '10' }))).toBe(false);
  // A page left open past the day in which it speaks of that purge.
  expect(isPurgingWith('10', purge({ at: NOW - 25 * HOUR, id: '10' }))).toBe(false);
});

test('a cost with unpriced requests is a least, and none at all has no price', () => {
  const kept = { bytes: 1, costUsd: 214.8, files: 1, sessions: 96, unpricedRequests: 0 };
  expect(sessionsText(kept)).toBe('96 Sessions and their $214.80 list-price cost');
  expect(sessionsText({ ...kept, unpricedRequests: 2 })).toBe(
    '96 Sessions and their list-price cost, at least $214.80',
  );
  expect(sessionsText({ ...kept, costUsd: 0, sessions: 1, unpricedRequests: 2 })).toBe(
    '1 Session, without a list price',
  );
});

test('what goes leaves out what the System has none of, and names who holds a lock', () => {
  const none = {
    conditions: 0,
    from: null,
    harnessProcesses: 0,
    jobRuns: 0,
    rawVitals: { processReadings: 0, samples: 0 },
    records: 0,
    rollups: { disk: 0, processes: 0, vitals: 0 },
    serviceStops: 0,
    settings: [],
    to: null,
  };
  const limit = { area: 'conditions', field: 'disk.alert', manager: null, value: 95 };
  expect(historyTexts(none)).toEqual([]);
  expect(
    historyTexts({
      ...none,
      conditions: 38,
      jobRuns: 1204,
      records: 12,
      serviceStops: 17,
      settings: [limit, { ...limit, field: 'disk.warning' }],
    }),
  ).toEqual([
    '38 Conditions and their history',
    '1,204 job runs and 17 Service stops',
    'Its records and 2 Condition limits of its own',
  ]);
  expect(historyTexts({ ...none, settings: [{ ...limit, manager: 'deploy-agent' }] })).toEqual([
    '1 Condition limit of its own, with the lock of deploy-agent',
  ]);
});

test('who made a change is a name, or where the local CLI runs', () => {
  expect(byText({ kind: 'device', name: 'Desk Firefox' })).toBe('by Desk Firefox');
  expect(byText({ kind: 'cli', name: null })).toBe('on the Hub’s System');
});
