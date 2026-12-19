import { describe, expect, test } from 'bun:test';

import { axisBreaks } from './axis-breaks.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.UTC(2026, 11, 18, 14, 0);
const window = { from: NOW - 6 * HOUR, to: NOW };

describe('axisBreaks', () => {
  test('a System that does not sleep shows every gap as missing Reports', () => {
    const gaps = [{ from: NOW - 5 * HOUR, to: NOW - 4 * HOUR }];
    expect(axisBreaks(gaps, { asleepSince: undefined, window })).toEqual([
      { from: NOW - 5 * HOUR, kind: 'missing', to: NOW - 4 * HOUR },
    ]);
  });

  test('only the quiet time since a sleeping System was last seen is sleep; a gap before it stays missing', () => {
    const lastSeen = NOW - 2 * HOUR - 2 * MINUTE;
    const gaps = [
      // Missing Reports an hour before it slept, then the gap that runs into
      // sleep: its first buckets end before the Hub last heard from it.
      { from: NOW - 4 * HOUR, to: NOW - 3 * HOUR },
      { from: NOW - 2 * HOUR - 20 * MINUTE, to: NOW - 5 * MINUTE },
    ];
    expect(axisBreaks(gaps, { asleepSince: lastSeen, window })).toEqual([
      { from: NOW - 4 * HOUR, kind: 'missing', to: NOW - 3 * HOUR },
      { from: NOW - 2 * HOUR - 20 * MINUTE, kind: 'missing', to: lastSeen },
      { from: lastSeen, kind: 'asleep', since: lastSeen, to: NOW },
    ]);
  });
});
