import { expect, test } from 'bun:test';

import type { DatedPrice } from '@heimdall/schema';

import { priceHistory } from './price-history.ts';
import type { PriceHistory } from './price-history.ts';

const NOW = Date.parse('2026-12-22T14:40:00Z');
const price = (source: DatedPrice['source'], from: string, over: Partial<DatedPrice> = {}) => ({
  contextWindow: 1000,
  from,
  input: 5,
  output: 25,
  promptOver: null,
  source,
  ...over,
});
const day = (at: number) => new Date(at).toISOString().slice(5, 10);
const drawn = ({ tiers }: PriceHistory) =>
  tiers.map(({ lanes, promptOver }) => [
    promptOver,
    Object.fromEntries(
      lanes.map(({ key, segments }) => [
        key,
        segments.map(({ from, state, to }) => `${state} ${day(from)} ${day(to)}`),
      ]),
    ),
  ]);

const PRICES = [
  price('bundled', '2026-01-01'),
  price('fetched', '2020-01-01'),
  price('override', '2026-12-01', { input: 4.8, output: 24 }),
];

test('a lane is in use until a lane above it starts, and outranked from then on', () => {
  const history = priceHistory(PRICES, { now: NOW });
  const [from, to] = [day(history.window.from), day(history.window.to)];
  expect(drawn(history)).toEqual([
    [
      null,
      {
        bundled: [`outranked ${from} ${to}`],
        fetched: [`inUse ${from} 12-01`, `outranked 12-01 ${to}`],
        override: [`inUse 12-01 ${to}`],
      },
    ],
  ]);
  expect(history.ticks.map(({ label }) => label)).toEqual(['7 Nov', '1 Dec', '22 Dec']);
});

test('a tiered draft is drawn on its own tier, where nothing is fetched and every prompt’s price still applies', () => {
  const draft = {
    from: '2026-12-22',
    isRemoval: false,
    label: '$9.60 in, $36 out',
    promptOver: 200_000,
  };
  const [, tier] = priceHistory(PRICES, { draft, now: NOW }).tiers;
  expect(tier).toMatchObject({
    inForce: null,
    lanes: [
      {
        key: 'override',
        segments: [{ place: 'above', state: 'draft', text: '$9.60 in, $36 out' }],
      },
      { key: 'fetched', segments: [] },
    ],
    promptOver: 200_000,
  });
  const active = priceHistory(
    [...PRICES, price('override', '2026-12-22', { promptOver: 200_000 })],
    {
      now: NOW,
    },
  );
  expect(active.tiers[1]?.inForce).toBe(200_000);
});

const over = (promptOver: number, from: string) => price('override', from, { promptOver });

test('a tier without a price today takes the highest one under it, all prompts’, or none', () => {
  const draft = { from: '2026-12-22', isRemoval: false, label: undefined, promptOver: 272_000 };
  const inForce = (prices: DatedPrice[]) =>
    priceHistory(prices, { draft, now: NOW }).tiers.at(-1)?.inForce;
  expect(inForce([...PRICES, over(200_000, '2026-12-01')])).toBe(200_000);
  expect(inForce([...PRICES, over(200_000, '2027-01-01')])).toBeNull();
  expect(inForce([])).toBeUndefined();
});

test('a draft on days that an override covers has a lane of its own', () => {
  const draft = { from: '2026-12-01', isRemoval: false, label: undefined, promptOver: null };
  const [base] = priceHistory(PRICES, { draft, now: NOW }).tiers;
  expect(base?.lanes.map(({ key }) => key)).toEqual(['override', 'draft', 'fetched', 'bundled']);
  const before = priceHistory(PRICES, { draft: { ...draft, from: '2026-11-20' }, now: NOW });
  expect(before.tiers[0]?.lanes[0]?.segments.map(({ state }) => state)).toEqual(['inUse', 'draft']);
});

test('of many short changes the newest has its label above, the rest keep what fits inside, and changes older than the days drawn are counted', () => {
  const fetched = Array.from({ length: 6 }, (_, n) =>
    price('fetched', `2026-12-${String(10 + n * 2)}`, { input: n + 1 }),
  );
  const old = [price('fetched', '2020-01-01'), price('fetched', '2026-03-01')];
  const history = priceHistory([...old, ...fetched], { now: NOW });
  expect(history.earlier).toBe(1);
  const places = history.tiers[0]?.lanes[0]?.segments.map(({ place }) => place) ?? [];
  expect(places.at(-1)).toBe('above');
  expect(places.filter((place) => place === 'above').length).toBeLessThan(3);
  expect(places.at(-2)).toBe('inside');
});
