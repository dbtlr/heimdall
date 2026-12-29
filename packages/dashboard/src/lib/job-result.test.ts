import { expect, test } from 'bun:test';

import { jobResult } from './job-result.ts';

const run = (started: number, exitStatus: number) => ({
  exitStatus,
  finished: started + 1,
  started,
});
const NONE = { latestRun: undefined, latestSuccess: undefined };
const PASSED = run(20, 0);
const FAILED = run(30, 1);

const result = (over: Partial<Parameters<typeof jobResult>[0]>) =>
  jobResult({ failing: false, mirrored: NONE, runsSent: true, stored: undefined, ...over });

test('a dropped run falls back to the newest stored one, and the last success to the newest that passed', () => {
  expect(result({ stored: { latestRun: PASSED, latestSuccess: PASSED } })).toEqual({
    lastSuccess: PASSED,
    latestRun: { ...PASSED, fromHistory: true },
  });
  expect(result({ failing: true, stored: { latestRun: FAILED, latestSuccess: PASSED } })).toEqual({
    lastSuccess: PASSED,
    latestRun: { ...FAILED, fromHistory: true },
  });
});

test('a failing job whose newest stored run passed has no latest run to name', () => {
  expect(result({ failing: true, stored: { latestRun: PASSED, latestSuccess: PASSED } })).toEqual({
    lastSuccess: PASSED,
    latestRun: 'unavailable',
  });
});

test('a job with no history is unavailable when its run was dropped, and never ran when it was not', () => {
  expect(result({ stored: NONE })).toEqual({
    lastSuccess: 'unavailable',
    latestRun: 'unavailable',
  });
  expect(result({})).toEqual({ lastSuccess: undefined, latestRun: undefined });
});

test('the newer of the mirrored and the stored run counts, for the latest run and for the success', () => {
  const mirrored = { latestRun: PASSED, latestSuccess: PASSED };
  expect(result({ mirrored, stored: { latestRun: FAILED, latestSuccess: PASSED } })).toEqual({
    lastSuccess: PASSED,
    latestRun: { ...FAILED, fromHistory: true },
  });
  expect(result({ mirrored, stored: { latestRun: run(10, 1), latestSuccess: run(5, 0) } })).toEqual(
    { lastSuccess: PASSED, latestRun: PASSED },
  );
});

test('a run recorded again under the same start counts as the history has it', () => {
  const again = { ...FAILED, exitStatus: 0 };
  expect(
    result({
      failing: true,
      mirrored: { latestRun: FAILED, latestSuccess: undefined },
      stored: { latestRun: again, latestSuccess: again },
    }),
  ).toEqual({ lastSuccess: again, latestRun: 'unavailable' });
  // The other way round, the kept success is no success any more.
  const failed = { ...PASSED, exitStatus: 1 };
  const mirrored = { latestRun: PASSED, latestSuccess: PASSED };
  const stored = { latestRun: failed, latestSuccess: undefined, successFailed: true };
  expect(result({ mirrored, stored })).toEqual({
    lastSuccess: 'unavailable',
    latestRun: { ...failed, fromHistory: true },
  });
});

test('a mirrored failure with no success never succeeded', () => {
  expect(
    result({
      failing: true,
      mirrored: { latestRun: FAILED, latestSuccess: undefined },
    }),
  ).toEqual({ lastSuccess: undefined, latestRun: FAILED });
});
