import { expect, test } from 'bun:test';

import { phoneTabOf } from './sections.ts';

test('Doctor stays in More after following a measurement link', () => {
  expect(phoneTabOf('/doctor')).toBe('more');
});
