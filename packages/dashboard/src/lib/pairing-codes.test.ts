import { expect, test } from 'bun:test';

import type { PairingCodeIssued } from '@heimdall/schema';

import type { CollectorRow, CollectorsRead } from '../server/collectors-types.ts';
import {
  endedText,
  NO_CODES,
  shownSystem,
  watchCodes,
  withIssued,
  withWithdrawal,
} from './pairing-codes.ts';
import type { CodeWatch } from './pairing-codes.ts';

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0);
const MINUTE = 60_000;

const row = (name: string, over: Partial<CollectorRow> = {}): CollectorRow => ({
  arch: undefined,
  clockOffsetAt: undefined,
  clockOffsetMs: undefined,
  firstReport: { kind: 'pending' },
  lastReportAt: undefined,
  lastSeenAt: undefined,
  name,
  pairedAt: NOW - 60 * MINUTE,
  pairingId: '1',
  platform: undefined,
  rejected: undefined,
  replacementExpiresAt: undefined,
  replacementId: undefined,
  silencedUntil: undefined,
  sleeps: false,
  spool: undefined,
  stale: undefined,
  version: undefined,
  ...over,
});

// A read `minutes` after NOW, of server-1 and any code waiting for laptop-3.
const readAt = (
  minutes: number,
  server: Partial<CollectorRow> = {},
  laptop?: string,
): CollectorsRead => ({
  collectors: [row('server-1', server)],
  newSystemCodes:
    laptop === undefined ? [] : [{ expiresAt: NOW + 10 * MINUTE, id: laptop, system: 'laptop-3' }],
  now: NOW + minutes * MINUTE,
  purged: [],
  purges: [],
  retired: [],
});

const replacing = (id: string) => ({
  replacementExpiresAt: NOW + 10 * MINUTE,
  replacementId: id,
});

// The Hub's answer to a code issued at NOW.
const issued = (system: string, id: string): PairingCodeIssued => ({
  change: {
    actor: { id: '1', kind: 'device', name: 'Desk Firefox' },
    at: new Date(NOW).toISOString(),
    count: 1,
    detail: null,
    id: '1',
    lastAt: new Date(NOW).toISOString(),
    operation: 'issue_pairing_code',
    outcome: 'applied',
    reason: null,
    target: null,
  },
  pairingCode: {
    code: '7K3M-Q9XA',
    expiresAt: new Date(NOW + 10 * MINUTE).toISOString(),
    id,
    paired: true,
    system,
  },
});

const seen = (watch: CodeWatch, read: CollectorsRead, system = 'server-1') =>
  watchCodes(watch, { read, system });

const mine = withIssued(NO_CODES, {
  answer: issued('server-1', '5'),
  expiry: { at: NOW + 10 * MINUTE, here: NOW + 10 * MINUTE },
});

test('a code issued here outlives a read that began before it, and is dropped once a read says what became of it', () => {
  // The first read is older than the code, with or without the one it replaced.
  for (const before of [readAt(0), readAt(0, replacing('4'))]) {
    expect(seen(mine, before)).toBe(mine);
  }
  const listed = seen(mine, readAt(0.1, replacing('5')));
  expect(listed.get('server-1')?.waiting).toMatchObject({
    seen: true,
    shown: { value: '7K3M-Q9XA' },
  });

  for (const [read, fate] of [
    [readAt(1, { pairedAt: NOW + 30_000, pairingId: '2' }), 'used'],
    [readAt(1, replacing('6')), 'replaced'],
    [readAt(10), 'expired'],
    [readAt(1), 'withdrawn'],
  ] as const) {
    const after = seen(listed, read);
    expect(after.get('server-1')?.ended).toMatchObject({ fate, id: '5', replaces: true });
    expect(JSON.stringify([...after])).not.toContain('7K3M');
  }
});

test('a code used before any read listed it reads as used', () => {
  const after = seen(mine, readAt(0.1, { pairedAt: NOW + 2000 }));
  expect(after.get('server-1')).toMatchObject({ ended: { fate: 'used', id: '5' } });
});

