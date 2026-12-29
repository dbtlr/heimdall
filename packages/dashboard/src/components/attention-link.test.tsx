import { expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';

import type { Attention } from '../server/attention-types.ts';
import { AttentionLink } from './attention-link.tsx';
import { control } from './routed-dom.tsx';
import { settle, show, useDocument } from './ui/test-dom.ts';

useDocument();

const NOW = Date.UTC(2026, 9, 6);

// Evidence the Hub holds no Condition for, so its link names a place on the System's page.
const ITEM: Attention = {
  checkedAt: NOW,
  evidence: 'old',
  firstDetected: NOW,
  kind: 'checks_missing',
  set: 'checks',
  subject: '',
  system: 'server-1',
  unpaired: false,
};

test('a link to a place on the System’s own page is never the current page, even once followed', async () => {
  const root = createRootRoute();
  const system = createRoute({
    component: () => <AttentionLink item={ITEM}>Checks missing</AttentionLink>,
    getParentRoute: () => root,
    path: '/systems/$name',
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/systems/server-1'] }),
    routeTree: root.addChildren([system]),
  });
  await router.load();
  show(<RouterProvider router={router} />);
  await settle();
  expect(control('Checks missing').getAttribute('aria-current')).toBeNull();

  control('Checks missing').click();
  await settle();
  expect(router.state.location.hash).not.toBe('');
  expect(control('Checks missing').getAttribute('aria-current')).toBeNull();
});
