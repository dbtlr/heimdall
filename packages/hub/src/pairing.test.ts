import { expect, test } from 'bun:test';

import { CODE_ALPHABET, newCode, readCode, showCode } from './pairing.ts';

test('newCode generates unique 8-character codes from the code alphabet', () => {
  for (let i = 0; i < 100; i += 1) {
    expect(newCode()).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/u);
  }
  expect(newCode()).not.toBe(newCode());
});

// Every byte value fills one code character. 256 is a multiple of 32, so when
// each byte value appears once, each character must appear exactly 8 times.
test('every random byte value maps to each character equally often', () => {
  let next = 0;
  const fill = (bytes: Uint8Array) => {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = next;
      next += 1;
    }
    return bytes;
  };
  const codes = Array.from({ length: 32 }, () => newCode(fill)).join('');

  const counts = new Map<string, number>();
  for (const char of codes) {
    counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  expect(codes).toHaveLength(256);
  expect([...counts.keys()].toSorted().join('')).toBe(CODE_ALPHABET);
  expect(new Set(counts.values())).toEqual(new Set([8]));
});

test('showCode formats a code as two groups of four joined by a dash', () => {
  expect(showCode('7K3MQ9XA')).toBe('7K3M-Q9XA');
});

test('readCode normalizes valid codes with or without dash, case, and outer whitespace', () => {
  for (const typed of ['7K3M-Q9XA', '7K3MQ9XA', '7k3m-q9xa', '  7K3M-Q9XA\n']) {
    expect(readCode(typed)).toBe('7K3MQ9XA');
  }
});

test('readCode rejects codes with invalid length, alphabet, dash placement, or internal whitespace', () => {
  for (const typed of [
    '7K3M-Q9X',
    '7K3M-Q9XAB',
    '7K3M-Q9XU',
    '7K3-MQ9XA',
    '7K3M--Q9XA',
    '7K3M Q9XA',
    '',
  ]) {
    expect(readCode(typed)).toBeUndefined();
  }
});

test('readCode rejects non-ASCII case-folding lookalikes and non-string inputs', () => {
  for (const typed of ['7K3M-Q9\u00DF', '7\u212A3M-Q9XA', 12_345_678]) {
    expect(readCode(typed)).toBeUndefined();
  }
});
