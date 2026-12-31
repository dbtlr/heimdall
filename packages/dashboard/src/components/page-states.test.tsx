import { expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  notFound,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';

import { keepReadings, keepReadingsOf, refreshFailures } from '../lib/kept-readings.ts';
import { ROUTER_OPTIONS } from '../router-options.tsx';
import { RefreshNotice } from './page-states.tsx';
import { settle, show, useDocument } from './ui/test-dom.ts';

useDocument();

const READ_AT = Date.UTC(2026, 11, 18, 14, 32);

// Sets the clock `minutes` after READ_AT.
const clockAt = (minutes: number) => {
  Date.now = () => READ_AT + minutes * 60_000;
};

// A page of readings whose read answers `reads` in turn, each a reading or a
// failure, in the dashboard's layout and router options, loaded with the
// first answer and drawn.
const readingsPage = async (reads: readonly ('fail' | 'ok')[]) => {
  const answers = [...reads];
  const root = createRootRoute({
    component: () => (
      <>
        <RefreshNotice />
        <Outlet />
      </>
    ),
  });
  const readings = createRoute({
    component: () => {
      const { up } = readings.useLoaderData();
      return (
        <main>
          <h1>Services</h1>
          {`${String(up)} Services up`}
        </main>
      );
    },
    getParentRoute: () => root,
    loader: keepReadings(() => {
      if (answers.shift() === 'fail') {
        throw new Error('connection refused');
      }
      return { up: 23 };
    }),
    path: '/readings',
  });
  const router = createRouter({
    ...ROUTER_OPTIONS,
    history: createMemoryHistory({ initialEntries: ['/readings'] }),
    isServer: false,
    routeTree: root.addChildren([readings]),
  });
  keepReadingsOf(router);
  const realNow = Date.now;
  Date.now = () => READ_AT;
  try {
    await router.load();
  } finally {
    Date.now = realNow;
  }
  const page = show(<RouterProvider router={router} />);
  await settle();
  const refresh = async () => {
    await router.invalidate();
    await settle();
  };
  return { answers, page, refresh };
};

test('a refresh that fails keeps the page as it was, says when it was read and offers Retry', async () => {
  const { answers, page, refresh } = await readingsPage(['ok']);
  const shown = page.querySelector('main');
  answers.push('fail');

  await refresh();

  expect(page.querySelector('main')).toBe(shown);
  expect(page.innerHTML).toContain('23 Services up');
  expect(page.innerHTML).toContain('Couldn’t refresh this page');
  expect(page.innerHTML).toMatch(/Last updated at [^<]*\d\d:\d\d</u);
  expect(page.innerHTML).toMatch(/<button[^>]*>.*Retry<\/button>/u);
  expect(page.innerHTML).not.toContain('Couldn’t load this page');
});

test('Retry reads the page again, and a read that succeeds clears the line', async () => {
  const { answers, page, refresh } = await readingsPage(['ok']);
  answers.push('fail');
  await refresh();
  answers.push('ok');

  page.querySelector('button')?.click();
  await settle();

  expect(page.innerHTML).toContain('23 Services up');
  expect(page.innerHTML).not.toContain('Couldn’t refresh');
});

test('a Retry that succeeds from the keyboard leaves focus on the page’s title', async () => {
  const { answers, page, refresh } = await readingsPage(['ok']);
  answers.push('fail');
  await refresh();
  answers.push('ok');
  const retry = page.querySelector('button');
  retry?.focus();

  retry?.click();
  await settle();

  expect(page.textContent).not.toContain('Couldn’t refresh');
  expect(document.activeElement).toBe(page.querySelector('h1'));
});

test('a refresh that succeeds while focus is elsewhere leaves focus where it is', async () => {
  const { answers, page, refresh } = await readingsPage(['ok']);
  answers.push('fail');
  await refresh();
  const elsewhere = document.body.appendChild(document.createElement('input'));
  elsewhere.focus();
  answers.push('ok');

  await refresh();

  expect(page.textContent).not.toContain('Couldn’t refresh');
  expect(document.activeElement).toBe(elsewhere);
});

test('a page whose first read fails shows the keeper mending the bridge, Try again and what to check', async () => {
  const { innerHTML: html } = (await readingsPage(['fail'])).page;

  expect(html).toContain('<h1');
  expect(html).toContain('Couldn’t load this page');
  expect(html).toMatch(/<button[^>]*>.*Try again<\/button>/u);
  expect(html).toContain('troubleshooting/README.md#the-dashboard-cannot-read-the-database');
  expect(html).toContain('connection refused');
  expect(html).not.toContain('Services up');
});

test('a Try again that succeeds from the keyboard leaves focus on the page’s title', async () => {
  const { answers, page } = await readingsPage(['fail']);
  answers.push('ok');
  const tryAgain = page.querySelector('button');
  tryAgain?.focus();

  tryAgain?.click();
  await settle();

  expect(page.textContent).toContain('23 Services up');
  expect(document.activeElement).toBe(page.querySelector('h1'));
});

test('a Try again that fails from the keyboard leaves focus on the load failure’s title', async () => {
  const { answers, page } = await readingsPage(['fail']);
  answers.push('fail');
  const tryAgain = page.querySelector('button');
  tryAgain?.focus();

  tryAgain?.click();
  await settle();

  expect(page.textContent).toContain('Couldn’t load this page');
  expect(document.activeElement).toBe(page.querySelector('h1'));
});

test('a load failure that a refresh replaces hands its focus to the title of what replaced it', async () => {
  const { answers, page, refresh } = await readingsPage(['fail']);
  const title = page.querySelector('h1');
  title?.setAttribute('tabindex', '-1');
  title?.focus();

  answers.push('fail');
  await refresh();
  expect(document.activeElement?.textContent).toBe('Couldn’t load this page');

  answers.push('ok');
  await refresh();
  expect(page.textContent).toContain('23 Services up');
  expect(document.activeElement).toBe(page.querySelector('h1'));
});

test('an address no page answers shows the lost keeper and leads to the overview', async () => {
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    ...ROUTER_OPTIONS,
    history: createMemoryHistory({ initialEntries: ['/servcies'] }),
    isServer: false,
    routeTree: root.addChildren([
      createRoute({ component: () => <main>Fleet</main>, getParentRoute: () => root, path: '/' }),
    ]),
  });
  await router.load();
  const page = show(<RouterProvider router={router} />);
  await settle();

  expect(page.innerHTML).toContain('Error 404');
  expect(page.innerHTML).toContain('Page not found');
  expect(page.querySelector('a')?.getAttribute('href')).toBe('/');
  expect(page.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
});

