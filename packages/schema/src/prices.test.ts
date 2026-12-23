import { expect, test } from 'bun:test';

import {
  inUseAt,
  overrideField,
  overrideProblems,
  readOverrideField,
  readPriceSource,
  shownPriceSource,
} from './prices.ts';
import type { DatedPrice } from './prices.ts';

test.each([
  { model: 'gpt-6.2-sol', validFrom: '2026-11-15' },
  { model: 'vendor/coder@2026-01-01', promptOver: 272_000, validFrom: '2026-11-15' },
  { model: 'coder@7', validFrom: '2026-11-15' },
])('the field of an override names it and nothing else: %o', (identity) => {
  expect(readOverrideField(overrideField(identity))).toEqual(identity);
});

test('a field that names no override reads as none', () => {
  for (const field of ['source', 'override.', 'override.m', 'override.m@2026-02-30']) {
    expect(readOverrideField(field)).toBeUndefined();
  }
});

const ENTRY = { contextWindow: 1000, input: 1, model: 'm', output: 2, validFrom: '2026-01-01' };

test('each part of an override that breaks a rule is named', () => {
  expect(overrideProblems(ENTRY)).toEqual([]);
  const parts = (change: object) => overrideProblems({ ...ENTRY, ...change }).map((p) => p.part);
  expect(parts({ input: -1 })).toEqual(['input']);
  expect(parts({ model: 'm-20260101' })).toEqual(['model']);
  expect(parts({ model: 'unknown' })).toEqual(['model']);
  expect(parts({ validFrom: '2026-02-30' })).toEqual(['validFrom']);
  // PostgreSQL has no year 0.
  expect(parts({ validFrom: '0000-01-01' })).toEqual(['validFrom']);
  expect(parts({ contextWindow: 0, promptOver: 0.5 })).toEqual(['contextWindow', 'promptOver']);
});

test('a price source is a list address without credentials, litellm, or off', () => {
  expect(readPriceSource('off')).toBe('off');
  expect(readPriceSource('litellm')).toStartWith('https://raw.githubusercontent.com/');
  expect(readPriceSource(' http://prices.example/l.json ')).toBe('http://prices.example/l.json');
  for (const typed of ['ftp://prices.example/l', 'https://u:p@prices.example/l', 'prices', '']) {
    expect(readPriceSource(typed)).toBeUndefined();
  }
});

test('a reader sees that a list address has a query, never what is in it', () => {
  expect(shownPriceSource('https://prices.example/l.json?key=s3cret#x')).toBe(
    'https://prices.example/l.json?…',
  );
  expect(shownPriceSource('https://prices.example/l.json')).toBe('https://prices.example/l.json');
  // So it cannot be sent back as if it were the address.
  expect(readPriceSource('https://prices.example/l.json?…')).toBeUndefined();
});

const price = (source: DatedPrice['source'], from: string, input: number): DatedPrice => ({
  contextWindow: 1000,
  from,
  input,
  output: 1,
  promptOver: null,
  source,
});

test('within a tier an override wins over a fetched price of any date, and a fetched one over a bundled one', () => {
  const prices = [
    price('bundled', '2026-01-01', 1),
    price('fetched', '2026-02-01', 2),
    price('fetched', '2026-04-01', 3),
    price('override', '2026-03-01', 4),
    { ...price('override', '2026-01-01', 9), promptOver: 200_000 },
  ];
  const inputOn = (day: string) => inUseAt(prices, null, day)?.input;
  expect(inputOn('2025-12-31')).toBeUndefined();
  expect(inputOn('2026-01-31')).toBe(1);
  expect(inputOn('2026-02-01')).toBe(2);
  expect(inputOn('2026-04-02')).toBe(4);
  expect(inUseAt(prices, 200_000, '2026-04-02')?.input).toBe(9);
});
