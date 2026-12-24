import { expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';

import { testOutcome } from '../lib/delivery-test.ts';
import type { TestSent } from '../lib/delivery-test.ts';
import { operatorSession } from '../lib/operator.ts';
import { DeliveryTest } from './delivery-test.tsx';
import { OperatorProvider } from './operator.tsx';
import { NoticeRegion } from './patterns/notice.tsx';
import { settle, show, useDocument } from './ui/test-dom.ts';

useDocument();

const AT = '2026-12-22T13:29:10.000Z';

const change = (outcome: 'applied' | 'failed' | 'unknown', reason: string | null = null) => ({
  actor: { id: '1', kind: 'device' as const, name: 'iPhone' },
  at: AT,
  count: 1,
  detail: null,
  id: '9',
  lastAt: AT,
  operation: 'test_delivery',
  outcome,
  reason,
  target: null,
});

test.each<[string, TestSent, ReturnType<typeof testOutcome>]>([
  [
    'sent',
    { answer: { change: change('applied') }, kind: 'done' },
    { detail: 'Check your ntfy app for it.', kind: 'done', text: 'Test sent at 14:29.' },
  ],
  [
    'failed, with what to check in a file the Hub reads as it starts',
    {
      answer: {
        change: change('failed', 'The ntfy server answered 403, so check the token.'),
      },
      kind: 'done',
    },
    {
      detail: 'The ntfy server answered 403, so check the token.',
      kind: 'failed',
      text: 'The test at 14:29 was not sent.',
    },
  ],
  [
    'unknown',
    { answer: { change: change('unknown', 'Check the device.') }, kind: 'done' },
    { detail: 'Check the device.', kind: 'unknown', text: 'The test at 14:29 may have been sent.' },
  ],
  [
    'refused, such as beside another test',
    { code: 'conflict', error: 'Another test.', kind: 'refused', retryAfterS: undefined },
    { detail: 'Another test.', kind: 'failed', text: 'Test not sent.' },
  ],
])('a test that was %s says so of itself alone', (_case, sent, outcome) => {
  expect(testOutcome(sent, 'Europe/Berlin')).toEqual(outcome);
});

const button = () => document.querySelector('button');
const noticed = () => document.querySelector('[data-slot="toast"]')?.textContent ?? '';
const said = () => document.querySelector('[role="status"]')?.textContent;

// The foot of the card for a browser with `operations`; `leave` moves between
// two routes' cards, or off the page.
const open = async (
  operations: string[] | undefined,
  answer: () => Promise<Response> | Response = () => new Response(),
  state: Parameters<typeof DeliveryTest>[0]['delivery']['state'] = 'current',
) => {
  const hub = { operations };
  let sent = 0;
  const session = operatorSession({
    fetch: async (_path, init) => {
      if (init.method === 'GET') {
        return hub.operations === undefined
          ? Response.json({ code: 'unauthorized', error: 'x' }, { status: 401 })
          : Response.json({
              caller: { id: '1', kind: 'device', name: 'iPhone' },
              operations: hub.operations,
            });
      }
      sent += 1;
      return answer();
    },
    memory: { read: () => [], write: () => {} },
    reread: () => {},
  });
  let move: ((page: string) => void) | undefined;
  function Page() {
    const [page, setPage] = useState('index');
    move = setPage;
    const card = useRef<HTMLElement>(null);
    return page === 'gone' ? null : (
      <section ref={card} tabIndex={-1}>
        <DeliveryTest card={card} delivery={{ state }} key={page} />
        <NoticeRegion />
      </section>
    );
  }
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/'] }),
    routeTree: createRootRoute({
      component: () => (
        <OperatorProvider session={session}>
          <Page />
        </OperatorProvider>
      ),
    }),
  });
  await router.load();
  show(<RouterProvider router={router} />);
  await settle();
  return {
    hub,
    move: async (page: string) => {
      move?.(page);
      await settle();
    },
    sent: () => sent,
    user: userEvent.setup({ document }),
  };
};

test('one press sends one message, holds the button with its focus, and the result stays until the page is left', async () => {
  const answer = Promise.withResolvers<Response>();
  const p = await open(['test_delivery'], () => answer.promise);
  expect(said()).toContain('Sends one real, low-priority message');
  button()?.focus();
  await p.user.keyboard('{Enter}{Enter}');
  await settle();
  expect(said()).toBe('Sending a test message…');
  expect(button()?.getAttribute('aria-disabled')).toBe('true');
  answer.resolve(Response.json({ change: change('applied') }));
  await settle();
  expect(p.sent()).toBe(1);
  expect(said()).toMatch(/^Test sent at \d\d:29\.Check your ntfy app for it\.$/u);
  expect(document.activeElement).toBe(button());

  await p.move('section');
  expect(said()).toContain('Test sent at');
  await p.move('gone');
  await p.move('index');
  expect(said()).toContain('Sends one real, low-priority message');
});

test('a test that the Hub refused or never answered says so in a notice, and the card as it was', async () => {
  const answers = [Response.json({ code: 'conflict', error: 'Another test.' }, { status: 409 })];
  const p = await open(
    ['test_delivery'],
    () => answers.shift() ?? Promise.reject(new Error('The Hub is down.')),
  );
  const before = said();
  await p.user.click(button()!);
  await settle();
  expect(noticed()).toContain('Test not sent.Another test.');
  expect(said()).toBe(before);
  await p.user.click(button()!);
  await settle();
  expect(noticed()).toContain('The test may or may not have been sent.');
  expect(document.querySelectorAll('[data-slot="toast"]')).toHaveLength(1);
});

test('a browser that cannot test sees nothing, one revoked by its test hears why, and delivery that is off says so', async () => {
  const reader = await open([]);
  expect(document.body.textContent).toBe('');
  await reader.move('gone');

  const p = await open(['test_delivery'], () => {
    p.hub.operations = undefined;
    return Response.json({ code: 'unauthorized', error: 'x' }, { status: 401 });
  });
  await p.user.click(button()!);
  await settle();
  expect(document.querySelector('[data-operation]')).toBeNull();
  expect(noticed()).toContain('This browser is no longer approved');
  await p.move('gone');

  await open(['test_delivery'], undefined, 'off');
  expect(button()).toBeNull();
  expect(document.body.textContent).toContain('Turn delivery on to send a test message.');
});