// A System's page and an Activity page, each read by name or range, loaded at
// server-1 over 24 hours and drawn. `outage` makes every later read fail.
const addressedPages = async () => {
  let outage = false;
  const read = (label: string) => {
    if (outage) {
      throw new Error('connection refused');
    }
    return { label };
  };
  const root = createRootRoute({
    component: () => (
      <>
        <RefreshNotice />
        <Outlet />
      </>
    ),
  });
  const system = createRoute({
    component: () => {
      const { label } = system.useLoaderData();
      return <main>{`${String(label)} readings`}</main>;
    },
    getParentRoute: () => root,
    loader: keepReadings(({ params }: { params: { name: string } }) => read(params.name)),
    path: '/hosts/$name',
  });
  const activity = createRoute({
    component: () => {
      const { label } = activity.useLoaderData();
      return <main>{`${String(label)} of activity`}</main>;
    },
    getParentRoute: () => root,
    loader: keepReadings(({ deps }: { deps: { range: string } }) => read(deps.range)),
    loaderDeps: ({ search }: { search: { range: string } }) => ({ range: search.range }),
    path: '/history',
    validateSearch: (search: Record<string, unknown>) => ({ range: String(search.range) }),
  });
  const router = createRouter({
    ...ROUTER_OPTIONS,
    history: createMemoryHistory({ initialEntries: ['/hosts/server-1'] }),
    isServer: false,
    routeTree: root.addChildren([system, activity]),
  });
  keepReadingsOf(router);
  await router.load();
  const page = show(<RouterProvider router={router} />);
  await settle();
  const go = async (href: string) => {
    await router.navigate({ href });
    await settle();
  };
  const fail = () => {
    outage = true;
  };
  const recover = () => {
    outage = false;
  };
  const refresh = async () => {
    await router.invalidate();
    await settle();
  };
  return { fail, go, page, recover, refresh };
};

test('opening another System while reads fail shows the load failure, not the last System’s readings', async () => {
  const { fail, go, page } = await addressedPages();
  fail();

  await go('/hosts/gateway-1');

  expect(page.innerHTML).not.toContain('server-1 readings');
  expect(page.innerHTML).toContain('Couldn’t load this page');
});

test('choosing another range while reads fail shows the load failure, not the last range’s readings', async () => {
  const { fail, go, page } = await addressedPages();
  await go('/history?range=24h');
  fail();

  await go('/history?range=30d');

  expect(page.innerHTML).not.toContain('24h of activity');
  expect(page.innerHTML).toContain('Couldn’t load this page');
});

