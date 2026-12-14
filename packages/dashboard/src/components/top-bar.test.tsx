import { expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { renderToStaticMarkup } from 'react-dom/server';

import { AppNavigation, ServiceAttentionCount } from './app-navigation.tsx';
import { TopBar } from './top-bar.tsx';

const render = async () => {
  const root = createRootRoute({
    component: () => (
      <ServiceAttentionCount value={2}>
        <TopBar
          fleet={undefined}
          loadJumpIndex={() =>
            Promise.resolve({ projects: [], services: [], sessions: [], systems: [] })
          }
        />
        <AppNavigation />
      </ServiceAttentionCount>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/services'] }),
    routeTree: root,
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
};

test('the header draws the bridge, star, and serif wordmark on the plum bar', async () => {
  const html = await render();
  const header = /<header[^>]*>[\s\S]*<\/header>/u.exec(html)?.[0] ?? '';
  expect(header).toMatch(/^<header class="[^"]*\bbar-ink\b[^"]*\bbar-surface\b/u);
  const icon = await Bun.file(new URL('../../public/app.svg', import.meta.url)).text();
  const paths = [...icon.matchAll(/<path d="([^"]+)"/gu)].map((match) => match[1]);
  expect(paths.length).toBeGreaterThan(0);
  for (const path of paths) {
    expect(header).toContain(`d="${path}"`);
  }
  expect(header).toMatch(
    /class="[^"]*font-serif[^"]*text-bar-wordmark[^"]*"[^>]*>[\s\S]*Heimdall/u,
  );
  // The badge and jump box sit inside the header's ink.
  expect(header).toContain('2 Services down or restarted');
  expect(header).toContain('role="combobox"');
});

test('the phone tab bar shares the header ink', async () => {
  const html = await render();
  expect(html).toMatch(
    /<nav aria-label="Main navigation" data-bottom-bar="true" class="[^"]*\bbar-ink\b/u,
  );
});
