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
  expect(header).toContain('d="M19 59H44V78Q54 67 70 65V88Q43 96 43 131H19Z"');
  expect(header).toContain('d="M19 52V35L44 19V52Z"');
  expect(header).toContain('transform="translate(160) scale(-1 1)"');
  expect(header).toContain(
    'd="M49 131Q51 94 80 94Q109 94 111 131H94Q94 111 80 111Q66 111 66 131Z"',
  );
  expect(header).toContain('d="M63 46L74 44L80 13L86 44L97 46L86 50L80 74L74 50Z"');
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
