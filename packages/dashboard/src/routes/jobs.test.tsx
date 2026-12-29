import { afterEach, expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';

import { NavigationProgress } from '../components/navigation-progress.tsx';
import { control } from '../components/routed-dom.tsx';
import { settle, show, useDocument } from '../components/ui/test-dom.ts';
import { jobRunsLink } from '../lib/job-runs.ts';
import { jobsSearch } from '../server/jobs-types.ts';
import type { Jobs, JobSelection, JobsRow } from '../server/jobs-types.ts';
import { Route as JobsRoute } from './jobs.tsx';

useDocument();

afterEach(() => {
  document.querySelector<HTMLElement>(':focus')?.blur();
});

const NOW = Date.UTC(2026, 11, 18, 14, 20);

const row = (name: string, system: string): JobsRow => ({
  at: undefined,
  graceMinutes: 60,
  lastRunAt: undefined,
  lastSuccess: undefined,
  latestRun: undefined,
  name,
  nextDue: NOW + 3_600_000,
  schedule: [{ hour: 15, minute: 20 }],
  scheduler: 'systemd',
  state: 'ok',
  strip: [],
  system,
  timeZone: 'UTC',
  wasDueAt: undefined,
});

const JOBS = [row('backup', 'laptop-1'), row('backup', 'server-1'), row('sync', 'server-1')];

const read = ({ job, system }: Partial<JobSelection>): Jobs => {
  if (job === undefined || system === undefined) {
    return { jobs: JOBS, now: NOW };
  }
  return JOBS.some((each) => each.name === job && each.system === system)
    ? { jobs: JOBS, now: NOW, selection: { found: true, job, runs: [], system } }
    : { jobs: JOBS, now: NOW, selection: { found: false, job, system } };
};

function checkVisibility(this: Element) {
  return this.closest('table') === null;
}

// The Jobs page at `url` as a phone shows it, the table hidden and the cards in view,
// inside the layout that moves the focus when the path changes.
const open = async (url: string) => {
  Element.prototype.checkVisibility = checkVisibility;
  const { component } = JobsRoute.options;
  if (component === undefined) {
    throw new Error('The Jobs route lost its component.');
  }
  const root = createRootRoute({
    component: () => (
      <NavigationProgress>
        <Outlet />
      </NavigationProgress>
    ),
  });
  const jobs = createRoute({
    component,
    getParentRoute: () => root,
    loader: ({ deps }) => read(deps),
    loaderDeps: ({ search }) => search,
    path: '/jobs',
    validateSearch: jobsSearch,
  });
  const home = createRoute({
    component: () => (
      <main>
        <h1>Home</h1>
        <Link {...jobRunsLink({ name: 'sync', system: 'server-1' })}>View runs</Link>
      </main>
    ),
    getParentRoute: () => root,
    path: '/',
  });
  const system = createRoute({ getParentRoute: () => root, path: '/systems/$name' });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [url] }),
    isServer: false,
    routeTree: root.addChildren([home, jobs, system]),
  });
  await router.load();
  show(<RouterProvider router={router} />);
  await settle();
  const back = async () => {
    router.history.back();
    await settle();
  };
  return { back };
};

const follow = async (link: HTMLElement) => {
  link.focus();
  link.click();
  await settle();
};

const card = (name: string, system: string) => {
  const found = [...document.querySelectorAll('li')].find(
    (each) => each.querySelector('a')?.textContent === name && each.textContent?.includes(system),
  );
  const link = found?.querySelector('a');
  if (link === null || link === undefined) {
    throw new Error(`No card for ${name} on ${system}.`);
  }
  return link;
};

const focused = () => [document.activeElement?.tagName, document.activeElement?.textContent];

test('opening a job focuses its heading, from the list and from the other jobs beside an open one', async () => {
  await open('/jobs');

  await follow(card('backup', 'server-1'));
  expect(focused()).toEqual(['H2', 'backup · server-1']);

  await follow(card('backup', 'laptop-1'));
  expect(focused()).toEqual(['H2', 'backup · laptop-1']);
});

test('the way back and Back focus the link of the job that was open, each time', async () => {
  const { back } = await open('/jobs');

  await follow(card('sync', 'server-1'));
  expect(control('Show all jobs').hasAttribute('aria-current')).toBe(false);
  await follow(control('Show all jobs'));
  expect(document.activeElement === card('sync', 'server-1')).toBe(true);

  await follow(card('sync', 'server-1'));
  expect(focused()).toEqual(['H2', 'sync · server-1']);

  await follow(card('backup', 'laptop-1'));
  await back();
  expect(focused()).toEqual(['H2', 'sync · server-1']);
  await back();
  expect(document.activeElement === card('sync', 'server-1')).toBe(true);
});

test('a job opened from another page leaves the focus on the page title, and its way back on the job', async () => {
  await open('/');

  await follow(control('View runs'));
  expect(focused()).toEqual(['H1', 'Jobs']);

  await follow(control('Show all jobs'));
  expect(document.activeElement === card('sync', 'server-1')).toBe(true);
});

test('a job that is gone hands the focus to the same job on another System', async () => {
  await open('/jobs?system=laptop-1&job=sync');

  await follow(control('View runs of sync on server-1 ›'));
  expect(focused()).toEqual(['H2', 'sync · server-1']);
});

test('leaving a job that is gone focuses the page title', async () => {
  await open('/jobs?system=laptop-1&job=gone');

  await follow(control('Show all jobs'));

  expect(focused()).toEqual(['H1', 'Jobs']);
});
