import { expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Route as AppRoot } from './__root.tsx';
import { Route as MoreRoute } from './more.tsx';

type RootData = (typeof AppRoot)['types']['loaderData'];

// The phone's More page under a bare root that answers the Hub's version.
const renderMore = async () => {
  const { component } = MoreRoute.options;
  if (component === undefined) {
    throw new Error('The More route lost its component.');
  }
  const root = createRootRoute({
    component: Outlet,
    loader: (): RootData => ({ count: 0, fleet: undefined, hubVersion: '1.2.3' }),
  });
  const more = createRoute({ component, getParentRoute: () => root, path: '/more' });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/more'] }),
    routeTree: root.addChildren([more]),
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
};

test('the phone More offers Appearance, starting at System, beside the dashboard version', async () => {
  const html = await renderMore();
  expect(html).toMatch(
    /role="radiogroup"[^>]*aria-label="Appearance"|aria-label="Appearance"[^>]*role="radiogroup"/u,
  );
  const radios = [...html.matchAll(/<button[^>]*role="radio"[^>]*>[\s\S]*?<\/button>/gu)].map(
    ([radio]) => [radio.includes('aria-checked="true"'), radio.replaceAll(/<[^>]+>/gu, '')],
  );
  expect(radios).toEqual([
    [true, 'System'],
    [false, 'Light'],
    [false, 'Dark'],
  ]);
  expect(html).toContain('Dashboard version');
  expect(html).toMatch(/>Reload</u);
});

test('Hub status, Collectors and Doctor are one step from the phone More, with no Administration entry', async () => {
  const html = await renderMore();
  const links = [...html.matchAll(/<a[^>]*href="([^"]*)"[^>]*><span[^>]*>([^<]*)/gu)].map(
    ([, href, label]) => [href, label],
  );
  expect(links).toContainEqual(['/hub', 'Hub status']);
  expect(links).toContainEqual(['/collectors', 'Collectors']);
  expect(links).toContainEqual(['/doctor', 'Doctor']);
  expect(html).not.toContain('Administration');
});
