import { expect, test } from 'bun:test';

import {
  formatAhead,
  formatBucket,
  formatClock,
  formatClockSeconds,
  formatCost,
  formatDate,
  formatDated,
  formatLastRequest,
  formatPast,
  formatSpanShort,
  formatTime,
  formatWhen,
  localMidnight,
  pinnedX,
  spanBox,
  xPercent,
} from './time.ts';

const HOUR = 3_600_000;
const NOON = Date.UTC(2026, 9, 13, 12, 0, 0);
// 2026-10-13 22:30 UTC: Tuesday 18:30 in New York, already Wednesday 00:30 in Berlin.
const DAY_BOUNDARY = Date.UTC(2026, 9, 13, 22, 30, 15);

test('clock and formatTime respect named time zones and day boundaries', () => {
  expect(formatClock(NOON, 'UTC')).toBe('12:00');
  expect(formatClock(Date.UTC(2026, 9, 13, 0, 0, 0), 'UTC')).toBe('00:00');
  expect(formatClock(NOON, 'America/Chicago')).toBe('07:00');
  expect(formatClock(NOON, 'Asia/Kolkata')).toBe('17:30');
  expect(formatClockSeconds(NOON + 5 * 60_000 + 7000, 'UTC')).toBe('12:05:07');

  expect(formatTime(DAY_BOUNDARY, 'Europe/Berlin', { format: 'clock' })).toBe('00:30');
  expect(formatTime(DAY_BOUNDARY, 'Europe/Berlin', { format: 'clockSeconds' })).toBe('00:30:15');
  expect(formatTime(DAY_BOUNDARY, 'Europe/Berlin', { format: 'weekday' })).toBe('Wed');
  expect(formatTime(DAY_BOUNDARY, 'America/New_York', { format: 'weekday' })).toBe('Tue');
  expect(
    formatTime(DAY_BOUNDARY, 'Europe/Berlin', { format: 'when', now: DAY_BOUNDARY - HOUR }),
  ).toBe('Wed 00:30');
  expect(
    formatTime(DAY_BOUNDARY, 'America/New_York', { format: 'when', now: DAY_BOUNDARY - HOUR }),
  ).toBe('18:30');
});

test('formatWhen and formatAhead switch from clock to weekday to date by local day', () => {
  expect(formatWhen(NOON - 2 * HOUR, NOON, 'UTC')).toBe('10:00');
  expect(formatWhen(NOON - 14 * HOUR, NOON, 'UTC')).toBe('Mon 22:00');
  expect(formatWhen(NOON - 6 * 24 * HOUR, NOON, 'UTC')).toBe('Wed 12:00');
  expect(formatWhen(NOON - 7 * 24 * HOUR, NOON, 'UTC')).toBe('Tue 6 Oct 12:00');
  // 23:00 UTC is already the 14th in Tokyo.
  expect(formatWhen(NOON, Date.UTC(2026, 9, 13, 23, 0, 0), 'Asia/Tokyo')).toBe('Tue 21:00');

  expect(formatAhead(NOON + 2 * HOUR, NOON, 'UTC')).toBe('14:00');
  expect(formatAhead(NOON + 6 * 24 * HOUR, NOON, 'UTC')).toBe('Mon 12:00');
  expect(formatAhead(NOON + 7 * 24 * HOUR, NOON, 'UTC')).toBe('Tue 20 Oct 12:00');
  expect(formatAhead(NOON + 7 * 24 * HOUR - 3 * HOUR, NOON + 10 * HOUR, 'Asia/Tokyo')).toBe(
    'Tue 18:00',
  );
});

test('formatDate, formatDated, and formatPast resolve dates in the requested zone', () => {
  const early = Date.UTC(2026, 9, 24, 3, 30);
  const oct24 = Date.UTC(2026, 9, 24, 12, 0);
  expect(formatDate(early, 'UTC')).toBe('24 Oct');
  expect(formatDate(early, 'America/New_York')).toBe('23 Oct');
  expect(formatDated(early, oct24, 'UTC')).toBe('Today 03:30');
  expect(formatDated(early, oct24, 'America/New_York')).toBe('23 Oct 23:30');
  expect(formatTime(Date.UTC(2026, 9, 19, 2, 10), 'UTC', { format: 'dated', now: oct24 })).toBe(
    '19 Oct 02:10',
  );

  const nov12 = Date.UTC(2026, 10, 12, 12, 0);
  expect(formatPast(Date.UTC(2026, 10, 12, 3, 30), nov12, 'UTC')).toBe('03:30');
  expect(formatPast(Date.UTC(2026, 10, 11, 21, 10), nov12, 'UTC')).toBe('Yesterday 21:10');
  expect(formatPast(Date.UTC(2026, 10, 10, 14, 2), nov12, 'UTC')).toBe('10 Nov 14:02');
  expect(formatPast(Date.UTC(2026, 10, 12, 3, 30), nov12, 'America/New_York')).toBe(
    'Yesterday 22:30',
  );
});

