import { expect, test } from 'bun:test';

import type { CollectorRow, CollectorsRead } from '../server/collectors-types.ts';
import {
  collectorGroups,
  collectorState,
  collectorsSummary,
  firstReportText,
  leadReason,
  rowDetail,
  rowStatus,
  selection,
} from './collectors.ts';
import { phraseText } from './phrase.ts';
import type { Phrase } from './phrase.ts';

const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const MINUTE = 60_000;
const text = (phrase: Phrase | undefined) =>
  phrase === undefined ? '' : phraseText(phrase, 'UTC');

const condition = (minutesAgo: number, reason = 'test') => ({
  id: '1',
  latestAt: NOW - minutesAgo * MINUTE,
  level: 'alert' as const,
  raisedAt: NOW - minutesAgo * MINUTE,
  reason,
});

// A paired System reporting 20 s ago, unless `over` says otherwise.
const row = (name: string, over: Partial<CollectorRow> = {}): CollectorRow => ({
  arch: 'arm64',
  clockOffsetAt: NOW - 20_000,
  clockOffsetMs: 200,
  firstReport: { at: NOW - 60 * MINUTE, kind: 'at' },
  lastReportAt: NOW - 20_000,
  lastSeenAt: NOW - 20_000,
  name,
  pairedAt: NOW - 60 * MINUTE,
  pairingId: '1',
  platform: 'linux',
  rejected: undefined,
  replacementExpiresAt: undefined,
  replacementId: undefined,
  silencedUntil: undefined,
  sleeps: false,
  spool: { bytes: 0, oldestAt: undefined },
  stale: undefined,
  version: '0.19.0',
  ...over,
});

const unpaired = (name: string, lastReportAt: number | undefined): CollectorRow =>
  row(name, {
    firstReport: undefined,
    lastReportAt,
    lastSeenAt: lastReportAt,
    pairedAt: undefined,
  });

const read = (collectors: CollectorRow[], codes: string[] = []): CollectorsRead => ({
  collectors,
  newSystemCodes: codes.map((system, i) => ({
    expiresAt: NOW + (i + 2) * MINUTE,
    id: String(i + 1),
    system,
  })),
  now: NOW,
});

test('the Hub’s open Stale System Condition makes a System stale, whatever else holds', () => {
  expect(collectorState(row('build-1', { stale: condition(25) }), NOW)).toBe('stale');
  // A sleeping System quiet for days is stale only once the Hub says so.
  const sleeper = {
    lastReportAt: NOW - 3 * 1440 * MINUTE,
    lastSeenAt: NOW - 3 * 1440 * MINUTE,
    sleeps: true,
  };
  expect(collectorState(row('laptop-1', sleeper), NOW)).toBe('asleep');
  expect(collectorState(row('laptop-1', { ...sleeper, stale: condition(1) }), NOW)).toBe('stale');
});

test('a quiet always-on System the Hub has not judged stale, as after an outage, is quiet, never stale or reporting', () => {
  const quiet = row('server-2', { lastReportAt: NOW - 30 * MINUTE, lastSeenAt: NOW - 30 * MINUTE });
  expect(collectorState(quiet, NOW)).toBe('quiet');
  expect(text(rowStatus(quiet, NOW).words)).toBe('Quiet since 11:30');
  expect(rowStatus(quiet, NOW).mark).toBe('unknown');
  expect(text(rowDetail(quiet, NOW))).toBe('Not judged stale by the Hub · Reported 30 min ago');
});

test('Last seen alone never counts as an accepted Report', () => {
  // A rejected Report moved Last seen; no Report was accepted since pairing.
  const fresh = row('pi-1', {
    firstReport: { kind: 'pending' },
    lastReportAt: undefined,
    lastSeenAt: NOW - 2 * MINUTE,
    pairedAt: NOW - 12 * MINUTE,
    rejected: condition(2, 'unsupported version 0.21.0'),
    version: undefined,
  });
  expect(collectorState(fresh, NOW)).toBe('awaiting');
  expect(text(rowStatus(fresh, NOW).words)).toBe('Awaiting first Report');
  expect(text(rowDetail(fresh, NOW))).toBe('Paired 12 min ago · Report rejected 2 min ago');
  expect(text(leadReason(fresh, NOW))).toBe(
    'Report rejected 2 min ago: unsupported version 0.21.0.',
  );
  // Reported long ago, seen just now: quiet, not reporting.
  const seen = row('server-2', { lastReportAt: NOW - 20 * MINUTE, lastSeenAt: NOW - 10_000 });
  expect(collectorState(seen, NOW)).toBe('quiet');
});

test('sleep is inferred from a System that sleeps and has been quiet, and says so', () => {
  const laptop = row('laptop-1', {
    lastReportAt: NOW - 4 * 60 * MINUTE - 48 * MINUTE,
    lastSeenAt: NOW - 4 * 60 * MINUTE - 48 * MINUTE,
    sleeps: true,
    spool: { bytes: 18 * 1024 * 1024, oldestAt: NOW - 5 * 60 * MINUTE },
  });
  expect(collectorState(laptop, NOW)).toBe('asleep');
  expect(rowStatus(laptop, NOW).mark).toBe('asleep');
  expect(text(rowStatus(laptop, NOW).words)).toBe('Quiet since 07:12');
  expect(text(rowDetail(laptop, NOW))).toBe('Inferred: it sleeps · 18 MiB transcripts waiting');
});

