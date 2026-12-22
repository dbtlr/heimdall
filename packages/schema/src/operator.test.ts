import { expect, test } from 'bun:test';

import { readDisplayName } from './operator.ts';

test.each([
  ['  Desk Firefox \n', 'Desk Firefox'],
  ['\u{1F4F1}'.repeat(40), '\u{1F4F1}'.repeat(40)],
  ['Cafe\u0301', 'Caf\u00E9'],
])('the display name %j is stored as %j', (typed, stored) => {
  expect(readDisplayName(typed)).toBe(stored);
});

test.each(['', '   ', 'x'.repeat(41), 'a\u0000b', 'a\nb', 'a\u001B[2Jb', 'a\uD800'])(
  '%j is not a display name',
  (typed) => {
    expect(readDisplayName(typed)).toBeUndefined();
  },
);
