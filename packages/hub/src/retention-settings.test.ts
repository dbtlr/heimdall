import { describe, expect, test } from 'bun:test';

import type { LimitProblem } from '@heimdall/schema';

import { InvalidSettingsError } from './invalid-settings.ts';
import { RETENTION_AREA, shortenedWindows } from './retention-settings.ts';

const of = (field: string, value: unknown) => ({ field, system: null, value });

const refusalOf = (value: unknown, field = 'rawVitalsDays'): readonly LimitProblem[] => {
  try {
    RETENTION_AREA.read([of(field, value)]);
    return [];
  } catch (error) {
    return error instanceof InvalidSettingsError ? error.problems : [];
  }
};

describe('the windows that stored settings come to', () => {
  test('are the built-in ones where nothing is stored or a value was cleared', () => {
    expect(RETENTION_AREA.read([])).toEqual({ rawVitalsDays: 14, rollupDays: 365 });
    expect(RETENTION_AREA.read([of('rawVitalsDays', null), of('rollupDays', 90)])).toEqual({
      rawVitalsDays: 14,
      rollupDays: 90,
    });
  });

  test('take whole days in range, its ends included, and nothing else', () => {
    for (const value of [2, 90]) {
      expect(refusalOf(value)).toEqual([]);
    }
    for (const value of [1, 91, 7.5, '7', true]) {
      expect(refusalOf(value)).toMatchObject([{ field: 'rawVitalsDays', kind: 'value' }]);
    }
    expect(refusalOf(89, 'rollupDays')).toMatchObject([
      { message: 'Use a whole number of days from 90 to 3,650.' },
    ]);
    expect(refusalOf(3650, 'rollupDays')).toEqual([]);
    expect(refusalOf(30, 'jobRunDays')).toHaveLength(1);
  });
});

describe('which windows a change makes shorter', () => {
  test('compares with the stored value, or with the built-in one where none is stored', () => {
    expect(shortenedWindows([of('rawVitalsDays', 13)], [])).toEqual(['rawVitalsDays']);
    expect(shortenedWindows([of('rawVitalsDays', 14)], [])).toEqual([]);
    expect(shortenedWindows([of('rawVitalsDays', 20)], [of('rawVitalsDays', 30)])).toEqual([
      'rawVitalsDays',
    ]);
    expect(shortenedWindows([of('rawVitalsDays', 10)], [of('rawVitalsDays', 7)])).toEqual([]);
  });

  test('counts a cleared value as the built-in one', () => {
    const stored = [of('rawVitalsDays', 30), of('rollupDays', 90)];
    expect(shortenedWindows([of('rawVitalsDays', null), of('rollupDays', null)], stored)).toEqual([
      'rawVitalsDays',
    ]);
  });
});
