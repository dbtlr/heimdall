import { describe, expect, test } from 'bun:test';

import type { JobsRow } from '../server/jobs-types.ts';
import type { JobRun } from '../server/system-detail-types.ts';
import { selectedJobView } from './job-runs.ts';
import { phraseText } from './phrase.ts';

const MINUTE = 60_000;
const DAY = 86_400_000;
// 14:20 UTC: a 13:30 backup failed, and a retry at 14:10 passed.
const NOW = Date.UTC(2026, 11, 18, 14, 20);
const AT_1330 = Date.UTC(2026, 11, 18, 13, 30);
const AT_1410 = Date.UTC(2026, 11, 18, 14, 10);
const TOMORROW_1330 = AT_1330 + DAY;

const run = (started: number, exitStatus: number, seconds = 50): JobRun => ({
  exitStatus,
  finished: started + seconds * 1000,
  started,
});

// Fourteen days of passing backups at 13:30, newest first, ending yesterday.
const earlier = Array.from({ length: 13 }, (_, day) => run(AT_1330 - (day + 1) * DAY, 0));

const row = (more: Partial<JobsRow>): JobsRow => ({
  at: undefined,
  graceMinutes: 60,
  lastRunAt: undefined,
  lastSuccess: undefined,
  latestRun: undefined,
  name: 'backup',
  nextDue: TOMORROW_1330,
  schedule: [{ hour: 13, minute: 30 }],
  scheduler: 'systemd',
  state: 'ok',
  strip: [],
  system: 'studio-1',
  timeZone: 'UTC',
  wasDueAt: undefined,
  ...more,
});

const text = (phrase: Parameters<typeof phraseText>[0]) => phraseText(phrase, 'UTC');

describe('selectedJobView', () => {
  test('an open failure reads Failed, and its run is the open one, not a historical one', () => {
    const failed = run(AT_1330, 1, 12);
    const view = selectedJobView(
      row({ latestRun: failed, state: 'failing' }),
      [failed, ...earlier],
      NOW,
    );
    expect(view.outcome).toBe('failed');
    expect(text(view.latest)).toBe('Failed 13:30 · 12 s · Exit 1');
    expect(view.shown[0]).toMatchObject({ failed: true, historical: false });
  });

  test('a retry that passes reads Recovered, keeps the failure findable as historical and leaves Next due alone', () => {
    const failed = run(AT_1330, 1, 12);
    const retry = run(AT_1410, 0, 54);
    const view = selectedJobView(
      row({ latestRun: retry, state: 'ok' }),
      [retry, failed, ...earlier].slice(0, 14),
      NOW,
    );
    expect(view.outcome).toBe('recovered');
    expect(text(view.latest)).toBe('Passed 14:10 · 54 s · Exit 0 · Previous run failed');
    expect(view.shown.map(({ failed: bad, historical }) => [bad, historical])).toEqual([
      [false, false],
      [true, true],
      [false, false],
    ]);
    expect(view.due.label).toBe('Next due');
    expect(view.due.phrase).toContainEqual({ at: TOMORROW_1330, format: 'ahead', now: NOW });
  });

  test('a pass after the recovery reads Passed, while the failure stays among the runs', () => {
    const failed = run(AT_1330 - DAY, 1);
    const retry = run(AT_1410 - DAY, 0);
    const today = run(AT_1330, 0);
    const view = selectedJobView(
      row({ latestRun: today, state: 'ok' }),
      [today, retry, failed, ...earlier].slice(0, 14),
      NOW,
    );
    expect(view.outcome).toBe('passed');
    expect(view.shown[2]).toMatchObject({ failed: true, historical: true });
  });

  test('shows the newest three runs and keeps the rest of the fourteen one step away', () => {
    const view = selectedJobView(
      row({ latestRun: earlier[0], state: 'ok' }),
      [run(AT_1330, 0), ...earlier],
      NOW,
    );
    expect(view.shown).toHaveLength(3);
    expect(view.earlier).toHaveLength(11);
    expect(view.shown[0]?.started).toBe(AT_1330);
    expect(view.earlier.at(-1)?.started).toBe(AT_1330 - 13 * DAY);
  });

  test('an overdue job names its deadline and its last success, not a run outcome', () => {
    const view = selectedJobView(
      row({
        lastSuccess: earlier[0],
        latestRun: earlier[0],
        state: 'overdue',
        wasDueAt: AT_1330 - 60 * MINUTE,
      }),
      earlier,
      NOW,
    );
    expect(view.outcome).toBe('overdue');
    expect(text(view.latest)).toBe('Last success Thu 13:30');
    expect(view.due.label).toBe('Deadline');
    expect(text(view.due.phrase)).toBe('was due 12:30 · grace 1 h');
  });

  // A failed run whose grace then passes holds Job failing and Job overdue
  // open together; the job reads Failed, and its missed deadline still shows.
  test('a failing job that is also overdue names the deadline it missed', () => {
    const failed = run(AT_1330, 1, 12);
    const view = selectedJobView(
      row({ latestRun: failed, state: 'failing', wasDueAt: AT_1330 }),
      [failed, ...earlier],
      NOW + 60 * MINUTE,
    );
    expect(view.outcome).toBe('failed');
    expect(view.due.label).toBe('Deadline');
    expect(text(view.due.phrase)).toBe('was due 13:30 · grace 1 h');
  });

  test('a job overdue before its first run says no run is recorded', () => {
    const view = selectedJobView(
      row({ state: 'overdue', wasDueAt: AT_1330 - 60 * MINUTE }),
      [],
      NOW,
    );
    expect(view.outcome).toBe('overdue');
    expect(text(view.latest)).toBe('No run recorded');
    expect(view.shown).toEqual([]);
  });

  test('a failing job whose latest run the Hub no longer holds does not read as one that never ran', () => {
    const view = selectedJobView(
      row({ latestRun: 'unavailable', state: 'failing' }),
      undefined,
      NOW,
    );
    expect(view.outcome).toBe('failed');
    expect(text(view.latest)).toBe('Unavailable');
  });

  test('a job that has not run yet is unknown, and a System without run history has no runs to list', () => {
    expect(selectedJobView(row({ state: 'due' }), [], NOW).outcome).toBe('not-run');
    const mirrored = run(AT_1330, 0);
    const view = selectedJobView(
      row({ latestRun: mirrored, state: 'ok', strip: undefined }),
      undefined,
      NOW,
    );
    expect(view.outcome).toBe('passed');
    expect(view.runs).toBeUndefined();
    expect(text(view.latest)).toBe('Passed 13:30 · 50 s · Exit 0');
  });

  test('labels the strip with its actual runs, oldest first, and counts missed times apart', () => {
    const strip = [
      { at: AT_1330 - DAY, kind: 'ok' as const },
      { at: AT_1330, kind: 'failed' as const },
    ];
    expect(selectedJobView(row({ strip }), [], NOW).stripLabel).toBe('Last 2 runs · Oldest first');
    const missed = { at: AT_1330 - 2 * DAY, kind: 'missed' as const };
    const labelOf = (cells: JobsRow['strip']) =>
      selectedJobView(row({ strip: cells }), [], NOW).stripLabel;
    expect(labelOf([missed, ...strip])).toBe('Last 2 runs · 1 missed · Oldest first');
    expect(labelOf([missed])).toBe('1 missed · Oldest first');
    expect(selectedJobView(row({ strip: [] }), [], NOW).stripLabel).toBeUndefined();
  });
});
