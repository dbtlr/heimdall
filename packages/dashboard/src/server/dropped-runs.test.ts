import { expect, test } from 'bun:test';

import { NOW, report, startHub, storeReport, timeline } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';

import { evidenceWords } from '../lib/attention.ts';
import { exceptionView } from '../lib/fleet-board.ts';
import { jobWords } from '../lib/home-jobs.ts';
import { selectedJobView } from '../lib/job-runs.ts';
import { latestRunWords } from '../lib/jobs.ts';
import { phraseText } from '../lib/phrase.ts';
import type { Phrase } from '../lib/phrase.ts';
import { jobLine } from '../lib/recorded.ts';
import { readAttention } from './attention.ts';
import { readFleetBoard } from './fleet-board.ts';
import { readJobEvidence, readJobs } from './jobs.ts';
import { readSystemRecords } from './system-detail.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const { addCondition } = timeline(NOW);
const at = (ms: number) => new Date(ms);
const text = (phrase: Phrase | undefined) => phraseText(phrase ?? [], 'UTC');

const addSystem = async (h: Hub, overBudgetBytes: number | null) => {
  await storeReport(h.db.sql, {
    onWarn: (message) => h.warnings.push(message),
    receivedAt: NOW,
    report: report('server-1', [NOW]),
    token: 'server-token',
  });
  await h.db.sql`UPDATE systems SET time_zone = 'UTC' WHERE name = 'server-1'`;
  await h.db.sql`
    INSERT INTO run_sets (system, sent_at, received_at, over_budget_bytes)
    VALUES ('server-1', ${at(NOW)}, ${at(NOW)}, ${overBudgetBytes})
  `;
};

// Records `name`, stores its runs, each [hours ago, exit status], and opens its Conditions.
const addJob = async (
  h: Hub,
  name: string,
  runs: readonly (readonly [number, number])[],
  open: readonly ('job_failing' | 'job_overdue')[] = [],
) => {
  const record = JSON.stringify({
    label: name,
    name,
    schedule: [{ hour: 3, minute: 0 }],
    scheduler: 'launchd',
  });
  await h.db.sql`
    INSERT INTO mirrored_records (system, kind, name, record)
    VALUES ('server-1', 'job', ${name}, ${record}::text::jsonb)
  `;
  for (const [hours, exitStatus] of runs) {
    const started = NOW - hours * HOUR;
    // oxlint-disable-next-line no-await-in-loop -- fixture rows.
    await h.db.sql`
      INSERT INTO job_runs (system, job, started_at, finished_at, exit_status, sent_at, received_at)
      VALUES ('server-1', ${name}, ${at(started)}, ${at(started + MINUTE)}, ${exitStatus},
        ${at(NOW)}, ${at(NOW)})
    `;
  }
  for (const kind of open) {
    // oxlint-disable-next-line no-await-in-loop -- fixture rows.
    await addCondition(h.db.sql, {
      kind,
      raisedAt: -1800,
      reason: 'Reason.',
      subject: name,
      system: 'server-1',
    });
  }
};

// A run of `job` as a Report carries it.
const wireTime = (ms: number) => at(ms).toISOString().replace('.000Z', 'Z');
type JobRun = { exitStatus: number; finished: string; job: string; started: string };
const jobRun = (job: string, hours: number, exitStatus: number): JobRun => {
  const started = NOW - hours * HOUR;
  return { exitStatus, finished: wireTime(started + MINUTE), job, started: wireTime(started) };
};

// What each page says of the job `name`.
const pagesOf = async (h: Hub, name: string) => {
  const { sql } = h.db;
  const { jobs, selection } = await readJobs(sql, {
    now: NOW,
    selection: { job: name, system: 'server-1' },
  });
  const listed = jobs.find((job) => job.name === name);
  const board = await readFleetBoard(sql, { now: NOW, unpaired: false });
  const fleet = board.jobs.recent.find((job) => job.name === name);
  const { recorded } = await readSystemRecords(sql, { name: 'server-1', now: NOW });
  const record = recorded.jobs.find((job) => job.name === name);
  if (listed === undefined || fleet === undefined || record === undefined) {
    throw new Error(`no job ${name}`);
  }
  const runs = selection?.found === true ? selection.runs : undefined;
  const line = jobLine(record, NOW);
  const items = await readAttention(sql, {
    now: NOW,
    systems: [{ name: 'server-1', paired: true }],
  });
  return {
    attention: items
      .filter(({ subject }) => subject === name)
      .map((item) => text(evidenceWords(item, NOW).observedShort)),
    exceptions: board.exceptions.shown
      .filter(({ item }) => item.subject === name)
      .map((item) => text(exceptionView(item, NOW).when)),
    home: text(jobWords(fleet, NOW)),
    list: text(latestRunWords(listed, NOW)),
    states: [listed.state, fleet.state, line.state],
    system: text(line.text),
    viewRuns: text(selectedJobView(listed, runs, NOW).latest),
  };
};

