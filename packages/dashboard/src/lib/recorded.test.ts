import { expect, test } from 'bun:test';

import type { RecordedJob } from '../server/system-detail-types.ts';
import { jobLine } from './recorded.ts';

const NOW = Date.UTC(2026, 11, 14, 14);
const HOUR = 3_600_000;

const job = (more: Partial<RecordedJob> = {}): RecordedJob => ({
  latestRun: undefined,
  name: 'backup',
  nextRunAt: undefined,
  open: [],
  schedule: [{ hour: 3, minute: 0 }],
  ...more,
});

// The words of a line, with any time shown as a marker, since times render
// in the browser's zone.
const words = (line: ReturnType<typeof jobLine>) =>
  line.text.map((part) => (typeof part === 'string' ? part : '<time>')).join('');

test('a job overdue before its first run warns and says both the deadline and the missing run', () => {
  const line = jobLine(job({ open: ['job_overdue'] }), NOW);
  expect(line.state).toBe('warning');
  expect(words(line)).toBe('Daily at 03:00. No run recorded yet. Overdue.');
});

test('a new job not yet due stays unknown and says only that no run is recorded', () => {
  const line = jobLine(job(), NOW);
  expect(line.state).toBe('unknown');
  expect(words(line)).toBe('Daily at 03:00. No run recorded yet.');
});

test('a job whose earlier run succeeded and then missed a deadline warns and keeps the success', () => {
  const line = jobLine(
    job({
      latestRun: { exitStatus: 0, finished: NOW - 35 * HOUR + 120_000, started: NOW - 35 * HOUR },
      open: ['job_overdue'],
    }),
    NOW,
  );
  expect(line.state).toBe('warning');
  expect(words(line)).toBe('Daily at 03:00. Last run <time>, succeeded in 2 min. Overdue.');
});

test('a failing job stays bad when it is also overdue', () => {
  const line = jobLine(
    job({
      latestRun: { exitStatus: 2, finished: NOW - 35 * HOUR + 60_000, started: NOW - 35 * HOUR },
      open: ['job_failing', 'job_overdue'],
    }),
    NOW,
  );
  expect(line.state).toBe('bad');
  expect(words(line)).toBe(
    'Daily at 03:00. Last run <time>, failed with exit status 2 after 1 min. Overdue.',
  );
});

test('a failing job stays bad while its latest run is unavailable, and does not read as one that never ran', () => {
  const line = jobLine(job({ latestRun: 'unavailable', open: ['job_failing'] }), NOW);
  expect(line.state).toBe('bad');
  expect(words(line)).toBe('Daily at 03:00. Failing. Latest run unavailable.');
});
