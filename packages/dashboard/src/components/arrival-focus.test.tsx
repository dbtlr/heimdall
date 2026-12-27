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
import type { ReactNode } from 'react';

import { ROUTER_OPTIONS } from '../router-options.tsx';
import { NavigationProgress } from './navigation-progress.tsx';
import { settle, show, useDocument } from './ui/test-dom.ts';

useDocument();

afterEach(() => {
  document.querySelector<HTMLElement>(':focus')?.blur();
});

// The layout around three pages: a bar that every page keeps, a list, and two
// sections that share a page and its navigation, as Hub settings does on desktop.
const open = async (path: string) => {
  const root = createRootRoute({
    component: () => (
      <>
        <nav>
          <Link to="/jobs">Bar jobs</Link>
          <input aria-label="Jump to" />
        </nav>
        <NavigationProgress>
          <Outlet />
        </NavigationProgress>
      </>
    ),
  });
  const page = (at: string, title: string, children?: ReactNode) =>
    createRoute({
      component: () => (
        <main>
          <h1>{title}</h1>
          {children}
        </main>
      ),
      getParentRoute: () => root,
      path: at,
      validateSearch: (search: Record<string, unknown>) => search,
    });
  const section = createRoute({
    component: () => (
      <main>
        <h1>Settings</h1>
        <Link params={{ section: 'limits' }} to="/hub/settings/$section">
          Limits
        </Link>
        <Link params={{ section: 'prices' }} to="/hub/settings/$section">
          Prices
        </Link>
      </main>
    ),
    getParentRoute: () => root,
    path: '/hub/settings/$section',
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    isServer: false,
    routeTree: root.addChildren([
      page(
        '/services',
        'Services',
        <>
          <Link to="/jobs">Row</Link>
          <Link search={{ status: 'down' }} to="/services">
            Down
          </Link>
        </>,
      ),
      page('/jobs', 'Jobs'),
      section,
    ]),
  });
  await router.load();
  const shown = show(<RouterProvider router={router} />);
  await settle();
  const follow = async (name: string) => {
    const link = [...shown.querySelectorAll('a')].find(({ textContent }) => textContent === name);
    link?.focus();
    link?.click();
    await settle();
  };
  const back = async () => {
    router.history.back();
    await settle();
  };
  return { back, follow, router, shown };
};

const focused = () => document.activeElement?.textContent;

test('opening the dashboard leaves the focus alone', async () => {
  await open('/services');

  expect(document.activeElement).toBe(document.body);
});

test('following a link focuses the title of the page that opens, and Back the title it returns to', async () => {
  const { back, follow } = await open('/services');

  await follow('Row');
  expect(focused()).toBe('Jobs');
  expect(document.activeElement?.tagName).toBe('H1');

  await back();
  expect(focused()).toBe('Services');
});

test('a link in a bar that every page keeps moves the focus too', async () => {
  const { follow } = await open('/services');

  await follow('Bar jobs');

  expect(focused()).toBe('Jobs');
});

test('a change to the rest of the address keeps the focus on what made it', async () => {
  const { follow, router } = await open('/services');

  await follow('Down');

  expect(router.state.location.search).toEqual({ status: 'down' });
  expect(focused()).toBe('Down');
});

test('a followed link that the page still shows keeps the focus, but Back does not leave it there', async () => {
  const { back, follow } = await open('/hub/settings/limits');

  await follow('Prices');
  expect(focused()).toBe('Prices');

  await back();
  expect(focused()).toBe('Settings');
});

test('Back focuses the title even from a link that leads to the same page and was not followed', async () => {
  const { back, follow, shown } = await open('/hub/settings/limits');
  await follow('Prices');
  [...shown.querySelectorAll('a')].find(({ textContent }) => textContent === 'Limits')?.focus();
  expect(focused()).toBe('Limits');

  await back();

  expect(focused()).toBe('Settings');
});

test('a page that arrives while a person is in a text field leaves them there', async () => {
  const { router, shown } = await open('/services');
  shown.querySelector('input')?.focus();

  await router.navigate({ to: '/jobs' });
  await settle();

  expect(document.activeElement?.tagName).toBe('INPUT');
});

const Sections = () => (
  <main>
    <h1>Settings</h1>
    <nav aria-label="Sections">
      <Link params={{ section: 'limits' }} to="/hub/settings/$section">
        Limits
      </Link>
    </nav>
  </main>
);

// Two routes that each draw the same navigation, as Hub settings with and without a
// section do, and a page whose reads can fail.
const openRedrawn = async (path: string, answers: ('fail' | 'ok')[] = []) => {
  const root = createRootRoute({
    component: () => (
      <NavigationProgress>
        <Outlet />
      </NavigationProgress>
    ),
  });
  const index = createRoute({
    component: () => <Sections />,
    getParentRoute: () => root,
    path: '/hub/settings',
  });
  const section = createRoute({
    component: () => <Sections />,
    getParentRoute: () => root,
    path: '/hub/settings/$section',
  });
  const services = createRoute({
    component: () => (
      <main>
        <h1>Services</h1>
        <Link to="/jobs">Row</Link>
      </main>
    ),
    getParentRoute: () => root,
    path: '/services',
  });
  const jobs = createRoute({
    component: () => (
      <main>
        <h1>Jobs</h1>
        <Link to="/jobs">Same page</Link>
      </main>
    ),
    getParentRoute: () => root,
    loader: async () => {
      await Promise.resolve();
      if (answers.shift() === 'fail') {
        throw new Error('canceling statement due to statement timeout');
      }
      return {};
    },
    path: '/jobs',
  });
  const router = createRouter({
    ...ROUTER_OPTIONS,
    history: createMemoryHistory({ initialEntries: [path] }),
    isServer: false,
    routeTree: root.addChildren([index, section, services, jobs]),
  });
  await router.load();
  const shown = show(<RouterProvider router={router} />);
  await settle();
  const follow = async (name: string) => {
    const link = [...shown.querySelectorAll('a')].find(({ textContent }) => textContent === name);
    link?.focus();
    link?.click();
    await settle();
  };
  return { follow, router };
};

test('a followed link that the new page draws again in the same navigation gets the focus back', async () => {
  const { follow } = await openRedrawn('/hub/settings');

  await follow('Limits');

  expect(focused()).toBe('Limits');
});

test('a link that the new page has only outside a navigation does not take the focus', async () => {
  const { follow } = await openRedrawn('/services');

  await follow('Row');

  expect(focused()).toBe('Jobs');
});

test('a page shown from an earlier read, then replaced by a load failure, hands it the focus', async () => {
  const { follow, router } = await openRedrawn('/services', ['ok', 'fail']);
  await follow('Row');
  router.history.back();
  await settle();

  await follow('Row');

  expect(document.activeElement?.tagName).toBe('H1');
  expect(focused()).toBe('Couldn’t load this page');
});

test('a page that arrives while a panel is open leaves the focus in the panel', async () => {
  const { router } = await open('/services');
  const panel = document.body.appendChild(document.createElement('div'));
  panel.setAttribute('role', 'dialog');
  const choice = panel.appendChild(document.createElement('button'));
  choice.textContent = 'System';
  choice.focus();

  await router.navigate({ to: '/jobs' });
  await settle();

  expect(focused()).toBe('System');
});
