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
      { job: 7, system: 'server-1' },
      { job: 'backup', system: 'Server 1' },
      { job: 'x'.repeat(257), system: 'server-1' },
      { job: 'back\nup', system: 'server-1' },
    ]) {
      expect(jobsSearch(search)).toEqual({});
    }
  });
});