test('a dropped run of a job that is not failing reads as its newest stored run on every page', async () => {
  await using h = await startHub();
  await addSystem(h, 2_000_000);
  await addJob(h, 'rotate', [
    [2, 0],
    [26, 1],
  ]);

  expect(await pagesOf(h, 'rotate')).toEqual({
    attention: [],
    exceptions: [],
    home: 'ok 10:01',
    list: '10:00 · 1 min · exit 0',
    states: ['ok', 'ok', 'good'],
    system: 'Daily at 03:00. Last run 10:00, succeeded in 1 min.',
    viewRuns: 'Passed 10:00 · 1 min · Exit 0 · Previous run failed',
  });
  // The raw evidence the MCP answers give stays as the Hub mirrors it.
  const { jobs } = await readJobEvidence(h.db.sql, NOW, { system: 'server-1' });
  expect(jobs[0]).toMatchObject({ latestRun: undefined, state: 'due' });
});

test('a failing job names its stored failure, and no run when the newest stored one passed', async () => {
  await using h = await startHub();
  await addSystem(h, 2_000_000);
  await addJob(
    h,
    'backup',
    [
      [2, 1],
      [5, 0],
    ],
    ['job_failing'],
  );
  await addJob(h, 'sync', [[2, 0]], ['job_failing']);
  await addJob(
    h,
    'both',
    [
      [2, 1],
      [30, 0],
    ],
    ['job_failing', 'job_overdue'],
  );

  expect(await pagesOf(h, 'backup')).toEqual({
    attention: ['Exit status 1'],
    exceptions: ['Last success 07:00'],
    home: 'failed 10:01',
    list: '10:00 · 1 min · exit 1',
    states: ['failing', 'failing', 'bad'],
    system: 'Daily at 03:00. Last run 10:00, failed with exit status 1 after 1 min.',
    viewRuns: 'Failed 10:00 · 1 min · Exit 1',
  });
  const both = await pagesOf(h, 'both');
  expect(both.attention.toSorted()).toEqual(['Exit status 1', 'Last success Mon 06:00']);
  expect(both.exceptions).toEqual(['Last success Mon 06:00', 'Last success Mon 06:00']);
  expect(await pagesOf(h, 'sync')).toEqual({
    attention: ['Run unavailable'],
    exceptions: ['Last success 10:00'],
    home: 'failed',
    list: 'unavailable',
    states: ['failing', 'failing', 'bad'],
    system: 'Daily at 03:00. Failing. Latest run unavailable.',
    viewRuns: 'Unavailable',
  });
});

test('an overdue job names its newest stored success, however many runs failed since, and is not red for them', async () => {
  await using h = await startHub();
  await addSystem(h, 2_000_000);
  const failures = Array.from({ length: 15 }, (_, index) => [index / 10 + 1, 1] as const);
  await addJob(h, 'prune', [...failures, [5, 0]], ['job_overdue']);

  expect(await pagesOf(h, 'prune')).toEqual({
    attention: ['Last success 07:00'],
    exceptions: ['Last success 07:00'],
    home: 'overdue since 11:30',
    list: '11:00 · 1 min · exit 1',
    states: ['overdue', 'overdue', 'warning'],
    system: 'Daily at 03:00. Last run 11:00, failed with exit status 1 after 1 min. Overdue.',
    viewRuns: 'Last success 07:00',
  });
});

test('a stored failure with no Condition open is named without making the job failing', async () => {
  await using h = await startHub();
  await addSystem(h, 2_000_000);
  await addJob(h, 'copy', [[2, 1]]);

  expect(await pagesOf(h, 'copy')).toMatchObject({
    home: 'failed 10:01',
    list: '10:00 · 1 min · exit 1',
    states: ['unknown', 'unknown', 'unknown'],
    viewRuns: 'Failed 10:00 · 1 min · Exit 1',
  });
});

test('a job recorded again with no new run names the stored run it had before', async () => {
  await using h = await startHub();
  await addSystem(h, null);
  await addJob(h, 'backup', [[57, 0]]);

  expect(await pagesOf(h, 'backup')).toMatchObject({
    home: 'ok Sun 03:01',
    states: ['ok', 'ok', 'good'],
    viewRuns: 'Passed Sun 03:00 · 1 min · Exit 0',
  });

  await addJob(h, 'scan', [[57, 0]], ['job_overdue']);
  expect(await pagesOf(h, 'scan')).toMatchObject({
    attention: ['Last success Sun 03:00'],
    viewRuns: 'Last success Sun 03:00',
  });
});

