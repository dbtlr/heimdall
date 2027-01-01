import { afterAll, beforeAll, beforeEach, expect, mock, spyOn, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterContextProvider,
} from '@tanstack/react-router';

import { keepReadingsOf } from '../lib/kept-readings.ts';
import { ROUTER_OPTIONS } from '../router-options.tsx';
import { getFleetGlance } from '../server/fleet-overview-fn.ts';
import { getHubVersion } from '../server/hub-status-fn.ts';
import { getServiceAttentionCount } from '../server/services-fn.ts';
import { getSessionView } from '../server/session-view-fn.ts';
import { AutoRefresh, browser } from './auto-refresh.tsx';
import { RefreshNotice } from './page-states.tsx';
import { settle, show, useDocument } from './ui/test-dom.ts';

useDocument();

// How often the layout and the Session were read, and whether those reads fail.
const reads = { layout: 0, session: 0 };
let isDown = false;
let running = false;
// What a read waits for before it answers.
let hold: PromiseWithResolvers<undefined> | undefined;
const answer =
  <T,>(value: T, count: () => void = () => {}) =>
  async () => {
    count();
    await hold?.promise;
    if (isDown) {
      throw new Error('connection refused');
    }
    return value;
  };

beforeAll(async () => {
  await mock.module('../server/services-fn.ts', () => ({
    getServiceAttentionCount: answer(0, () => {
      reads.layout += 1;
    }),
  }));
  await mock.module('../server/hub-status-fn.ts', () => ({ getHubVersion: answer('0.18.0') }));
  await mock.module('../server/fleet-overview-fn.ts', () => ({
    getFleetGlance: answer({ attention: [], lanes: [] }),
  }));
  await mock.module('../server/session-view-fn.ts', () => ({
    // Each answer says which read it came from.
    getSessionView: async () => {
      reads.session += 1;
      return answer({
        harness: 'claude-code',
        project: 'heimdall',
        read: reads.session,
        running,
      })();
    },
  }));
});

afterAll(async () => {
  await mock.module('../server/services-fn.ts', () => ({ getServiceAttentionCount }));
  await mock.module('../server/hub-status-fn.ts', () => ({ getHubVersion }));
  await mock.module('../server/fleet-overview-fn.ts', () => ({ getFleetGlance }));
  await mock.module('../server/session-view-fn.ts', () => ({ getSessionView }));
});

beforeEach(() => {
  isDown = false;
  running = false;
  hold = undefined;
});

const SESSION = '/systems/server-1/sessions/claude-code/claude-code/first';

// How the dashboard's layout and Session page read, at the Session page's own route id.
const routes = async () => {
  const { Route: Layout } = await import('../routes/__root.tsx');
  const { Route: Session } =
    await import('../routes/systems.$name_.sessions.$harness.$source.$sessionId.tsx');
  const layout = Layout.options;
  const { loader, loaderDeps, search, shouldReload, validateSearch } = Session.options;
  if (
    layout.loader === undefined ||
    layout.shouldReload === undefined ||
    loader === undefined ||
    loaderDeps === undefined ||
    search === undefined ||
    shouldReload === undefined ||
    validateSearch === undefined
  ) {
    throw new Error('A route lost an option this test mounts.');
  }
  const root = createRootRoute({ loader: layout.loader, shouldReload: layout.shouldReload });
  const session = createRoute({
    getParentRoute: () => root,
    loader,
    loaderDeps,
    path: '/systems/$name/sessions/$harness/$source/$sessionId',
    search,
    shouldReload,
    validateSearch,
  });
  // The id of the page's file, as the generated route tree sets it.
  Object.assign(session.options, { id: '/systems/$name_/sessions/$harness/$source/$sessionId' });
  return root.addChildren([session, createRoute({ getParentRoute: () => root, path: '/more' })]);
};

// A router with a Session open, beside the refresh and its line. `tick` lets the
// refresh's period pass. The counts start once it is open.
const openSession = async () => {
  const router = createRouter({
    ...ROUTER_OPTIONS,
    history: createMemoryHistory({ initialEntries: [SESSION] }),
    isServer: false,
    routeTree: await routes(),
  });
  keepReadingsOf(router);
  await router.load();
  const repeat = spyOn(browser, 'repeat');
  const page = show(
    <RouterContextProvider router={router}>
      <AutoRefresh />
      <RefreshNotice />
    </RouterContextProvider>,
  );
  await settle();
  const refresh = repeat.mock.calls[0]?.[0];
  repeat.mockRestore();
  const tick = async () => {
    refresh?.();
    await settle();
  };
  const go = async (href: string) => {
    await router.navigate({ href });
    await settle();
  };
  Object.assign(reads, { layout: 0, session: 0 });
  return { go, page, router, tick };
};

