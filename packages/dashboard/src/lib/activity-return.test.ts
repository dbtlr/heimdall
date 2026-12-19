import { expect, test } from 'bun:test';

import { activityReturn, evidenceSearch, withActivityReturn } from './activity-return.ts';

const PIN = Date.UTC(2026, 11, 17, 23, 58);

test('an evidence link carries the Activity view it left, and the evidence page reads it back', () => {
  const view = {
    kind: 'stop' as const,
    pin: PIN,
    pinOn: 'server-1',
    range: '30d' as const,
    system: 'server-1',
  };

  const search = evidenceSearch(view);

  expect(search).toEqual({
    from: 'activity',
    kind: 'stop',
    pin: PIN,
    pinOn: 'server-1',
    range: '30d',
    system: 'server-1',
  });
  expect(activityReturn(search)).toEqual(view);
});

test('an evidence page opened from anywhere else, or with a damaged Activity view, keeps what it can validate', () => {
  expect(activityReturn({ kind: 'stop', range: '30d' })).toBeUndefined();
  expect(
    activityReturn({
      from: 'activity',
      kind: 'nonsense',
      pin: 'soon',
      pinOn: 'server-1',
      range: '1y',
    }),
  ).toEqual({ kind: undefined, pin: undefined, pinOn: undefined, range: '7d', system: undefined });
});

test('an evidence page keeps only a validated Activity view in its own search', () => {
  expect(withActivityReturn({ from: 'activity', kind: 'drift', range: '24h', stray: 'x' })).toEqual(
    {
      from: 'activity',
      kind: 'drift',
      range: '24h',
    },
  );
  expect(withActivityReturn({ kind: 'drift' })).toEqual({});
});