test('a refresh of a System’s page while reads fail keeps its readings', async () => {
  const { fail, page, refresh } = await addressedPages();
  fail();

  await refresh();

  expect(page.innerHTML).toContain('server-1 readings');
  expect(page.innerHTML).toContain('Couldn’t refresh this page');
});

test('a page whose refresh failed, opened again once reads succeed, shows no failure line', async () => {
  const { fail, go, page, recover, refresh } = await addressedPages();
  fail();
  await refresh();
  recover();
  await go('/history?range=24h');

  await go('/hosts/server-1');

  expect(page.innerHTML).toContain('server-1 readings');
  expect(page.innerHTML).not.toContain('Couldn’t refresh this page');
});

test('another System that reads successfully keeps the failure recorded for the System whose refresh failed', async () => {
  const { fail, go, recover, refresh } = await addressedPages();
  const earlier = new Set(refreshFailures.snapshot().keys());
  fail();
  await refresh();
  const recorded = [...refreshFailures.snapshot().keys()].filter((id) => !earlier.has(id));
  recover();

  await go('/hosts/gateway-1');

  expect(recorded).toHaveLength(1);
  expect(refreshFailures.snapshot().has(recorded[0] ?? '')).toBe(true);
});

test('a failed refresh dates the line by the oldest readings on screen, not the layout’s newer read', async () => {
  let outage = false;
  const read = (label: string) => {
    if (outage) {
      throw new Error('connection refused');
    }
    return { label };
  };
  const root = createRootRoute({
    component: () => (
      <>
        <RefreshNotice />
        <Outlet />
      </>
    ),
    loader: keepReadings(() => read('layout')),
  });
  // A page the router keeps from its cache while the layout reads again, as
  // it does for a page opened again by Back.
  const readings = createRoute({
    component: () => {
      const { label } = readings.useLoaderData();
      return <main>{`${String(label)} readings`}</main>;
    },
    getParentRoute: () => root,
    loader: keepReadings(() => read('page')),
    path: '/readings',
    staleTime: Infinity,
  });
  const router = createRouter({
    ...ROUTER_OPTIONS,
    history: createMemoryHistory({ initialEntries: ['/readings'] }),
    isServer: false,
    routeTree: root.addChildren([readings]),
  });
  keepReadingsOf(router);
  const realNow = Date.now;
  try {
    // The page reads at 14:32, the layout alone again at 14:47, and both
    // fail at 14:50.
    clockAt(0);
    await router.load();
    const page = show(<RouterProvider router={router} />);
    await settle();
    clockAt(15);
    await router.invalidate({ filter: (match) => match.routeId === root.id });
    await settle();
    outage = true;
    clockAt(18);

    await router.invalidate();
    await settle();

    expect(page.textContent).toContain('page readings');
    expect(page.textContent).toMatch(/Last updated at \S*:32/u);
  } finally {
    Date.now = realNow;
  }
});

test('a page that is gone leaves its earlier readings out of the time on the line', async () => {
  let isGone = false;
  let isLayoutDown = false;
  const root = createRootRoute({
    component: () => (
      <>
        <RefreshNotice />
        <Outlet />
      </>
    ),
    loader: keepReadings(() => {
      if (isLayoutDown) {
        throw new Error('connection refused');
      }
      return { count: 0 };
    }),
  });
  const service = createRoute({
    component: () => <main>Service readings</main>,
    getParentRoute: () => root,
    loader: keepReadings(() => {
      if (isGone) {
        throw notFound();
      }
      return { up: true };
    }),
    notFoundComponent: () => <main>Service not found</main>,
    path: '/service',
  });
  const router = createRouter({
    ...ROUTER_OPTIONS,
    history: createMemoryHistory({ initialEntries: ['/service'] }),
    isServer: false,
    routeTree: root.addChildren([service]),
  });
  keepReadingsOf(router);
  const refresh = async () => {
    await router.invalidate();
    await settle();
  };
  const realNow = Date.now;
  try {
    // Read at 14:32 and gone at 14:47, when the layout is read for the last time.
    clockAt(0);
    await router.load();
    const page = show(<RouterProvider router={router} />);
    await settle();
    isGone = true;
    clockAt(15);
    await refresh();
    isLayoutDown = true;
    clockAt(18);
    await refresh();

    expect(page.textContent).toContain('Service not found');
    expect(page.textContent).toMatch(/Last updated at \S*:47/u);
  } finally {
    Date.now = realNow;
  }
});
