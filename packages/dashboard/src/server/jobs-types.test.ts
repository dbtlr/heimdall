import { describe, expect, test } from 'bun:test';

import { jobsSearch } from './jobs-types.ts';

describe('jobsSearch', () => {
  test('selects a job only when both keys name one', () => {
    expect(jobsSearch({ job: 'backup', system: 'server-1' })).toEqual({
      job: 'backup',
      system: 'server-1',
    });
    for (const search of [
      {},
      { system: 'server-1' },
      { job: 'backup' },
      { job: '', system: 'server-1' },
      { job: ['backup'], system: 'server-1' },
      { job: 1.5, system: 'server-1' },
      { job: -7, system: 'server-1' },
      { job: 'backup', system: 'Server 1' },
      { job: 'x'.repeat(257), system: 'server-1' },
      { job: 'back\nup', system: 'server-1' },
    ]) {
      expect(jobsSearch(search)).toEqual({});
    }
  });

  // The router reads a hand-typed `?job=2024` as JSON, so it arrives as a
  // number; links the dashboard builds quote it and arrive as text.
  test('reads a name the router parsed as a whole number as that name', () => {
    expect(jobsSearch({ job: 2024, system: 2024 })).toEqual({ job: '2024', system: '2024' });
  });
});
