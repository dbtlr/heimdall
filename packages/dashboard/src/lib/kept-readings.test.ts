import { expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  notFound,
} from '@tanstack/react-router';

import { keepReadings, keepReadingsOf } from './kept-readings.ts';

// The Collectors route in a router without a page, reading what `hold` last gave it.
const listRouter = async () => {
  let held: string | undefined = 'old';
  let reads = 0;
  const load = keepReadings(async (_call: object) => {
    reads += 1;
    const now = held;
    await Bun.sleep(5);
    if (now === undefined) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router's notFound is thrown by design.
      throw notFound();
    }
    return now;
  });
  const root = createRootRoute();
  const list = createRoute({
    getParentRoute: () => root,
    loader: (call) => load(call),
    loaderDeps: ({ search: { system } }) => ({ system }),
    path: '/collectors',
    validateSearch: (search: { system?: string; zone?: string }) => search,
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/collectors'] }),
    isServer: false,
    origin: 'http://localhost',
    routeTree: root.addChildren([list]),
  });
  keepReadingsOf(router);
  await router.load();
  return {
    hold: (next: string | undefined) => {
      held = next;
    },
    reads: () => reads,
    router,
    shown: (): unknown => router.state.matches.at(-1)?.loaderData,
  };
};

test('a list whose address gains the zone as it opens still shows what a change made of it', async () => {
  const { hold, reads, router, shown } = await listRouter();
  await router.navigate({ search: { system: 'server-1', zone: 'UTC' }, to: '/collectors' });
  hold('new');
  await router.invalidate();
  await Bun.sleep(50);
  const before = reads();
  // As in a browser, the page is drawn, and its effect changes the address before the
  // router goes on.
  const draw = router.startTransition;
  router.startTransition = (commit) => {
    router.startTransition = draw;
    const drawn = Promise.withResolvers<boolean>();
    setTimeout(() => {
      commit();
      drawn.resolve(true);
      void router.navigate({ replace: true, search: { zone: 'UTC' }, to: '/collectors' });
    }, 0);
    return drawn.promise;
  };
  void router.navigate({ search: {}, to: '/collectors' });
  await Bun.sleep(100);
  expect(router.state.location.search).toEqual({ zone: 'UTC' });
  expect(shown()).toBe('new');
  expect(reads() - before).toBe(2);
});

test('a page that is gone is read once for each refresh, not over and over', async () => {
  const { hold, reads, router } = await listRouter();
  hold(undefined);
  await router.invalidate();
  await Bun.sleep(50);
  await router.invalidate();
  await Bun.sleep(100);
  expect(reads()).toBe(3);
});
