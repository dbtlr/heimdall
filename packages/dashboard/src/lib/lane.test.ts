import { expect, test } from 'bun:test';

import { harnessColor } from './lane.ts';

test('Antigravity takes jade and any other Harness the neutral fallback', () => {
  expect(harnessColor('antigravity')).toBe('var(--chart-3)');
  expect(harnessColor('gemini-cli')).toBe('var(--harness-other)');
});