test('a running Session refreshes through its first completed reading, then keeps it', async () => {
  running = true;
  const { router, tick } = await openSession();
  await tick();
  expect(reads.session).toBe(1);

  running = false;
  await tick();
  await tick();

  expect(reads).toEqual({ layout: 3, session: 2 });
  expect(router.state.matches.at(-1)?.loaderData).toMatchObject({
    view: { read: 2, running: false },
  });
});

test('the refresh of a completed Session reads only the layout', async () => {
  const { tick } = await openSession();

  await tick();
  await tick();

  expect(reads).toEqual({ layout: 2, session: 0 });
});

test('a Session opened again, or for another period, is read', async () => {
  const { go } = await openSession();
  await go('/more');
  await go(SESSION);
  expect(reads.session).toBe(1);

  await go(`${SESSION}?range=today&zone=UTC`);

  expect(reads.session).toBe(2);
});

test('a tab opened while a Session is read again leaves that read running', async () => {
  const { go, router } = await openSession();
  await go('/more');
  hold = Promise.withResolvers<undefined>();
  await router.navigate({ href: SESSION });
  await settle();

  await go(`${SESSION}?tab=cost`);
  hold.resolve(undefined);
  await settle();

  expect(reads.session).toBe(1);
  expect(router.state.matches.at(-1)?.isFetching).toBe(false);
});

test('choosing the open Session’s own address again reads it', async () => {
  const { go, tick } = await openSession();
  await tick();

  await go(SESSION);

  expect(reads.session).toBe(1);
});

test('choosing the open Session again as a refresh starts reads it', async () => {
  const { go, tick } = await openSession();

  await Promise.all([tick(), go(SESSION)]);

  expect(reads.session).toBe(1);
});

test('a refresh that fails on a Session shows the line, and the next that succeeds removes it', async () => {
  const { page, tick } = await openSession();
  isDown = true;
  await tick();
  expect(page.textContent).toContain('Couldn’t refresh this page');
  isDown = false;

  await tick();

  expect(page.textContent).not.toContain('Couldn’t refresh this page');
  expect(reads.session).toBe(0);
});

test('Retry reads the Session, and after it fails the refresh does until a read succeeds', async () => {
  const { page, tick } = await openSession();
  isDown = true;
  await tick();
  page.querySelector('button')?.click();
  await settle();
  expect(reads.session).toBe(1);
  isDown = false;

  await tick();
  expect(page.textContent).not.toContain('Couldn’t refresh this page');
  expect(reads.session).toBe(2);

  await tick();
  expect(reads.session).toBe(2);
});

test('a Retry’s late answer, after a newer Retry failed, does not end that failure', async () => {
  const { page, router, tick } = await openSession();
  isDown = true;
  await tick();
  const slow = Promise.withResolvers<undefined>();
  hold = slow;
  page.querySelector('button')?.click();
  await settle();
  hold = undefined;
  page.querySelector('button')?.click();
  await settle();
  isDown = false;
  slow.resolve(undefined);
  await settle();
  expect(page.textContent).toContain('Couldn’t refresh this page');
  expect(reads.session).toBe(2);

  await tick();

  expect(page.textContent).not.toContain('Couldn’t refresh this page');
  expect(router.state.matches.at(-1)?.loaderData).toHaveProperty('view.read', 3);
});

test('a Session whose read is lost as it opens is read again', async () => {
  const { go, router } = await openSession();
  await go('/more');
  // As in a browser, the page is drawn, and changes its address before the router goes on.
  const draw = router.startTransition;
  router.startTransition = (commit) => {
    router.startTransition = draw;
    const drawn = Promise.withResolvers<boolean>();
    setTimeout(() => {
      commit();
      drawn.resolve(true);
      void router.navigate({ href: `${SESSION}?tab=cost`, replace: true });
    }, 0);
    return drawn.promise;
  };

  await go(SESSION);
  await settle();

  expect(router.state.location.search).toMatchObject({ tab: 'cost' });
  expect(router.state.matches.at(-1)?.loaderData).toHaveProperty('view.read', reads.session);
  expect(reads.session).toBeGreaterThan(0);
});

const clockAt = (minute: number) => {
  Date.now = () => Date.UTC(2026, 11, 18, 14, minute);
};

test('the line on a Session gives the time the Session was read, not the layout’s newer one', async () => {
  const realNow = Date.now;
  try {
    clockAt(32);
    const { page, tick } = await openSession();
    clockAt(47);
    await tick();
    isDown = true;
    clockAt(50);

    await tick();

    expect(page.textContent).toMatch(/Last updated at \S*:32/u);
  } finally {
    Date.now = realNow;
  }
});
