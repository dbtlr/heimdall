// Test support: the static markup of `element` rendered as the page at `url`
// in a memory router that knows the destinations Activity and its evidence
// pages link to, so links render the addresses they would follow.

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

const DESTINATIONS = [
  '/activity',
  '/hub',
  '/hub/settings',
  '/hub/settings/$section',
  '/services',
  '/systems/$name',
  '/systems/$name/conditions/$id',
  '/systems/$name/services/$service',
  '/systems/$name/sessions/$harness/$source/$sessionId',
];

export const renderInRouter = async (element: ReactNode, url: string): Promise<string> => {
  const root = createRootRoute({ component: Outlet });
  const routes = DESTINATIONS.map((path) =>
    createRoute({ component: () => element, getParentRoute: () => root, path }),
  );
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [url] }),
    routeTree: root.addChildren(routes),
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
};
