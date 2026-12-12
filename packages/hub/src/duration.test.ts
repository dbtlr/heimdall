import { expect, test } from 'bun:test';

import { duration, parseDuration } from './duration.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

test('parses valid durations up to 365 days', () => {
  const cases: [string, number][] = [
    ['30m', 30 * MINUTE],
    ['2h', 2 * HOUR],
    ['1d', DAY],
    ['1h30m', HOUR + 30 * MINUTE],
    ['90m', 90 * MINUTE],
    ['365d', 365 * DAY],
  ];
  for (const [text, ms] of cases) {
    expect(parseDuration(text)).toBe(ms);
  }
});

test('rejects zero, negative, malformed, out-of-order, or over-365d durations', () => {
  for (const text of [
    '',
    '0m',
    '2',
    'h',
    '2 h',
    '2H',
    '-2h',
    '1.5h',
    '2s',
    '1h2h',
    '30m1h',
    '1h30',
    '99999999999999999999d',
    '366d',
    '365d1m',
  ]) {
    expect(parseDuration(text)).toBeUndefined();
  }
});

test('the validator accepts what parses, keeping the token, and rejects the rest with an example', () => {
  const schema = duration()['~standard'];

  expect(schema.validate('1h30m')).toEqual({ value: '1h30m' });
  const rejected = schema.validate('soon');
  expect(rejected).toEqual({
    issues: [expect.objectContaining({ message: expect.stringContaining('2h') })],
  });
});
