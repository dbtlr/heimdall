import { expect, test } from 'bun:test';

import { readingText } from './doctor.ts';
import { phoneTabOf } from './sections.ts';

test('Doctor stays in More after following a measurement link', () => {
  expect(phoneTabOf('/doctor')).toBe('more');
});

test('peak duration drops fractional noise without rounding a lower bound up', () => {
  const peak = { quality: 'lower_bound', statistic: 'peak_ms' } as const;
  expect(readingText({ ...peak, value: 523.956789 })).toBe('At least 523 ms');
  expect(readingText({ ...peak, value: 10298.678 })).toBe('At least 10.2 s');
  expect(readingText({ ...peak, quality: 'complete', value: 10298.678 })).toBe('10.3 s');
});
