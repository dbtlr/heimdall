// Test support: renders into the test document inside a memory router, with the
// session of a browser whose operator API `answer` plays.
import type { ChangeRecord } from '@heimdall/schema';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import type { UserEvent } from '@testing-library/user-event';
import type { ReactNode } from 'react';

import { keepReadings, keepReadingsOf } from '../lib/kept-readings.ts';
import { operatorSession } from '../lib/operator.ts';
import { OperatorProvider } from './operator.tsx';
import { settle, show } from './ui/test-dom.ts';

export type Asked = { body: unknown; method: string; path: string };

// What the operator API answers: `self` for who the browser is, and any other
// request by what it asks.
export type Answer = (asked: Asked) => Promise<Response> | Response;

export const reader = () => Response.json({ caller: null, operations: [] });

export const approvedAs =
  (name: string, id = '1') =>
  () =>
    Response.json({
      caller: { id, kind: 'device', name },
      operations: [
        'issue_approval_code',
        'withdraw_approval_code',
        'rename_device',
        'revoke_device',
        'create_client',
        'set_client_grants',
        'replace_client_token',
        'revoke_client',
        'change_condition_limits',
        'change_delivery_settings',
        'change_prices',
        'change_retention',
        'test_delivery',
        'release_setting',
      ],
    });

export const refusal = (status: number, code: string, headers: Record<string, string> = {}) =>
  Response.json({ code, error: `Refused: ${code}.` }, { headers, status });

export const record = (operation: string): ChangeRecord => ({
  actor: { id: '1', kind: 'device', name: 'Desk Firefox' },
  at: '2026-12-22T12:00:00.000Z',
  count: 1,
  detail: null,
  id: '9',
  lastAt: '2026-12-22T12:00:00.000Z',
  operation,
  outcome: 'applied',
  reason: null,
  target: null,
});

// Shows `node` at the last of `paths`, the ones before it being where the
// person came from, or with `everywhere` at every address. `load` reads the page's data, as a route's loader.
// `asked` holds every change sent, and none of the questions about who the browser is, which `askAgain` asks
// once more.
export const showRouted = async (
  node: ReactNode,
  {
    answer = reader,
    everywhere = false,
    load,
    paths = ['/here'],
  }: {
    answer?: Answer;
    everywhere?: boolean;
    load?: Parameters<typeof keepReadings>[0];
    paths?: string[];
  } = {},
) => {
  const asked: Asked[] = [];
  const session = operatorSession({
    fetch: (path, { body, method = 'GET' }) => {
      const request = {
        body: typeof body === 'string' ? (JSON.parse(body) as unknown) : undefined,
        method,
        path: path.replace('/api/v1/operator', ''),
      };
      if (request.path !== '/self') {
        asked.push(request);
      }
      return Promise.resolve(answer(request));
    },
    memory: { read: () => [], write: () => {} },
    reread: () => {},
  });
  const root = createRootRoute({
    component: () => (
      <OperatorProvider session={session}>
        <Outlet />
      </OperatorProvider>
    ),
  });
  const here = createRoute({
    component: () => node,
    getParentRoute: () => root,
    ...(load !== undefined && { loader: keepReadings(load) }),
    path: '/here',
  });
  const elsewhere = createRoute({
    component: () => (everywhere ? node : <p>Elsewhere</p>),
    getParentRoute: () => root,
    path: '$',
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: paths.slice(0, 1) }),
    routeTree: root.addChildren([here, elsewhere]),
  });
  if (load !== undefined) {
    keepReadingsOf(router);
  }
  await router.load();
  const container = show(<RouterProvider router={router} />);
  for (const to of paths.slice(1)) {
    // oxlint-disable-next-line no-await-in-loop -- one step at a time.
    await router.navigate({ to });
  }
  await settle();
  return { askAgain: session.ask, asked, container, router };
};

// The one button or link in the document that reads `name`.
export const control = (name: string): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>('button, a')].find(
    (each) => (each.getAttribute('aria-label') ?? each.textContent?.trim()) === name,
  );
  if (found === undefined) {
    throw new Error(`Nothing reads "${name}".`);
  }
  return found;
};

// Puts `value` in a field as one input, and waits for the page to have it. This
// document has no `window.event`, so React takes a keystroke for work that can
// wait, and on a busy machine one typed too soon after another is lost.
export const fill = async (user: UserEvent, field: Element, value: string) => {
  await user.clear(field);
  await settle();
  await user.paste(value);
  await settle();
};
