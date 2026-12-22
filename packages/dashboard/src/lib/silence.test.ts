import { expect, test } from 'bun:test';

import { parseDuration } from '@heimdall/schema';

import type { Silence } from '../server/silences-types.ts';
import {
  dayAndClock,
  durationWords,
  noteOutcome,
  overtakenLine,
  SILENCE_PRESETS,
  setLine,
} from './silence.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// 14:28 in Berlin, on a Tuesday.
const NOW = Date.UTC(2026, 11, 22, 13, 28);
const ZONE = 'Europe/Berlin';

const silence = (change: Partial<Silence> = {}): Silence => ({
  id: '1',
  setAt: NOW - 16 * 60_000,
  setBy: { id: '4', kind: 'device', name: 'iPhone' },
  until: NOW + 2 * HOUR,
  ...change,
});

test('an end names its day, and its year once that is not this one', () => {
  expect(
    [2 * HOUR, 12 * HOUR, 7 * DAY, 20 * DAY].map((ms) => dayAndClock(NOW + ms, NOW, ZONE)),
  ).toEqual([
    'today at 16:28',
    'tomorrow at 02:28',
    'on 29 Dec at 14:28',
    'on 11 Jan 2027 at 14:28',
  ]);
});

test('each preset is a duration the CLI takes, and reads in words', () => {
  expect(SILENCE_PRESETS.map(({ value }) => durationWords(parseDuration(value) ?? 0))).toEqual([
    '30 minutes',
    '2 hours',
    '8 hours',
    '1 day',
    '7 days',
  ]);
  expect(durationWords(parseDuration('1d1h30m') ?? 0)).toBe('1 day 1 hour 30 minutes');
});

test('a silence says who set it, in plain words for the command line and for nobody known', () => {
  const by = (setBy: Silence['setBy'], setAt?: number) =>
    setLine(silence({ setBy, ...(setAt !== undefined && { setAt }) }), NOW, ZONE);
  expect(by({ id: '4', kind: 'device', name: 'iPhone' })).toBe('Set by iPhone at 14:12.');
  expect(by({ id: '2', kind: 'client', name: 'deploy-agent' }, NOW - DAY)).toBe(
    'Set by the client deploy-agent yesterday at 14:28.',
  );
  expect(by({ id: null, kind: 'cli', name: null })).toBe('Set from the command line at 14:12.');
  expect(by({ id: null, kind: 'unknown', name: null })).toBe(
    'Set at 14:12. The Hub did not record who set it.',
  );
});

test('an overtaken task says whether the silence ended, went, or was replaced, and what holds now', () => {
  const shown = { now: NOW, paired: true, system: 'server-1', timeZone: ZONE };
  const was = silence();
  const other = silence({ id: '2', until: NOW + 8 * HOUR });
  expect(overtakenLine(silence({ until: NOW - 60_000 }), { ...shown, current: undefined })).toBe(
    'The silence ended at 14:27. Alerts for server-1 can send again.',
  );
  expect(overtakenLine(was, { ...shown, current: undefined })).toBe(
    'That silence no longer holds. Alerts for server-1 can send again.',
  );
  expect(overtakenLine(was, { ...shown, current: undefined, paired: false })).toBe(
    'That silence no longer holds.',
  );
  expect(overtakenLine(was, { ...shown, current: other })).toBe(
    'iPhone replaced the silence meanwhile. It now ends today at 22:28.',
  );
  expect(
    overtakenLine(undefined, {
      ...shown,
      current: silence({ setBy: { id: null, kind: 'cli', name: null } }),
    }),
  ).toBe('The command line silenced server-1 meanwhile. That silence ends today at 16:28.');
});

test('a silence nobody confirmed says what the page shows now', () => {
  const note = { kind: 'unconfirmed', until: NOW + HOUR } as const;
  const shown = { now: NOW, paired: true, system: 'server-1', timeZone: ZONE };
  expect(noteOutcome(note, { ...shown, current: undefined })).toMatchObject({
    detail: expect.stringContaining('This page shows no silence.'),
    kind: 'unknown',
  });
  expect(noteOutcome(note, { ...shown, current: silence() })).toMatchObject({
    detail: 'This page shows alerts silenced until 16:28.',
  });
});
