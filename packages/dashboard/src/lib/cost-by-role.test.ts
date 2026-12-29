import { describe, expect, test } from 'bun:test';

import type { RoleSplit } from '../server/role-split-types.ts';
import { costByRole, costByRoleNote, missedTagsSentence } from './cost-by-role.ts';

const cost = (pricedCostUsd: number, unpricedRequests = 0) => ({
  pricedCostUsd,
  requests: 10,
  unpricedRequests,
});

const seat = (name: string | null, pricedCostUsd: number) => ({
  seat: name,
  ...cost(pricedCostUsd),
});

const split = (over: Partial<RoleSplit> = {}): RoleSplit => ({
  classes: { delegated: cost(30), main: cost(40), review: cost(30) },
  seats: [seat(null, 5), seat('verifier', 10), seat('breaker', 15)],
  ...over,
});

describe('costByRole', () => {
  test('draws main, each seat costliest first with unknown last, then delegated, as shares of priced cost', () => {
    const view = costByRole(split());

    expect(view.strip.map(({ key, widthPercent }) => [key, widthPercent])).toEqual([
      ['main', 40],
      ['seat:breaker', 15],
      ['seat:verifier', 10],
      ['unknown', 5],
      ['delegated', 30],
    ]);
    expect(view.strip.map(({ color }) => color)).toEqual([
      'var(--plot)',
      'var(--review-1)',
      'var(--review-2)',
      'var(--review-unknown)',
      'var(--role-delegated)',
    ]);
    expect(view.seats.map(({ name }) => name)).toEqual(['breaker', 'verifier', 'seat unknown']);
    expect(view.columns.map(({ amount, label, percent }) => [label, amount, percent])).toEqual([
      ['Main', '$40.00', 40],
      ['Review', '$30.00', 30],
      ['Delegated', '$30.00', 30],
    ]);
  });

  test('omits zero-cost classes and seats, handles no review cost, and handles nothing priced', () => {
    const noReview = costByRole(
      split({ classes: { delegated: cost(25, 3), main: cost(75), review: cost(0, 2) }, seats: [] }),
    );
    expect(noReview.seats).toEqual([]);
    expect(noReview.strip.map(({ key }) => key)).toEqual(['main', 'delegated']);
    expect(noReview.totals.unpricedRequests).toBe(5);

    const zeroClass = costByRole(
      split({
        classes: { delegated: cost(50), main: cost(0), review: cost(50) },
        seats: [seat('a', 50), seat('b', 0)],
      }),
    );
    expect(zeroClass.strip.map(({ key }) => key)).toEqual(['seat:a', 'delegated']);

    const nothingPriced = costByRole({
      classes: { delegated: cost(0), main: cost(0, 3), review: cost(0) },
      seats: [],
    });
    expect(nothingPriced.strip).toEqual([]);
    expect(nothingPriced.columns.map(({ percent }) => percent)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(nothingPriced.totals.unpricedRequests).toBe(3);
  });

  test('a class or seat with no priced request says so, with no share, and a partly priced one is a lower bound', () => {
    const view = costByRole(
      split({
        classes: { delegated: cost(0, 10), main: cost(75), review: cost(25, 5) },
        seats: [
          { ...cost(25, 5), seat: 'a' },
          { ...cost(0, 10), seat: 'b' },
        ],
      }),
    );
    expect(view.columns.map(({ amount, label, percent }) => [label, amount, percent])).toEqual([
      ['Main', '$75.00', 75],
      ['Review', 'At least $25.00', 25],
      ['Delegated', 'No list price', undefined],
    ]);
    expect(view.seats.map(({ amount, name }) => [name, amount])).toEqual([
      ['a', 'At least $25.00'],
      ['b', 'No list price'],
    ]);
  });

  test('lists six known seats in full, and past six keeps five plus one rolled-up row', () => {
    const six = costByRole(
      split({ seats: ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => seat(name, 5)) }),
    );
    expect(six.seats).toHaveLength(6);
    expect(six.seats.at(-1)?.name).toBe('f');

    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const seven = costByRole(
      split({ seats: [...names.map((name, index) => seat(name, 10 - index)), seat(null, 1)] }),
    );
    expect(seven.seats.map(({ costUsd, name, shade }) => [name, costUsd, shade])).toEqual([
      ['a', 10, 'var(--review-1)'],
      ['b', 9, 'var(--review-2)'],
      ['c', 8, 'var(--review-3)'],
      ['d', 7, 'var(--review-other)'],
      ['e', 6, 'var(--review-other)'],
      ['2 more seats', 9, 'var(--review-other)'],
      ['seat unknown', 1, 'var(--review-unknown)'],
    ]);
  });
});

describe('notes and missed tags', () => {
  test('costByRoleNote names the period and any unpriced requests', () => {
    expect(costByRoleNote('30 days', cost(1))).toBe('30 days, at list price');
    expect(costByRoleNote('Today', cost(1, 2))).toBe(
      'Today, at list price · at least, 2 requests unpriced',
    );
    expect(costByRoleNote('Today', cost(0, 10))).toBe(
      'Today, at list price · 10 requests unpriced',
    );
  });

  test('missedTagsSentence reports missed tags, all tagged, and empty periods', () => {
    expect(missedTagsSentence({ missed: 37, withRole: 212 }, 'in 30 days')).toEqual({
      lead: '37 of 212',
      rest: " Sessions with a role had no session tag and took it from T3's preamble, so their launcher and any review seat are unknown.",
      warn: true,
    });
    expect(missedTagsSentence({ missed: 1, withRole: 4 }, 'today').rest).toContain(
      'so its launcher',
    );
    expect(missedTagsSentence({ missed: 0, withRole: 12 }, 'today')).toEqual({
      lead: '',
      rest: 'All 12 Sessions with a role had a session tag.',
      warn: false,
    });
    expect(missedTagsSentence({ missed: 0, withRole: 0 }, 'in 7 days').rest).toBe(
      'No Session with a role had a request in 7 days.',
    );
  });
});
