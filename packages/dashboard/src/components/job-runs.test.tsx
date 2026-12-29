import { describe, expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { JobsRow } from '../server/jobs-types.ts';
import type { JobRun } from '../server/system-detail-types.ts';
import { MissingJob, SelectedJob } from './job-runs.tsx';
import { JobsList } from './jobs-list.tsx';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 18, 14, 20);
const AT_1330 = Date.UTC(2026, 11, 18, 13, 30);
const AT_1410 = Date.UTC(2026, 11, 18, 14, 10);

const run = (started: number, exitStatus: number): JobRun => ({
  exitStatus,
  finished: started + 50_000,
  started,
});

const row = (more: Partial<JobsRow>): JobsRow => ({
  at: undefined,
  graceMinutes: 60,
  lastRunAt: undefined,
  lastSuccess: undefined,
  latestRun: undefined,
  name: 'backup',
  nextDue: AT_1330 + DAY,
  schedule: [{ hour: 13, minute: 30 }],
  scheduler: 'systemd',
  state: 'ok',
  strip: [],
  system: 'studio-1',
  timeZone: 'UTC',
  wasDueAt: undefined,
  ...more,
});

const render = async (node: ReactNode) => {
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({ component: () => node, getParentRoute: () => root, path: '/jobs' });
  const system = createRoute({ getParentRoute: () => root, path: '/systems/$name' });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/jobs'] }),
    routeTree: root.addChildren([page, system]),
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
};

describe('SelectedJob', () => {
  test('after a retry passes, reads Recovered and keeps the failed run findable as historical', async () => {
    const earlier = Array.from({ length: 12 }, (_, day) => run(AT_1330 - (day + 1) * DAY, 0));
    const retry = run(AT_1410, 0);
    const html = await render(
      <SelectedJob
        job={row({
          latestRun: retry,
          strip: [
            { at: AT_1330, kind: 'failed' },
            { at: AT_1410, kind: 'ok' },
          ],
        })}
        now={NOW}
        runs={[retry, run(AT_1330, 1), ...earlier]}
      />,
    );
    expect(html).toContain('data-outcome="recovered"');
    expect(html).toContain('Recovered');
    expect(html).toContain('Last 2 runs · Oldest first');
    // The failed run is a historical failure, not the open one.
    expect(html.match(/data-run="historical-failure"/gu)).toHaveLength(1);
    expect(html).not.toContain('data-run="open-failure"');
    expect(html).toContain('Show 11 earlier runs');
    expect(html).toContain('Next due');
    expect(html).toMatch(/href="\/systems\/studio-1\?tab=records"/u);
  });

  test('an open failure is marked as the open one', async () => {
    const failed = run(AT_1330, 1);
    const html = await render(
      <SelectedJob job={row({ latestRun: failed, state: 'failing' })} now={NOW} runs={[failed]} />,
    );
    expect(html).toContain('data-outcome="failed"');
    expect(html).toContain('data-run="open-failure"');
    expect(html).not.toContain('earlier runs');
  });

  test('a System that sends no run history says so instead of listing runs', async () => {
    const html = await render(
      <SelectedJob
        job={row({ latestRun: run(AT_1330, 0), strip: undefined })}
        now={NOW}
        runs={undefined}
      />,
    );
    expect(html).toContain('no run history');
    expect(html).not.toContain('data-run=');
  });
});

describe('MissingJob', () => {
  test('says the job is gone and offers the same name on another System', async () => {
    const html = await render(
      <MissingJob
        jobs={[row({ system: 'server-1' }), row({ name: 'sync', system: 'studio-1' })]}
        selection={{ job: 'backup', system: 'studio-1' }}
      />,
    );
    expect(html).toContain('studio-1 records no job named');
    expect(html).toMatch(/href="\/jobs\?[^"]*system=server-1/u);
    expect(html).not.toMatch(/href="\/jobs\?[^"]*job=sync/u);
  });
});

describe('JobsList', () => {
  test('a strip counts runs and missed times apart, and a failing job without its run is not one that never ran', async () => {
    const strip = [
      { at: AT_1330 - 2 * DAY, kind: 'ok' as const },
      { at: AT_1330 - DAY, kind: 'missed' as const },
      { at: AT_1330, kind: 'failed' as const },
    ];
    const html = await render(
      <JobsList jobs={[row({ latestRun: 'unavailable', state: 'failing', strip })]} now={NOW} />,
    );
    expect(html).toContain('aria-label="Last 2 runs, 1 missed: succeeded, missed, failed"');
    expect(html).toContain('Run history</th>');
    expect(html).not.toContain('not run yet');
    expect(html).toMatch(/Latest: <span[^>]*>unavailable</u);
  });

  test('a stored failure with no Condition open is shown without the alert mark or red ink', async () => {
    const failed = run(AT_1330, 1);
    const job = row({ latestRun: { ...failed, fromHistory: true }, state: 'unknown' });
    const list = await render(<JobsList jobs={[job]} now={NOW} />);
    expect(list).toMatch(/Latest: <span class="">/u);
    expect(list).toContain('data-level="unknown"');
    const selected = await render(<SelectedJob job={job} now={NOW} runs={[failed]} />);
    expect(selected).toContain('data-outcome="failed-earlier"');
    expect(selected).toContain('data-run="historical-failure"');
  });

  test('a failing job with no run in the history does not say that it has no runs yet', async () => {
    const job = row({ latestRun: 'unavailable', state: 'failing', strip: [] });
    const list = await render(<JobsList jobs={[job]} now={NOW} />);
    const selected = await render(<SelectedJob job={job} now={NOW} runs={[]} />);
    for (const html of [list, selected]) {
      expect(html).toContain('no run history');
      expect(html).not.toContain('no runs yet');
    }
  });
});
