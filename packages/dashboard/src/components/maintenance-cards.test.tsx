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

import type { MaintenanceSystem } from '../server/maintenance-types.ts';
import { MaintenanceCards } from './maintenance-cards.tsx';

const NOW = Date.UTC(2026, 11, 14, 14);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const system = (name: string, more: Partial<MaintenanceSystem> = {}): MaintenanceSystem => ({
  check: { at: NOW - HOUR, kind: 'current' },
  managers: ['APT'],
  packages: [],
  rebootSince: undefined,
  system: name,
  updates: [],
  ...more,
});

// A System with a security package, a Service update and a pending reboot; one
// whose package check failed; and one up to date.
const FIXTURE: MaintenanceSystem[] = [
  system('server-1', {
    packages: [
      {
        available: '3.0.14-1~deb12u2',
        cask: false,
        installation: 'system',
        installed: '3.0.14-1~deb12u1',
        label: 'openssl',
        manager: 'APT',
        name: 'openssl',
        security: true,
        securitySince: NOW - 2 * DAY,
      },
    ],
    rebootSince: NOW - 3 * DAY,
    updates: [
      {
        available: 'v2.4.1',
        installed: 'v2.3.0',
        name: 'grafana',
        security: false,
        since: NOW - DAY,
        upstream: 'github:grafana/grafana',
      },
    ],
  }),
  system('laptop-1', {
    check: { at: NOW - 2 * HOUR, kind: 'failed', manager: 'Homebrew', reason: 'brew timed out' },
    managers: ['Homebrew'],
  }),
  system('mini-1'),
];

const render = async () => {
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({
    component: () => <MaintenanceCards maintenance={{ now: NOW, systems: FIXTURE }} />,
    getParentRoute: () => root,
    path: '/maintenance',
  });
  const systemPage = createRoute({ getParentRoute: () => root, path: '/systems/$name' });
  const service = createRoute({
    getParentRoute: () => root,
    path: '/systems/$name/services/$service',
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/maintenance'] }),
    routeTree: root.addChildren([page, systemPage, service]),
  });
  await router.load();
  const html = renderToStaticMarkup(<RouterProvider router={router} />);
  // One entry per card, keyed by its System.
  return Object.fromEntries(
    html
      .split('<section')
      .slice(1)
      .map((part) => [/id="maintenance-([\w-]+)"/u.exec(part)?.[1] ?? '', part]),
  );
};

const text = (html: string) => html.replaceAll(/<[^>]+>/gu, '').replaceAll(/\s+/gu, ' ');

test('each card names its System as a link, and an up to date card is not faded', async () => {
  const cards = await render();
  expect(cards['server-1']).toMatch(/<a[^>]*class="[^"]*\btext-link\b[^"]*"[^>]*>server-1<\/a>/u);
  expect(cards['server-1']).not.toContain('bg-secondary');
  expect(cards['mini-1']).not.toContain('opacity-');
});

test('installed and available versions read as literals, the available one named in words', async () => {
  const card = (await render())['server-1'] ?? '';
  expect(card).toContain('<span class="font-mono">3.0.14-1~deb12u1</span>');
  expect(text(card)).toContain('Update 3.0.14-1~deb12u2');
  expect(card).toContain('<span class="font-mono">v2.4.1</span>');
  expect(card).not.toContain('→');
});

test('a Service update links to that System’s Service page, which then leads back here', async () => {
  const card = (await render())['server-1'] ?? '';
  expect(card).toMatch(
    /<a[^>]*href="\/systems\/server-1\/services\/grafana\?from=maintenance"[^>]*>grafana<\/a>/u,
  );
});

test('security and a pending reboot are stated as facts, not tinted as a level', async () => {
  const card = (await render())['server-1'] ?? '';
  expect(text(card)).toContain('Reboot pending for 3 d');
  expect(text(card)).toContain('Security update since 2 d ago');
  // Their urgency is the Hub's: an open Condition shows it on Fleet and the System.
  expect(card).not.toMatch(/text-status-|bg-status-/u);
});

test('a failed package check says when it failed', async () => {
  const card = (await render())['laptop-1'] ?? '';
  expect(text(card)).toContain('the Homebrew check failed 2 h ago (brew timed out)');
});
