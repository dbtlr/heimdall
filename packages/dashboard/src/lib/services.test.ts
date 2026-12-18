import { describe, expect, test } from 'bun:test';

import { filterServices, serviceFilterCounts, serviceStatus, sortServices } from './services.ts';
import type { ServiceSummary } from './services.ts';

const UP = [{ state: 'up' }, { state: 'up' }];
const FAILING = [{ state: 'up' }, { state: 'down' }];
const awake = { asleep: false, current: true, down: false };

describe('serviceStatus', () => {
  test('current passing checks make a Service up', () => {
    expect(serviceStatus({ ...awake, held: UP })).toEqual({ lastKnown: false, status: 'up' });
  });

  test('without checks a Service is unknown', () => {
    expect(serviceStatus({ ...awake, held: [] })).toEqual({ lastKnown: false, status: 'unknown' });
  });

  test('a failing check without Service down leaves a Service unknown', () => {
    expect(serviceStatus({ ...awake, held: FAILING })).toEqual({
      lastKnown: false,
      status: 'unknown',
    });
  });

  test('old checks on an awake System cannot establish up', () => {
    expect(serviceStatus({ ...awake, current: false, held: UP })).toEqual({
      lastKnown: false,
      status: 'unknown',
    });
  });

  test('checks held while the System sleeps make it up as last known', () => {
    expect(serviceStatus({ asleep: true, current: false, down: false, held: UP })).toEqual({
      lastKnown: true,
      status: 'up',
    });
    expect(serviceStatus({ asleep: true, current: false, down: false, held: FAILING })).toEqual({
      lastKnown: false,
      status: 'unknown',
    });
  });

  test('an open Service down wins over passing checks, current or held', () => {
    expect(serviceStatus({ ...awake, down: true, held: UP })).toEqual({
      lastKnown: false,
      status: 'down',
    });
    expect(serviceStatus({ asleep: true, current: false, down: true, held: UP })).toEqual({
      lastKnown: false,
      status: 'down',
    });
  });
});

const row = (
  name: string,
  status: ServiceSummary['status'],
  more: Partial<ServiceSummary> = {},
): ServiceSummary => ({
  downSince: undefined,
  lastKnownAt: undefined,
  latestStopAt: undefined,
  name,
  restarted: false,
  status,
  system: 'server-1',
  update: undefined,
  version: '1.0.0',
  ...more,
});

describe('repeated recoveries', () => {
  // Restarted Services that recovered, some more than once, beside one down.
  const rows = [
    row('worker', 'up', { restarted: true }),
    row('api', 'down'),
    row('cache', 'up', { restarted: true }),
    row('web', 'up'),
    row('queue', 'unknown', { restarted: true }),
  ];

  test('add no sort priority: only down leads', () => {
    expect(sortServices(rows).map(({ name }) => name)).toEqual([
      'api',
      'cache',
      'web',
      'worker',
      'queue',
    ]);
  });

  test('stay findable through the restarted filter, counted beside their status', () => {
    const filters = { status: ['restarted' as const], system: [] };
    expect(filterServices(rows, filters).map(({ name }) => name)).toEqual([
      'worker',
      'cache',
      'queue',
    ]);
    expect(serviceFilterCounts(rows, { status: [], system: [] }).status).toEqual({
      down: 1,
      restarted: 3,
      unknown: 1,
      up: 3,
      updates: 0,
    });
  });
});
