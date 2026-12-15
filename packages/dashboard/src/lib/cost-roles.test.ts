import { describe, expect, test } from 'bun:test';

import {
  costClassColor,
  costClassLabel,
  listSeats,
  roleClassOf,
  roleText,
  SEATS_LISTED,
  shadeSeats,
} from './cost-roles.ts';

describe('role classes and labels', () => {
  test('validates role classes, labels, and colors', () => {
    expect(roleClassOf('review')).toBe('review');
    expect(() => roleClassOf('audit')).toThrow(
      'The Hub holds a role class audit, which the dashboard does not know.',
    );
    expect([costClassLabel('main'), costClassLabel('review'), costClassLabel('delegated')]).toEqual(
      ['Main', 'Review', 'Delegated'],
    );
    expect([costClassColor('main'), costClassColor('delegated'), costClassColor('review')]).toEqual(
      ['var(--plot)', 'var(--role-delegated)', 'var(--review-1)'],
    );
  });

  test('formats roleText for review seats, unknown seats, other roles, and none', () => {
    expect(roleText('review', 'breaker')).toBe('review · breaker');
    expect(roleText('review', null)).toBe('review · seat unknown');
    expect(roleText('implementation', null)).toBe('implementation');
    expect(roleText(null, null)).toBeNull();
  });
});

describe('shadeSeats', () => {
  test('orders known seats by cost with alphabetical tiebreak, unknown seat last with hatch, and preserves extra fields', () => {
    const shaded = shadeSeats([
      { cost: 500, seat: null },
      { cost: 2, requests: 1, seat: 'verifier' },
      { cost: 2, requests: 2, seat: 'architect' },
      { cost: 121.85, requests: 12, seat: 'breaker' },
    ]);
    expect(shaded.map((row) => [row.seat, row.shade])).toEqual([
      ['breaker', 'var(--review-1)'],
      ['architect', 'var(--review-2)'],
      ['verifier', 'var(--review-3)'],
      [null, 'var(--review-unknown)'],
    ]);
    expect(shaded[0]).toEqual({
      cost: 121.85,
      requests: 12,
      seat: 'breaker',
      shade: 'var(--review-1)',
    });
  });

  test('uses shared shade after the three costliest seats', () => {
    const shaded = shadeSeats([
      { cost: 5, seat: 'breaker' },
      { cost: 4, seat: 'architect' },
      { cost: 3, seat: 'verifier' },
      { cost: 2, seat: 'design-rater' },
      { cost: 1, seat: 'exitcritic' },
    ]);
    expect(shaded.map((row) => row.shade)).toEqual([
      'var(--review-1)',
      'var(--review-2)',
      'var(--review-3)',
      'var(--review-other)',
      'var(--review-other)',
    ]);
  });
});

const seats = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    cost: 100 - index,
    seat: `seat-${String(index)}`,
  }));

describe('listSeats', () => {
  test('lists up to SEATS_LISTED known seats in full, with unknown seat last', () => {
    const lines = listSeats([{ cost: 500, seat: null }, ...seats(SEATS_LISTED)]);
    expect(lines.map(({ key }) => key)).toEqual([
      'seat:seat-0',
      'seat:seat-1',
      'seat:seat-2',
      'seat:seat-3',
      'seat:seat-4',
      'seat:seat-5',
      'unknown',
    ]);
  });

  test('past six known seats, keeps five and rolls the rest into one line before the unknown seat', () => {
    const lines = listSeats([{ cost: 500, seat: null }, ...seats(SEATS_LISTED + 1)]);
    expect(
      lines.slice(4).map(({ cost, name, seats: rolled, shade }) => [name, cost, rolled, shade]),
    ).toEqual([
      ['seat-4', 96, ['seat-4'], 'var(--review-other)'],
      ['2 more seats', 95 + 94, ['seat-5', 'seat-6'], 'var(--review-other)'],
      ['seat unknown', 500, [null], 'var(--review-unknown)'],
    ]);
  });
});