test('a job whose latest runs cannot be read names a stored run newer than the one the Hub kept', async () => {
  await using h = await startHub();
  await addSystem(h, null);
  await h.db
    .sql`UPDATE run_sets SET unreadable = '["backup", "sync", "copy", "scan", "mail"]'::jsonb`;
  const keep = async (job: string, exitStatus: number) => {
    const started = NOW - 57 * HOUR;
    const run = JSON.stringify({
      exitStatus,
      finished: at(started + MINUTE).toISOString(),
      started: at(started).toISOString(),
    });
    await h.db.sql`
      INSERT INTO mirrored_runs (system, job, latest_run, latest_success)
      VALUES ('server-1', ${job}, ${run}::text::jsonb,
        ${exitStatus === 0 ? run : null}::text::jsonb)
    `;
  };
  await addJob(h, 'backup', [
    [57, 0],
    [9, 1],
  ]);
  await keep('backup', 0);
  await addJob(
    h,
    'sync',
    [
      [57, 1],
      [9, 0],
    ],
    ['job_failing'],
  );
  await keep('sync', 1);
  await addJob(h, 'copy', [
    [57, 1],
    [9, 1],
  ]);
  await keep('copy', 1);
  await addJob(
    h,
    'scan',
    [
      [57, 1],
      [9, 0],
    ],
    ['job_overdue'],
  );
  await keep('scan', 1);

  expect(await pagesOf(h, 'backup')).toMatchObject({
    home: 'failed 03:01',
    states: ['unknown', 'unknown', 'unknown'],
    viewRuns: 'Failed 03:00 · 1 min · Exit 1',
  });
  expect(await pagesOf(h, 'sync')).toMatchObject({
    home: 'failed',
    states: ['failing', 'failing', 'bad'],
    viewRuns: 'Unavailable',
  });
  // The kept failure is old evidence: only the open Conditions raise a level.
  expect(await pagesOf(h, 'copy')).toMatchObject({
    home: 'failed 03:01',
    states: ['unknown', 'unknown', 'unknown'],
  });
  expect(await pagesOf(h, 'scan')).toMatchObject({
    states: ['overdue', 'overdue', 'warning'],
    viewRuns: 'Last success 03:00',
  });
  // The kept success was recorded again as a failure, and a newer run failed too.
  await addJob(
    h,
    'mail',
    [
      [81, 0],
      [57, 1],
      [9, 1],
    ],
    ['job_overdue'],
  );
  await keep('mail', 0);
  expect(await pagesOf(h, 'mail')).toMatchObject({
    attention: ['Last success Sat 03:00'],
    viewRuns: 'Last success Sat 03:00',
  });
  // A Report can carry a start that PostgreSQL has no timestamp for.
  await h.db.sql`
    UPDATE mirrored_runs
    SET latest_success = jsonb_set(latest_success, '{started}', '"0000-01-01T00:00:00Z"')
    WHERE job = 'mail'
  `;
  expect(await pagesOf(h, 'mail')).toMatchObject({ viewRuns: 'Last success Sat 03:00' });
});

// Sends one Report by a System's clock, with the latest results of `backup` and
// `history` as its job runs. Each arrives a second after the last.
const sendRuns = (
  h: Hub,
  sentAt: number,
  { history, latest, success }: { history: JobRun[]; latest: JobRun; success: JobRun | null },
) => {
  h.clock.now += 1000;
  return storeReport(h.db.sql, {
    onWarn: (message) => h.warnings.push(message),
    receivedAt: h.clock.now,
    report: {
      ...report('server-1', []),
      jobRuns: { runs: history },
      runs: {
        jobs: [{ job: 'backup', latestRun: latest, latestSuccess: success }],
        unreadable: [],
      },
      sentAt,
    },
    token: 'server-token',
  });
};

test('latest runs that arrived after the history held the same run count over it', async () => {
  await using h = await startHub();
  const failed = jobRun('backup', 3, 1);
  await sendRuns(h, NOW - 2 * HOUR, { history: [failed], latest: failed, success: null });
  await h.db.sql`UPDATE systems SET time_zone = 'UTC' WHERE name = 'server-1'`;
  await addJob(h, 'backup', []);
  // The run recorded again as a success, in a Report without the job runs.
  const passed = { ...failed, exitStatus: 0 };
  await sendRuns(h, NOW - HOUR, { history: [], latest: passed, success: passed });

  expect(await pagesOf(h, 'backup')).toMatchObject({
    home: 'ok 09:01',
    states: ['ok', 'ok', 'good'],
    viewRuns: 'Passed 09:00 · 1 min · Exit 0',
  });
});

