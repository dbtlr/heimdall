import { expect, test } from 'bun:test';

import { emptyFleet } from './unpaired.ts';

const SEEN = Date.UTC(2026, 11, 18, 9);

test('a fleet with nothing to show is first setup, saved history only, or waiting for a first Report', () => {
  expect(emptyFleet([], 0)).toEqual({ kind: 'setup' });
  expect(emptyFleet([], 2)).toEqual({ kind: 'history' });
  expect(
    emptyFleet(
      [
        { lastSeenAt: undefined, name: 'laptop-1' },
        { lastSeenAt: undefined, name: 'server-1' },
      ],
      1,
    ),
  ).toEqual({ kind: 'waiting', names: ['laptop-1', 'server-1'] });
  expect(
    emptyFleet(
      [
        { lastSeenAt: undefined, name: 'laptop-1' },
        { lastSeenAt: SEEN, name: 'server-1' },
      ],
      0,
    ),
  ).toBeUndefined();
});
