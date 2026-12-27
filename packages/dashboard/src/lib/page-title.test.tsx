import { expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  HeadContent,
  notFound,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { renderToStaticMarkup } from 'react-dom/server';

import { NotFoundPage, RouteError } from '../components/page-states.tsx';
import { pageHead, titled } from './page-title.ts';
import type { TitledMatch } from './page-title.ts';

const titlesAt = async (path: string) => {
  const root = createRootRoute({
    component: () => (
      <>
        <HeadContent />
        <Outlet />
      </>
    ),
    head: titled(),
  });
  const service = createRoute({
    getParentRoute: () => root,
    head: ({ match, params }: { match: TitledMatch; params: { service: string } }) =>
      pageHead(match, `${params.service} on server-1`, 'Service not found'),
    loader: ({ params }) => {
      if (params.service === 'gone') {
        // oxlint-disable-next-line typescript/only-throw-error -- the router's notFound is thrown by design.
        throw notFound();
      }
      if (params.service === 'unread') {
        throw new Error('canceling statement due to statement timeout');
      }
    },
    notFoundComponent: () => <NotFoundPage title="Service not found" />,
    path: '/services/$service',
  });
  const landing = createRoute({
    getParentRoute: () => root,
    head: titled(),
    path: '/',
  });
  const router = createRouter({
    defaultErrorComponent: RouteError,
    defaultNotFoundComponent: () => <NotFoundPage />,
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: root.addChildren([landing, service]),
  });
  await router.load();
  const html = renderToStaticMarkup(<RouterProvider router={router} />);
  return [...html.matchAll(/<title>([^<]*)<\/title>/gu)].map(([, title]) => title);
};

test('a page is titled by its subject, and the landing page by Heimdall alone', async () => {
  expect(await titlesAt('/services/dev-db')).toEqual(['dev-db on server-1 · Heimdall']);
  expect(await titlesAt('/')).toEqual(['Heimdall']);
});

test('a page that shows no subject is titled by what it says instead', async () => {
  expect(await titlesAt('/services/gone')).toEqual(['Service not found · Heimdall']);
  expect(await titlesAt('/services/unread')).toEqual(['Couldn’t load this page · Heimdall']);
  expect(await titlesAt('/nowhere')).toEqual(['Page not found · Heimdall']);
});

test('every route that shows a page gives it a title', async () => {
  const untitled: string[] = [];
  const routes = `${import.meta.dir}/../routes`;
  for await (const file of new Bun.Glob('!(*.test).tsx').scan(routes)) {
    const { Route }: { Route: { options: { component?: unknown; head?: unknown } } } = await import(
      `${routes}/${file}`
    );
    // Access renders and titles the pages under it.
    if (
      Route.options.component !== undefined &&
      Route.options.head === undefined &&
      !/^access\.(?:clients|devices|index)\./u.test(file)
    ) {
      untitled.push(file);
    }
  }

  expect(untitled).toEqual([]);
});