test('a replacement code shows on the reporting System it replaces, not among new Systems', () => {
  const server = row('server-1', { replacementExpiresAt: NOW + 8 * MINUTE });
  const groups = collectorGroups(read([server], ['nas-1']));
  expect(
    groups.map((g) => [
      g.key,
      g.title,
      g.key === 'codes' ? g.codes.map((c) => c.system) : g.rows.map((r) => r.name),
    ]),
  ).toEqual([
    ['codes', 'Pairing codes for new Systems', ['nas-1']],
    ['reporting', 'Reporting', ['server-1']],
  ]);
  expect(collectorState(server, NOW)).toBe('reporting');
  expect(text(rowDetail(server, NOW))).toBe('Reported 20 s ago · Replacement code waiting');
});

test('groups come in order, only when they hold something, with every Pairing code listed', () => {
  const groups = collectorGroups(
    read(
      [
        row('build-1', { stale: condition(25) }),
        row('media-1'),
        row('pi-1', { firstReport: { kind: 'pending' }, lastReportAt: undefined }),
        row('laptop-1', { lastSeenAt: NOW - 60 * MINUTE, sleeps: true }),
        unpaired('old-1', NOW - 70 * 1440 * MINUTE),
      ],
      ['nas-1', 'laptop-2', 'server-3', 'media-2', 'desk-1'],
    ),
  );
  expect(groups.map((g) => g.title)).toEqual([
    'Needs a look',
    'Pairing codes for new Systems',
    'Reporting',
    'Likely asleep',
    'Unpaired, history kept',
  ]);
  const [attention, codes] = groups;
  expect(attention?.key === 'codes' ? [] : attention?.rows.map((r) => r.name)).toEqual([
    'build-1',
    'pi-1',
  ]);
  expect(codes?.key === 'codes' ? codes.codes.map((c) => c.system) : []).toEqual([
    'nas-1',
    'laptop-2',
    'server-3',
    'media-2',
    'desk-1',
  ]);
  expect(collectorGroups(read([row('media-1')])).map((g) => g.key)).toEqual(['reporting']);
});

test('unpaired history is listed apart and keeps its last accepted Report', () => {
  const old = unpaired('old-1', Date.UTC(2026, 9, 2, 9, 0));
  expect(collectorState(old, NOW)).toBe('unpaired');
  expect(rowStatus(old, NOW).mark).toBe('unpaired');
  expect(text(rowDetail(old, NOW))).toBe('Last accepted Report 2 Oct 09:00');
  expect(text(rowDetail(unpaired('old-2', undefined), NOW))).toBe('No accepted Report recorded');
});

test('the first accepted Report reads as its time, none yet, or unknown for older pairings', () => {
  expect(text(firstReportText({ at: NOW - MINUTE, kind: 'at' }, NOW))).toBe('Today 11:59');
  expect(text(firstReportText({ kind: 'pending' }, NOW))).toBe('None yet');
  expect(text(firstReportText({ kind: 'unknown' }, NOW))).toBe(
    'Unknown: paired before the Hub recorded it',
  );
});

test('the summary counts paired states, both kinds of code, and unpaired history in prose', () => {
  const summary = collectorsSummary(
    read(
      [
        row('build-1', { stale: condition(25) }),
        row('media-1'),
        row('server-1', { replacementExpiresAt: NOW + 8 * MINUTE }),
        row('server-2'),
        row('pi-1', { firstReport: { kind: 'pending' }, lastReportAt: undefined }),
        row('laptop-1', { lastSeenAt: NOW - 60 * MINUTE, sleeps: true }),
        unpaired('old-1', NOW - 70 * 1440 * MINUTE),
      ],
      ['nas-1', 'laptop-2', 'server-3', 'media-2'],
    ),
  );
  expect(summary).toBe(
    '6 paired: 3 reporting, 1 likely asleep, 1 stale, and 1 awaiting its first Report. 5 Pairing codes are waiting: 4 for new Systems and 1 replacing server-1’s pairing. 1 System is unpaired with its history kept.',
  );
  expect(collectorsSummary(read([]))).toBe('No Systems paired and no Pairing codes waiting.');
  expect(collectorsSummary(read([], ['nas-1']))).toBe(
    'No Systems paired. 1 Pairing code is waiting: 1 for a new System.',
  );
});

test('a selection in the URL picks its row; otherwise the first row of the first group with Collectors', () => {
  const both = read([row('media-1'), row('build-1', { stale: condition(25) })], ['nas-1']);
  expect(selection(both, undefined)?.name).toBe('build-1');
  expect(selection(both, 'media-1')?.name).toBe('media-1');
  expect(selection(both, 'gone-1')?.name).toBe('build-1');
  // A waiting code is a row to select, and the first one only where no System is listed.
  expect(selection(both, 'nas-1')).toMatchObject({ code: { system: 'nas-1' }, row: undefined });
  expect(selection(read([], ['nas-1']), undefined)?.name).toBe('nas-1');
  expect(selection(read([], []), undefined)).toBeUndefined();
});

test('a System with history that waits on a code is listed once, with the codes, and keeps its facts', () => {
  const old = read([row('nas-1', { firstReport: undefined, pairedAt: undefined })], ['nas-1']);
  expect(collectorGroups(old).map((group) => group.key)).toEqual(['codes']);
  expect(selection(old, 'nas-1')).toMatchObject({
    code: { system: 'nas-1' },
    row: { name: 'nas-1' },
  });
});
