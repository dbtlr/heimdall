import { expect, test } from 'bun:test';

import { evaluateScale } from './scale-levels.ts';

const first = new Date('2026-12-13T01:00Z');
const next = new Date('2026-12-14T01:00Z');

const complete = (value: number) => ({
  quality: 'complete' as const,
  statistic: 'max_requests' as const,
  value,
});

test('the largest Session reaches each limit at equality and steps down on complete evidence', () => {
  const baseline = evaluateScale(complete(9999), first);
  expect(baseline).toMatchObject({ changed_from: null, level: 'clear' });
  const alert = evaluateScale(complete(30000), first);
  expect(alert).toMatchObject({ changed_from: 'unknown', level: 'alert' });
  const warning = evaluateScale(complete(10000), next, alert);
  expect(warning).toMatchObject({ changed_from: 'alert', level: 'warning', level_since: next });
  expect(evaluateScale(complete(9999), next, warning)).toMatchObject({
    changed_from: 'warning',
    level: 'clear',
  });
});

test('a gap preserves the last evidence and a lower bound can only raise the level', () => {
  const statistic = 'max_requests' as const;
  const gap = { quality: 'unknown' as const, statistic, value: null };
  const bound = (value: number) => ({ quality: 'lower_bound' as const, statistic, value });
  expect(evaluateScale(gap, first)).toMatchObject({
    level: 'unknown',
    level_observed_at: null,
    level_since: null,
  });
  const warning = evaluateScale(bound(12000), first);
  for (const sample of [gap, bound(1), bound(15000)]) {
    expect(evaluateScale(sample, next, warning)).toMatchObject({
      changed_from: null,
      level: 'warning',
      level_observed_at: first,
      level_since: first,
    });
  }
  expect(evaluateScale(bound(30000), next, warning)).toMatchObject({
    changed_from: 'warning',
    level: 'alert',
    level_observed_at: next,
    level_since: next,
  });
});

test('a large total has units and history but no Session limits', () => {
  expect(
    evaluateScale({ quality: 'complete', statistic: 'requests', value: 90000 }, first),
  ).toEqual({
    alert_limit: null,
    changed_from: null,
    level: 'unevaluated',
    level_observed_at: null,
    level_since: null,
    unit: 'requests',
    warning_limit: null,
  });
});
