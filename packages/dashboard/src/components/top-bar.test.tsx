import { expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { renderToStaticMarkup } from 'react-dom/server';

import type { FleetSummary } from '../lib/fleet.ts';
import { AppNavigation, ServiceAttentionCount } from './app-navigation.tsx';
import { TopBar } from './top-bar.tsx';

const render = async (count = 2, fleet?: FleetSummary) => {
  const root = createRootRoute({
    component: () => (
      <ServiceAttentionCount value={count}>
        <TopBar
          fleet={fleet}
          hubVersion={undefined}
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
  expect(header).toContain('>2 Services down</span>');
  expect(header).toContain('role="combobox"');
});

const tabBar = (html: string) => /<nav[^>]*data-bottom-bar[\s\S]*?<\/nav>/u.exec(html)?.[0] ?? '';

test('the phone bar announces the Services count and hides the badge at zero', async () => {
  const populated = tabBar(await render(123));
  expect(populated).toContain('>123</span>');
  expect(populated).toContain('>123 Services down</span>');
  expect(tabBar(await render(1))).toContain('>1 Service down</span>');
  const empty = tabBar(await render(0));
  expect(empty).toContain('>Services</span>');
  expect(empty).not.toContain('>0</span>');
  expect(empty).not.toContain('Services down');
});

const navAt = async (path: string) => {
  const root = createRootRoute({
    component: () => (
      <ServiceAttentionCount value={0}>
        <TopBar
          fleet={undefined}
          hubVersion={undefined}
          loadJumpIndex={() =>
            Promise.resolve({ projects: [], services: [], sessions: [], systems: [] })
          }
        />
        <AppNavigation />
      </ServiceAttentionCount>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: root,
  });
  await router.load();
  const html = renderToStaticMarkup(<RouterProvider router={router} />);
  const desktop = /<nav[^>]*aria-label="Main navigation"[^>]*>[\s\S]*?<\/nav>/u.exec(html)?.[0];
  return { desktop: desktop ?? '', phone: tabBar(html) };
};

const links = (nav: string) =>
  [...nav.matchAll(/<a[^>]*href="([^"]*)"[^>]*>([^<]*)/gu)].map(([, href, label]) => [href, label]);

test('from 1024 px the top bar leads to Fleet and its sections; below it the bottom bar takes over', async () => {
  const { desktop, phone } = await navAt('/jobs');
  expect(desktop).toMatch(/^<nav[^>]*class="[^"]*\bhidden\b[^"]*\blg:flex\b/u);
  expect(links(desktop)).toEqual([
    ['/', 'Fleet'],
    ['/services', 'Services'],
    ['/jobs', 'Jobs'],
    ['/agents', 'Agents'],
    ['/maintenance', 'Maintenance'],
    ['/activity', 'Activity'],
  ]);
  expect(desktop).toMatch(
    /aria-current="page"[^>]*href="\/jobs"|href="\/jobs"[^>]*aria-current="page"/u,
  );
  expect(phone).toMatch(/^<nav[^>]*class="[^"]*\blg:hidden\b/u);
  expect(phone).toMatch(
    /aria-current="page"[^>]*href="\/more"|href="\/more"[^>]*aria-current="page"/u,
  );
});

test('a System page marks Fleet on desktop and Home on a phone', async () => {
  const { desktop, phone } = await navAt('/systems/server-1');
  expect(desktop).toMatch(/aria-current="page"[^>]*href="\/"|href="\/"[^>]*aria-current="page"/u);
  expect(phone).toMatch(/aria-current="page"[^>]*href="\/"|href="\/"[^>]*aria-current="page"/u);
});

test('from 1024 px the top bar ends with an icon-only More trigger', async () => {
  const html = await render();
  const header = /<header[^>]*>[\s\S]*<\/header>/u.exec(html)?.[0] ?? '';
  const more = /<button[^>]*aria-label="More"[^>]*>[\s\S]*?<\/button>/u.exec(header)?.[0] ?? '';
  expect(more).toMatch(/^<button[^>]*class="[^"]*\bhidden\b[^"]*\blg:flex\b/u);
  expect(more).toContain('aria-haspopup="dialog"');
  expect(more).toContain('aria-expanded="false"');
  // Icon only: the name comes from the label, the icon is hidden.
  expect(more.replaceAll(/<[^>]+>/gu, '')).toBe('');
  expect(more).toMatch(/<svg[^>]*aria-hidden="true"/u);
  expect(header.lastIndexOf('aria-label="More"')).toBeGreaterThan(
    header.indexOf('role="combobox"'),
  );
});

test('with no alert or warning open, the header counts nothing open and claims no health', async () => {
  // Notes and unknown Services can sit behind the same zero counts, so the
  // header names what it counts, as Home's sentence starts.
  const html = await render(0, {
    counts: { alert: 0, note: 2, warning: 0 },
    systems: 1,
    verdictShown: true,
  });
  const header = /<header[^>]*>[\s\S]*<\/header>/u.exec(html)?.[0] ?? '';
  expect(header.replaceAll(/<[^>]+>/gu, ' ')).toContain('No alerts or warnings');
  expect(header).not.toContain('All clear');
  expect(header).not.toContain('stroke-status-good');
});