test('a code that only the read knew is followed too, and a new System’s first pairing means it was used', () => {
  const watched = seen(NO_CODES, readAt(1, {}, '7'), 'laptop-3');
  expect(watched.get('laptop-3')?.waiting).toMatchObject({ id: '7' });
  const paired = readAt(2);
  paired.collectors.push(row('laptop-3', { pairedAt: NOW + 90_000 }));
  expect(seen(watched, paired, 'laptop-3').get('laptop-3')).toEqual({
    ended: { fate: 'used', id: '7', isPaired: true, replaces: false },
  });
});

test('a used code is news only while the pairing it made lasts, once a read has shown that pairing', () => {
  const late = withWithdrawal(mine, { fate: 'used', id: '5', system: 'laptop-3' });
  // The read that shows laptop-3 paired is still on its way.
  expect(seen(late, readAt(0), 'laptop-3').get('laptop-3')?.ended?.fate).toBe('used');
  const paired = readAt(1);
  paired.collectors.push(row('laptop-3', { pairedAt: NOW + 30_000 }));
  const shown = seen(late, paired, 'laptop-3');
  expect(shown.get('laptop-3')?.ended?.fate).toBe('used');
  expect(seen(shown, readAt(2), 'laptop-3').has('laptop-3')).toBe(false);
});

test('a withdrawn code stays gone while an older read still lists it, and a newer one is watched', () => {
  const listed = seen(mine, readAt(0.1, replacing('5')));
  const done = withWithdrawal(listed, { fate: 'withdrawn', id: '5', system: 'server-1' });
  expect(seen(done, readAt(0.1, replacing('5')))).toBe(done);
  expect(done.get('server-1')).toEqual({
    ended: { asked: 'done', fate: 'withdrawn', id: '5', replaces: true },
  });
  expect(seen(done, readAt(1, replacing('6'))).get('server-1')).toMatchObject({
    ended: { id: '5' },
    waiting: { id: '6' },
  });
});

test('a withdrawal that came too late says what the next read shows', () => {
  const listed = seen(mine, readAt(0.1, replacing('5')));
  const late = withWithdrawal(listed, { fate: 'over', id: '5', system: 'server-1' });
  expect(late.get('server-1')).toMatchObject({ ended: { fate: 'over' }, waiting: { id: '5' } });
  const ended = seen(late, readAt(1, replacing('6'))).get('server-1')?.ended;
  expect(ended).toEqual({ asked: 'late', fate: 'replaced', id: '5', replaces: true });
  expect(endedText(ended!, { isPaired: true, system: 'server-1' })).toBe(
    'Not withdrawn: a newer code for server-1 had already replaced that one.',
  );
});

test('another System on screen keeps a code issued here and forgets the rest', () => {
  const both = seen(mine, readAt(0.1, replacing('5'), '7'), 'laptop-3');
  expect([...both.keys()]).toEqual(['server-1', 'laptop-3']);
  const back = seen(both, readAt(0.2, replacing('5'), '7'));
  expect([...back.keys()]).toEqual(['server-1']);
  expect(back.get('server-1')?.waiting?.shown?.value).toBe('7K3M-Q9XA');
});

test('a System that left the page with its code stays shown while the address names it', () => {
  const watched = seen(NO_CODES, readAt(1, {}, '7'), 'laptop-3');
  const gone = seen(watched, readAt(2), 'laptop-3');
  const read = readAt(2);
  expect(shownSystem(read, { selected: 'laptop-3', watch: gone })).toBe('laptop-3');
  expect(shownSystem(read, { selected: 'laptop-3', watch: NO_CODES })).toBe('server-1');
  expect(shownSystem(read, { selected: undefined, watch: gone })).toBe('server-1');
});

test('the token a System holds is said to work only where it holds one', () => {
  const ended = { fate: 'expired', id: '5', replaces: true } as const;
  expect(endedText(ended, { isPaired: true, system: 'server-1' })).toBe(
    'The code for server-1 expired unused. The token it has still works.',
  );
  expect(endedText(ended, { isPaired: false, system: 'laptop-3' })).toBe(
    'The code for laptop-3 expired unused.',
  );
});