test('localMidnight holds across DST changes and half-hour offsets, and formatBucket names day and sub-day spans', () => {
  // Berlin leaves summer time on 25 Oct 2026 and enters it on 29 Mar 2026.
  expect(localMidnight(Date.UTC(2026, 9, 25, 11), 'Europe/Berlin')).toBe(Date.UTC(2026, 9, 24, 22));
  expect(localMidnight(Date.UTC(2026, 2, 29, 10), 'Europe/Berlin')).toBe(Date.UTC(2026, 2, 28, 23));
  expect(localMidnight(Date.UTC(2026, 9, 13, 20, 0, 30), 'Asia/Kolkata')).toBe(
    Date.UTC(2026, 9, 13, 18, 30),
  );

  const day = Date.UTC(2026, 7, 11, 22);
  expect(formatBucket(day, day + 24 * HOUR, 'Europe/Berlin')).toBe('Wed 12 Aug');
  expect(formatBucket(day, day + 24 * HOUR, 'Europe/Berlin', true)).toBe('Wed 12 Aug 2026');
  expect(formatBucket(day + 15 * HOUR, day + 18 * HOUR, 'Europe/Berlin')).toBe(
    'Wed 12 Aug 15:00–18:00',
  );
  expect(formatBucket(day, day + 23 * HOUR, 'Europe/Berlin')).toBe('Wed 12 Aug');
});

test('formatCost and formatSpanShort format amounts and largest rounded-down units', () => {
  expect(formatCost(4.054)).toBe('$4.05');
  expect(formatCost(0)).toBe('$0.00');
  expect(formatCost(21.5)).toBe('$21.50');
  expect(formatCost(undefined)).toBe('cost unknown');

  expect(formatSpanShort(20_000)).toBe('20 s');
  expect(formatSpanShort(4 * 60_000 + 59_000)).toBe('4 min');
  expect(formatSpanShort(7 * HOUR + 33 * 60_000)).toBe('7 h');
  expect(formatSpanShort(51 * HOUR)).toBe('2 d');
  expect(formatSpanShort(59_600)).toBe('59 s');
  expect(formatSpanShort(-5000)).toBe('0 s');
});

test('window geometry computes percent, pinned edges, and clipped spans', () => {
  expect(xPercent(1000, { from: 1000, to: 3000 })).toBe(0);
  expect(xPercent(2000, { from: 1000, to: 3000 })).toBe(50);
  expect(xPercent(3000, { from: 1000, to: 3000 })).toBe(100);

  const hourWindow = { from: 0, to: 60 * 60_000 };
  expect(pinnedX(30 * 60_000, hourWindow)).toBe(50);
  expect([pinnedX(-10_000, hourWindow), pinnedX(hourWindow.to + 10_000, hourWindow)]).toEqual([
    0, 100,
  ]);
  expect([
    pinnedX(-10 * 60_000, hourWindow),
    pinnedX(hourWindow.to + 10 * 60_000, hourWindow),
  ]).toEqual([undefined, undefined]);

  const unitWindow = { from: 0, to: 1000 };
  expect(spanBox({ end: 500, start: 250 }, unitWindow)).toEqual({ left: 25, width: 25 });
  expect(spanBox({ end: 300, start: -200 }, unitWindow)).toEqual({ left: 0, width: 30 });
  expect(spanBox({ end: 1400, start: 900 }, unitWindow)).toEqual({ left: 90, width: 10 });
  expect(spanBox({ end: -10, start: -50 }, unitWindow).width).toBe(0);
});

const october = (day: number, hour: number) => Date.UTC(2026, 9, day, hour);

test('formatLastRequest dates a last request only when it falls on another local day than the start', () => {
  const now = Date.UTC(2026, 9, 7, 12);
  expect(formatLastRequest(october(3, 10), october(3, 11), now, 'UTC')).toBe('11:00');
  expect(formatLastRequest(october(6, 23), october(7, 1), now, 'UTC')).toBe('Today 01:00');
  expect(formatLastRequest(october(5, 23), october(6, 1), now, 'UTC')).toBe('Yesterday 01:00');
  // The same instants, a day apart in Tokyo but not in UTC.
  expect(formatLastRequest(october(3, 10), october(3, 16), now, 'Asia/Tokyo')).toBe('4 Oct 01:00');
});
