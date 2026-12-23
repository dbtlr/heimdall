import { describe, expect, test } from 'bun:test';

import { parseConditionLimits } from './condition-limits.ts';
import { explainWindows, windowProblems } from './window-rule.ts';

const DAY = 1440;

describe('raw Vitals against the windows that Conditions are judged over', () => {
  test('the built-in limits need two days, and a window of exactly one day less than the retention fits', () => {
    expect(windowProblems(parseConditionLimits({}), 2)).toEqual([]);
    const fourDays = parseConditionLimits({ cpu: { warningWindowMinutes: 4 * DAY } });
    expect(windowProblems(fourDays, 5)).toEqual([]);
    expect(windowProblems(fourDays, 4)).toEqual([
      {
        kind: 'window',
        leastDays: 5,
        limit: 'cpu.warningWindowMinutes',
        minutes: 4 * DAY,
        system: null,
      },
    ]);
  });

  test('a window that ends within a day needs that whole day', () => {
    const limits = parseConditionLimits({ memory: { warningWindowMinutes: DAY + 0.25 } });
    expect(windowProblems(limits, 2)).toMatchObject([
      { leastDays: 3, limit: 'memory.warningWindowMinutes' },
    ]);
  });

  test('names the System that sets the window, and the fleet once for those that inherit it', () => {
    const limits = parseConditionLimits({
      process: { warningWindowMinutes: 6 * DAY },
      systems: {
        'laptop-1': { disk: { alert: 95 } },
        'server-1': { cpu: { warningWindowMinutes: 4 * DAY } },
      },
    });
    const problems = windowProblems(limits, 3);
    expect(problems.map(({ limit, system }) => [system, limit])).toEqual([
      [null, 'process.warningWindowMinutes'],
      ['server-1', 'cpu.warningWindowMinutes'],
    ]);
    expect(explainWindows(problems)).toBe(
      'process.warningWindowMinutes for the fleet default needs raw Vitals kept for 7 days or more.',
    );
  });
});
