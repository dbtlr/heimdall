import { expect, test } from 'bun:test';

import type { CollectorRow, CollectorsRead } from '../server/collectors-types.ts';
import { unpairingText } from './unpairing.ts';
import type { Unpairing } from './unpairing.ts';

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0);

// A read of server-2 under pairing `pairingId`, or unpaired with its history.
const readOf = (pairingId: string | undefined): CollectorsRead => {
  const row: CollectorRow = {
    arch: undefined,
    clockOffsetAt: undefined,
    clockOffsetMs: undefined,
    firstReport: undefined,
    lastReportAt: NOW,
    lastSeenAt: NOW,
    name: 'server-2',
    pairedAt: pairingId === undefined ? undefined : NOW,
    pairingId,
    platform: undefined,
    rejected: undefined,
    replacementExpiresAt: undefined,
    replacementId: undefined,
    silencedUntil: undefined,
    sleeps: false,
    spool: undefined,
    stale: undefined,
    version: undefined,
  };
  return { collectors: [row], newSystemCodes: [], now: NOW, purged: [], purges: [], retired: [] };
};
const NOTHING: CollectorsRead = {
  collectors: [],
  newSystemCodes: [],
  now: NOW,
  purged: [],
  purges: [],
  retired: [],
};

const said = (outcome: Unpairing['outcome'], read: CollectorsRead) =>
  unpairingText({ outcome, pairingId: '2', system: 'server-2' }, read)?.text;

test('a System that was unpaired keeps its history, unless it had none, until it is paired again', () => {
  expect(said('done', readOf(undefined))).toBe('server-2 is unpaired. Its history stays.');
  // The read that shows it unpaired may still be on its way.
  expect(said('done', readOf('2'))).toBe('server-2 is unpaired. Its history stays.');
  expect(said('done', NOTHING)).toBe('server-2 is unpaired. The Hub keeps no history of it.');
  // An earlier purge kept the transcripts of what was paired under the name before.
  const kept = { bytes: 1, files: 1, name: 'server-2', purged: undefined, sessions: 1 };
  expect(said('done', { ...NOTHING, purged: [kept] })).toBe(
    'server-2 is unpaired. The Hub keeps the transcripts it has under that name.',
  );
  expect(said('done', readOf('3'))).toBeUndefined();
});

test('a pairing that had already ended says which is true now', () => {
  expect(said('nothing', readOf(undefined))).toBe(
    'server-2 was already unpaired, so nothing changed.',
  );
  expect(said('nothing', readOf('3'))).toBe(
    'Not unpaired: server-2 was paired again since. This is its new pairing.',
  );
  expect(said('nothing', readOf('2'))).toBe('That pairing had already ended, so nothing changed.');
});

test('an unpairing the Hub did not answer says what the page shows now', () => {
  const lost = 'The Hub did not answer, so this may or may not have unpaired server-2.';
  expect(said('asked', NOTHING)).toBeUndefined();
  expect(said('unknown', NOTHING)).toBe(`${lost} It is unpaired now.`);
  expect(said('unknown', readOf('2'))).toBe(
    `${lost} Check what the page shows now before you try again.`,
  );
  expect(said('unknown', readOf('3'))).toBe(`${lost} It was paired again since.`);
});