test('a last success that later latest runs hold as a failure is not named from the history', async () => {
  await using h = await startHub();
  const older = jobRun('backup', 57, 0);
  const passed = jobRun('backup', 3, 0);
  await sendRuns(h, NOW - 2 * HOUR, { history: [older, passed], latest: passed, success: passed });
  await h.db.sql`UPDATE systems SET time_zone = 'UTC' WHERE name = 'server-1'`;
  await addJob(h, 'backup', [], ['job_overdue']);
  const failed = { ...passed, exitStatus: 1 };
  await sendRuns(h, NOW - HOUR, { history: [], latest: failed, success: older });

  expect(await pagesOf(h, 'backup')).toMatchObject({
    attention: ['Last success Sun 03:00'],
    exceptions: ['Last success Sun 03:00'],
    list: '09:00 · 1 min · exit 1',
  });
});

test('a run that reached the history alone, from a clock that stepped back, is the one named', async () => {
  await using h = await startHub();
  const passed = jobRun('backup', 3, 0);
  const first = { latest: passed, success: passed };
  await sendRuns(h, NOW - 4 * HOUR, { ...first, history: [passed] });
  await sendRuns(h, NOW - HOUR, { ...first, history: [] });
  await h.db.sql`UPDATE systems SET time_zone = 'UTC' WHERE name = 'server-1'`;
  await addJob(h, 'backup', []);
  // The Hub refuses these latest runs, since it holds later ones by the System's clock.
  // First the same run comes recorded again as a failure, then a newer one.
  const again = { ...passed, exitStatus: 1 };
  await sendRuns(h, NOW - 3 * HOUR, { history: [again], latest: again, success: null });
  expect(await pagesOf(h, 'backup')).toMatchObject({
    states: ['unknown', 'unknown', 'unknown'],
    viewRuns: 'Failed 09:00 · 1 min · Exit 1',
  });

  const newer = jobRun('backup', 1, 1);
  await sendRuns(h, NOW - 2 * HOUR, { history: [newer], latest: newer, success: null });

  expect(await pagesOf(h, 'backup')).toMatchObject({
    home: 'failed 11:01',
    states: ['unknown', 'unknown', 'unknown'],
    viewRuns: 'Failed 11:00 · 1 min · Exit 1',
  });
});

test('the last success is the newest the history holds, beside a latest run that both agree on', async () => {
  await using h = await startHub();
  const older = jobRun('backup', 81, 0);
  const passed = jobRun('backup', 57, 0);
  const latest = jobRun('backup', 9, 1);
  const kept = { latest, success: passed };
  await sendRuns(h, NOW - 4 * HOUR, { ...kept, history: [older, passed, latest] });
  await sendRuns(h, NOW - HOUR, { ...kept, history: [] });
  await h.db.sql`UPDATE systems SET time_zone = 'UTC' WHERE name = 'server-1'`;
  await addJob(h, 'backup', [], ['job_failing', 'job_overdue']);
  const again = { ...passed, exitStatus: 1 };
  await sendRuns(h, NOW - 3 * HOUR, { history: [again], latest, success: older });

  expect(await pagesOf(h, 'backup')).toMatchObject({
    exceptions: ['Last success Sat 03:00', 'Last success Sat 03:00'],
    states: ['failing', 'failing', 'bad'],
    viewRuns: 'Failed 03:00 · 1 min · Exit 1',
  });

  // Forgotten and recorded again, the job has only its failure in the latest results.
  await sendRuns(h, NOW, { history: [], latest, success: null });
  expect(await pagesOf(h, 'backup')).toMatchObject({
    attention: ['Exit status 1', 'Last success Sat 03:00'],
    exceptions: ['Last success Sat 03:00', 'Last success Sat 03:00'],
    states: ['failing', 'failing', 'bad'],
  });
});

test('a job with no history is unavailable while its runs are dropped, and never ran once they are not', async () => {
  await using h = await startHub();
  await addSystem(h, 2_000_000);
  await addJob(h, 'mail', []);
  await addJob(h, 'scan', [], ['job_overdue']);

  expect(await pagesOf(h, 'mail')).toMatchObject({
    home: 'unavailable',
    list: 'unavailable',
    states: ['unknown', 'unknown', 'unknown'],
    system: 'Daily at 03:00. Latest run unavailable.',
    viewRuns: 'Unavailable',
  });
  expect(await pagesOf(h, 'scan')).toMatchObject({
    attention: ['Last success unavailable'],
    exceptions: ['Last success unavailable'],
    list: 'unavailable',
    viewRuns: 'Last success unavailable',
  });

  await h.db.sql`UPDATE run_sets SET over_budget_bytes = NULL`;
  expect(await pagesOf(h, 'mail')).toMatchObject({
    list: 'not run yet',
    states: ['due', 'due', 'unknown'],
    system: 'Daily at 03:00. No run recorded yet.',
    viewRuns: 'No run recorded',
  });
  expect(await pagesOf(h, 'scan')).toMatchObject({
    attention: ['Never succeeded'],
    exceptions: ['No successful run recorded'],
    viewRuns: 'No run recorded',
  });
});
