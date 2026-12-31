import { describe, expect, test } from 'bun:test';

import { summarizeFailures } from './test-summary.ts';

// Captured from Bun 1.4.4 as a shard writes it to stderr, with the checkout path shortened.
const REPORT = String.raw`
report.test.ts:
1 | import { describe, expect, test } from 'bun:test';
2 |
3 | describe('upload', () => {
4 |   test('retries once', () => { expect(1).toBe(2); });
                                             ^
error: expect(received).toBe(expected)

Expected: 2
Received: 1

      at <anonymous> (/repo/report.test.ts:4:42)
(fail) upload > retries once [0.40ms]
error: deliberate
refused: (fail) upload
# Unhandled error between tests
(pass) warns on a bad setting [0.05ms]
(fail) waits for the Hub [20.12ms]
  ^ this test timed out after 20ms.

pair.test.ts:
1 | import { describe, expect, test } from 'bun:test';
2 |
3 | describe('upload', () => {
4 |   test('retries once', () => { expect(1).toBe(2); });
                                             ^
error: expect(received).toBe(expected)

Expected: 2
Received: 1

      at <anonymous> (/repo/pair.test.ts:4:42)
(fail) upload > retries once [0.10ms]

load.test.ts:

# Unhandled error between tests
-------------------------------
1 | throw new Error('no such table');
              ^
error: no such table
      at /repo/load.test.ts:1:11
-------------------------------


 1 pass
 4 fail
 1 error
 2 expect() calls
Ran 5 tests across 3 files. [34.00ms]
`;

// The end of a long run, where Bun lists its failures again under no file.
const REPEATED = String.raw`
b.test.ts:
(fail) same name [0.05ms]
(fail) leaks [5.27ms]

1 tests skipped:
(skip) skipped one


2 tests failed:
(fail) same name [0.05ms]
(fail) leaks [5.27ms]

 31 pass
`;

const shard = (stderr: string, rest: { code?: number; timedOut?: boolean } = {}) => ({
  code: 1,
  name: 'hub-1',
  stderr,
  timedOut: false,
  ...rest,
});

describe('summarizeFailures', () => {
  test('lists each failed test by file, then each error between tests', () => {
    expect(summarizeFailures([shard(REPORT)])).toEqual([
      '[hub-1] report.test.ts: upload > retries once',
      '[hub-1] report.test.ts: waits for the Hub',
      '[hub-1] pair.test.ts: upload > retries once',
      '[hub-1] load.test.ts: error between tests: error: no such table',
    ]);
  });

  test('names a test once when a long run repeats its failures', () => {
    expect(summarizeFailures([shard(REPEATED)])).toEqual([
      '[hub-1] b.test.ts: same name',
      '[hub-1] b.test.ts: leaks',
    ]);
  });

  test('names a failure too fast for Bun to time', () => {
    const untimed = 'c.test.ts:\nerror: 0\n(fail) rejects a bad code\n';
    expect(summarizeFailures([shard(untimed)])).toEqual(['[hub-1] c.test.ts: rejects a bad code']);
  });

  test('reads the file headers of a hosted run', () => {
    const hosted = '::group::c.test.ts:\n(fail) leaks [5.27ms]\n\n::endgroup::\n';
    expect(summarizeFailures([shard(hosted)])).toEqual(['[hub-1] c.test.ts: leaks']);
  });

  test('says nothing about a shard that passed', () => {
    expect(summarizeFailures([shard(REPORT, { code: 0 })])).toEqual([]);
  });

  test('names a shard that ran out of time', () => {
    expect(summarizeFailures([shard('', { code: 137, timedOut: true })])).toEqual([
      '[hub-1] ran out of time and was stopped',
    ]);
  });

  test('names a shard that crashed without naming a test', () => {
    expect(summarizeFailures([shard('panic: Segmentation fault', { code: 139 })])).toEqual([
      '[hub-1] exited with code 139 and named no failed test',
    ]);
  });
});
