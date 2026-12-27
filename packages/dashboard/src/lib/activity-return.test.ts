import { expect, test } from 'bun:test';

import {
  activityReturn,
  evidenceSearch,
  servicesReturn,
  servicesReturnSearch,
  withActivityReturn,
  withEvidenceReturn,
} from './activity-return.ts';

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

test('a Service page keeps the validated Services filters it was opened from, and only those', () => {
  const search = servicesReturnSearch({ status: ['down'], system: ['server-1'] });
  expect(search).toEqual({ from: 'services', status: ['down'], system: ['server-1'] });
  expect(servicesReturn(search)).toEqual({ status: ['down'], system: ['server-1'] });
  expect(servicesReturnSearch({ status: [], system: [] })).toEqual({});
  expect(withEvidenceReturn({ from: 'services', status: ['down', 'bogus'], stray: 'x' })).toEqual({
    from: 'services',
    status: ['down'],
  });
  expect(servicesReturn({ from: 'activity', status: ['down'] })).toBeUndefined();
});

test('a Service page keeps that it was opened from Maintenance, and nothing else beside it', () => {
  expect(withEvidenceReturn({ from: 'maintenance', status: ['down'], stray: 'x' })).toEqual({
    from: 'maintenance',
  });
  // A Condition is never opened from there.
  expect(withActivityReturn({ from: 'maintenance' })).toEqual({});
});
