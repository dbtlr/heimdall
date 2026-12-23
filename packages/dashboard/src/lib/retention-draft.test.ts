import { afterEach, describe, expect, test } from 'bun:test';

import type { StoredRetention } from '@heimdall/schema';

import {
  barsText,
  growthOf,
  minutesSpan,
  mostText,
  reachView,
  retentionDraftingOf,
  retentionTasks,
  windowRefusal,
} from './retention-draft.ts';

afterEach(() => retentionTasks.clear());

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-23T21:33:00Z');
const daily = (rows: number[], over = 0) => ({
  bars: rows,
  bytes: 1400,
  oldestAt: new Date(NOW - rows.length * DAY + over).toISOString(),
  widthMs: DAY,
});
const FOURTEEN = Array.from({ length: 14 }, (_, day) => 100 + day);
const stored = (value: number | null): { stored: StoredRetention[] } => ({
  stored: [
    {
      field: 'rawVitalsDays',
      manager: null,
      origin: 'set',
      setAt: '2026-12-23T09:00:00.000Z',
      setBy: null,
      value,
    },
  ],
});

const draft = (text: string | undefined, base = 14, at: number | null = null) =>
  retentionDraftingOf(stored(at), 'rawVitalsDays', {
    base,
    isEditing: true,
    isPending: false,
    text,
  });

describe('a draft of a window', () => {
  test('is shorter or longer than what is stored, or than the built-in length', () => {
    expect(draft('7')).toMatchObject({ days: 7, isDrafted: true, isShorter: true });
    expect(draft('30')).toMatchObject({ days: 30, isDrafted: true, isShorter: false });
    expect(draft('14')).toMatchObject({ isDrafted: false });
    expect(draft(undefined)).toMatchObject({ days: 14, isDrafted: false, text: '14' });
    expect(draft('12', 10, 10)).toMatchObject({ isMoved: false, isShorter: false });
  });

  test('that is no length in range says so', () => {
    for (const text of ['', '1', '91', '7.5', 'soon', '-7', '1,4']) {
      expect(draft(text)).toMatchObject({ days: undefined, problem: { kind: 'value' } });
    }
  });

  test('knows that the stored length moved under it', () => {
    expect(draft('7', 14, 10).isMoved).toBe(true);
    expect(draft('10', 14, 10)).toMatchObject({ isDrafted: false, isMoved: false });
  });
});

describe('the bars of what is held', () => {
  test('at rest show every day kept, and the newest last', () => {
    const view = reachView(daily(FOURTEEN), { active: 14, days: 14, now: NOW });
    expect(view.parts).toHaveLength(14);
    expect(view.parts.every(({ kind }) => kind === 'kept')).toBe(true);
    expect(view.parts.at(-1)?.rows).toBe(113);
    expect(view).toMatchObject({ barDays: 1, cut: undefined, from: NOW - 14 * DAY, most: 113 });
  });

  test('a shorter window cuts them exactly where its cutoff is', () => {
    const view = reachView(daily(FOURTEEN), { active: 14, days: 7, now: NOW });
    expect(view.parts.filter(({ kind }) => kind === 'goes')).toHaveLength(7);
    expect(view.cut).toBeCloseTo(0.5);
  });

  test('a cutoff inside a week splits that week’s bar', () => {
    const weeks = { ...daily(Array.from({ length: 10 }, () => 5)), widthMs: 7 * DAY };
    const view = reachView(
      { ...weeks, oldestAt: new Date(NOW - 70 * DAY).toISOString() },
      { active: 90, days: 45, now: NOW },
    );
    const goes = view.parts.filter(({ kind }) => kind === 'goes');
    expect(goes.reduce((sum, { size }) => sum + size, 0)).toBeCloseTo(25 / 7);
    expect(view.parts.reduce((sum, { size }) => sum + size, 0)).toBeCloseTo(10);
  });

  test('a longer window has days yet to fill, and rows the due prune takes are no bar of their own', () => {
    const view = reachView(daily([1, ...FOURTEEN], DAY - 3_000_000), {
      active: 14,
      days: 30,
      now: NOW,
    });
    expect(view.parts.filter(({ kind }) => kind === 'empty')).toHaveLength(16);
    expect(view.parts.filter(({ kind }) => kind === 'kept')).toHaveLength(14);
  });

  test('an oldest day that is a little short is held, not yet to fill', () => {
    const short = daily(FOURTEEN, 600_000);
    const rest = reachView(short, { active: 14, days: 14, now: NOW });
    expect(rest.parts.map(({ kind }) => kind)).toEqual(FOURTEEN.map(() => 'kept'));
    const longer = reachView(short, { active: 14, days: 30, now: NOW });
    expect(longer.parts.filter(({ kind }) => kind === 'empty')).toHaveLength(16);
  });

  test('an oldest row just into another week leaves no blank bar', () => {
    const view = reachView(
      { ...daily([5, 5]), oldestAt: new Date(NOW - 14.2 * DAY).toISOString(), widthMs: 7 * DAY },
      { active: 365, days: 365, now: NOW },
    );
    expect(view.parts.filter(({ kind }) => kind === 'kept').map(({ rows }) => rows)).toEqual([
      5, 5,
    ]);
  });

  test('the longest raw window draws each of its days, and says so', () => {
    const ninety = daily(Array.from({ length: 90 }, () => 1000));
    const view = reachView(ninety, { active: 90, days: 90, now: NOW });
    expect(view.parts).toHaveLength(90);
    expect(barsText('rawVitalsDays', view.barDays)).toBe('Readings kept each day');
    expect(mostText(view)).toBe('Most in a day: 1,000');
  });

  test('ten years of weeks draw as fewer, wider bars', () => {
    const view = reachView(
      { ...daily([5]), widthMs: 7 * DAY },
      { active: 365, days: 3650, now: NOW },
    );
    expect(view.barDays).toBe(91);
    expect(view.parts.length).toBeLessThan(60);
  });
});

test('a longer window is full once its first day is, and takes room at the rate of what is held', () => {
  expect(growthOf(daily(FOURTEEN), { active: 14, days: 30, now: NOW })).toEqual({
    bytes: 1600,
    fullAt: NOW + 16 * DAY,
    wasPruned: true,
  });
  expect(growthOf(daily([1, 2]), { active: 14, days: 30, now: NOW })?.wasPruned).toBe(false);
});

const problem = (leastDays: number) => ({
  kind: 'window' as const,
  leastDays,
  limit: 'cpu.warningWindowMinutes',
  minutes: (leastDays - 1) * 1440,
  system: null,
});

test('the refusal that needs the most days is the one said', () => {
  expect(windowRefusal([problem(3), problem(5)])?.leastDays).toBe(5);
  expect([5760, 2160, 90, 60].map(minutesSpan)).toEqual([
    '4 days',
    '36 hours',
    '90 minutes',
    '1 hour',
  ]);
});
