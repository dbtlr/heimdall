// The Collectors page's changes to Pairing codes and pairings, driven by keyboard and
// pointer against a Hub the test answers for.
import { expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import userEvent from '@testing-library/user-event';

import { operatorSession } from '../lib/operator.ts';
import type { CollectorRow, CollectorsRead } from '../server/collectors-types.ts';
import { CollectorsContent } from './collectors.tsx';
import { OperatorProvider } from './operator.tsx';
import { settle, show, useDocument } from './ui/test-dom.ts';

useDocument();

const NOW = Date.now();
const MINUTE = 60_000;
const CODE = '7K3M-Q9XA';
const OPERATIONS = ['issue_pairing_code', 'withdraw_pairing_code', 'unpair_system'];

const row = (name: string, over: Partial<CollectorRow> = {}): CollectorRow => ({
  arch: undefined,
  clockOffsetAt: undefined,
  clockOffsetMs: undefined,
  firstReport: { at: NOW - 59 * MINUTE, kind: 'at' },
  lastReportAt: NOW,
  lastSeenAt: NOW,
  name,
  pairedAt: NOW - 60 * MINUTE,
  pairingId: '1',
  platform: undefined,
  rejected: undefined,
  replacementExpiresAt: undefined,
  replacementId: undefined,
  silencedUntil: undefined,
  sleeps: false,
  spool: undefined,
  stale: undefined,
  version: undefined,
  ...over,
});

const replacing = (id: string) => ({
  replacementExpiresAt: NOW + 9 * MINUTE,
  replacementId: id,
});

const waitingFor = (system: string, id: string) => ({
  expiresAt: NOW + 9 * MINUTE,
  id,
  system,
});

const recordOf = (operation: string) => ({
  actor: { id: '1', kind: 'device', name: 'Desk Firefox' },
  at: new Date(NOW).toISOString(),
  count: 1,
  detail: null,
  id: '1',
  lastAt: new Date(NOW).toISOString(),
  operation,
  outcome: 'applied',
  reason: null,
  target: null,
});

const issuedAs = (system: string, { id = '9', paired = false } = {}) =>
  Response.json({
    change: recordOf('issue_pairing_code'),
    pairingCode: {
      code: CODE,
      expiresAt: new Date(NOW + 10 * MINUTE).toISOString(),
      id,
      paired,
      system,
    },
  });

// The page at `url`, approved, reading `read` until `reads` replaces it.
// `answer` is the Hub's to each change, which `sent` lists.
const openPage = async (
  url: string,
  first: Partial<CollectorsRead>,
  answer: (request: string) => Promise<Response> | Response,
) => {
  let read: CollectorsRead = {
    collectors: [],
    newSystemCodes: [],
    now: NOW,
    purged: [],
    purges: [],
    retired: [],
    ...first,
  };
  const sent: string[] = [];
  const session = operatorSession({
    fetch: (path, init) => {
      if (path.endsWith('/self')) {
        const caller = { id: '1', kind: 'device', name: 'Desk Firefox' };
        return Promise.resolve(Response.json({ caller, operations: OPERATIONS }));
      }
      const body = typeof init.body === 'string' ? ` ${init.body}` : '';
      const request = `${init.method ?? ''} ${path.replace('/api/v1/operator', '')}${body}`;
      sent.push(request);
      return Promise.resolve(answer(request));
    },
    memory: { read: () => [], write: () => {} },
    reread: () => {
      void router.invalidate();
    },
  });
  const root = createRootRoute({
    component: () => (
      <OperatorProvider session={session}>
        <Outlet />
      </OperatorProvider>
    ),
  });
  const page = createRoute({
    component: () => (
      <CollectorsContent read={page.useLoaderData()} selected={page.useSearch().system} />
    ),
    getParentRoute: () => root,
    loader: () => read,
    path: '/collectors',
    validateSearch: ({ system }: { system?: string }) => (system === undefined ? {} : { system }),
  });
  const others = ['/more', '/hub', '/systems/$name'].map((path) =>
    createRoute({ getParentRoute: () => root, path }),
  );
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [url] }),
    routeTree: root.addChildren([page, ...others]),
  });
  await router.load();
  show(<RouterProvider router={router} />);
  await settle();
  return {
    leave: async () => {
      await router.navigate({ to: '/more' });
      await settle();
    },
    path: () => router.state.location.pathname,
    // What the next read says, read at once as a refresh does.
    reads: async (next: Partial<CollectorsRead>, isRefresh = true) => {
      read = { ...read, now: read.now + 15_000, ...next };
      if (isRefresh) {
        await router.invalidate();
        await settle();
      }
    },
    sent,
    system: () => router.state.location.search,
  };
};

const user = () => userEvent.setup({ document });
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (each) => (each.getAttribute('aria-label') ?? each.textContent?.trim()) === name,
  );
const press = async (name: string) => {
  const found = button(name);
  if (found === undefined) {
    throw new Error(`No button ${name}.`);
  }
  await user().click(found);
  await settle();
};
// Replaces the name in the focused field in one step, then settles: this
// document does not render between two keystrokes, as a browser does.
const fill = async (text: string) => {
  const keyboard = user();
  await keyboard.clear(document.activeElement!);
  await settle();
  await keyboard.paste(text);
  await settle();
};
const enter = async () => {
  await user().keyboard('{Enter}');
  await settle();
};
const page = () => document.body.textContent ?? '';
const said = () =>
  [...document.querySelectorAll('[role="status"]')].map((each) => each.textContent).join('');
const focused = () =>
  document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent;

test('a code for a new System is issued by name, shown with its command, and gone once its Collector uses it', async () => {
  const at = await openPage('/collectors', { collectors: [row('server-1')] }, () => {
    void at.reads({ newSystemCodes: [waitingFor('laptop-3', '9')] }, false);
    return issuedAs('laptop-3');
  });
  await press('Issue code for a new System');
  expect(document.activeElement?.tagName).toBe('INPUT');

  await fill('Laptop_3');
  await enter();
  expect(page()).toContain('Use 1 to 63 lowercase letters');
  expect(at.sent).toEqual([]);

  await fill('server-1');
  expect(page()).toContain('server-1 is already paired, so this is a replacement code.');
  expect(button('Issue replacement code')).toBeDefined();

  await fill('laptop-3');
  await enter();
  expect(at.sent).toEqual(['POST /pairing-codes {"system":"laptop-3"}']);
  expect(at.system()).toEqual({ system: 'laptop-3' });
  expect(focused()).toBe('Pairing code for laptop-3');
  expect(page()).toContain(`heimdall-collector pair ${CODE}`);

  // The Collector redeems it while the page is open.
  const paired = row('laptop-3', { firstReport: { kind: 'pending' }, pairedAt: NOW + 5000 });
  await at.reads({ collectors: [row('server-1'), paired], newSystemCodes: [] });
  expect(page()).not.toContain(CODE);
  expect(said()).toContain('A Collector used the code, so laptop-3 is paired');
  expect(said()).toContain('heimdall-collector service install');
  expect(focused()).toBe('laptop-3');

  const reporting = row('laptop-3', { pairedAt: NOW + 5000 });
  await at.reads({ collectors: [row('server-1'), reporting] });
  expect(said()).toContain('A Collector used the code, so laptop-3 is paired.');
  expect(said()).not.toContain('heimdall-collector service');
});

test('a first code is never announced as one that already waits', async () => {
  const { promise, resolve } = Promise.withResolvers<Response>();
  const at = await openPage('/collectors', { collectors: [row('server-1')] }, () => promise);
  await press('Issue code for a new System');
  await fill('laptop-3');
  await enter();
  await at.reads({ newSystemCodes: [waitingFor('laptop-3', '9')] });
  expect(page()).not.toContain('already waits');
  resolve(issuedAs('laptop-3'));
  await settle();
  expect(focused()).toBe('Pairing code for laptop-3');
});

test('with nothing paired yet, the first setup offers the code of the first System', async () => {
  const at = await openPage('/collectors', {}, () => {
    void at.reads({ newSystemCodes: [waitingFor('laptop-3', '9')] }, false);
    return issuedAs('laptop-3');
  });
  await press('Issue code for a new System');
  await fill('laptop-3');
  await enter();
  expect(page()).toContain(`heimdall-collector pair ${CODE}`);
  expect(page()).toContain('Pairing code');
});

test('withdrawing asks once, names only the code, and leaves the Collector’s token', async () => {
  const at = await openPage(
    '/collectors',
    { collectors: [row('server-1', replacing('4'))] },
    () => {
      void at.reads({ collectors: [row('server-1')] }, false);
      return Response.json({ change: recordOf('withdraw_pairing_code') });
    },
  );
  await press('Withdraw code');
  expect(at.sent).toEqual([]);
  expect(page()).toContain('server-1 keeps its current token, so its Collector is left alone.');
  await press('Withdraw code');
  expect(at.sent).toEqual(['DELETE /pairing-codes/4']);
  expect(said()).toBe('Code withdrawn. The token server-1 has still works.');
  expect(focused()).toBe('server-1');
  expect(button('Issue replacement code')).toBeDefined();
});

test('a code used before it could be withdrawn says so, with what to do next', async () => {
  const at = await openPage(
    '/collectors?system=laptop-3',
    { collectors: [row('server-1')], newSystemCodes: [waitingFor('laptop-3', '9')] },
    () => {
      const paired = row('laptop-3', { firstReport: { kind: 'pending' } });
      void at.reads({ collectors: [row('server-1'), paired], newSystemCodes: [] }, false);
      return Response.json(
        { code: 'conflict', error: 'That code was already used.' },
        { status: 409 },
      );
    },
  );
  await press('Withdraw code');
  await press('Withdraw code');
  expect(said()).toContain('Not withdrawn: a Collector had already used the code.');
  expect(page()).toContain('First accepted Report');
});

test('a withdrawn code of a new System leaves the page on that System, ready for another', async () => {
  const at = await openPage(
    '/collectors?system=laptop-3',
    { collectors: [row('server-1')], newSystemCodes: [waitingFor('laptop-3', '9')] },
    () => {
      void at.reads({ newSystemCodes: [] }, false);
      return Response.json({ change: recordOf('withdraw_pairing_code') });
    },
  );
  await press('Withdraw code');
  await press('Withdraw code');
  expect(said()).toBe('Code withdrawn.');
  expect(focused()).toBe('laptop-3');
  expect(button('Issue Pairing code')).toBeDefined();
});

test('a question about a code closes when a newer code replaces it, and never withdraws the newer one', async () => {
  const at = await openPage('/collectors', { collectors: [row('server-1', replacing('4'))] }, () =>
    Response.json({ change: null }),
  );
  await press('Withdraw code');
  await at.reads({ collectors: [row('server-1', replacing('5'))] });
  expect(document.querySelector('[role="group"]')).toBeNull();
  expect(said()).toBe('A newer code replaced that one, which no longer works.');
  expect(at.sent).toEqual([]);
});

test('an issue the Hub did not answer keeps the name, and says a code can wait unseen', async () => {
  const at = await openPage('/collectors', { collectors: [row('server-1')] }, () =>
    Response.json({ code: 'unavailable', error: 'x' }, { status: 503 }),
  );
  await press('Issue code for a new System');
  await fill('laptop-3');
  await enter();
  expect(at.sent).toHaveLength(1);
  expect(said()).toContain('may or may not have happened');
  expect(said()).toContain('If a code waits for laptop-3 now, nobody has seen it.');
  expect(document.querySelector('input')?.value).toBe('laptop-3');
  await user().keyboard('{Escape}');
  await settle();
  expect(focused()).toBe('Issue code for a new System');
});

const unpaired = (name: string) =>
  row(name, { firstReport: undefined, pairedAt: undefined, pairingId: undefined });
const items = () => [...document.querySelectorAll('[role="group"] li')].map((li) => li.textContent);

test('after a purge that follows an unpairing, the page says of neither what is not so', async () => {
  const at = await openPage('/collectors', { collectors: [row('server-1')] }, () => {
    void at.reads({ collectors: [unpaired('server-1')] }, false);
    return Response.json({ change: recordOf('unpair_system') });
  });
  await press('Unpair server-1');
  await press('Unpair server-1');
  expect(said()).toContain('server-1 is unpaired.');
  const purge = {
    at: NOW,
    by: { kind: 'device', name: 'iPhone' },
    id: '9',
    outcome: 'running',
    reason: undefined,
    system: 'server-1',
  } as const;
  await at.reads({ collectors: [unpaired('server-1')], purges: [purge] });
  await at.reads({ collectors: [], purges: [{ ...purge, outcome: 'applied' }] });
  expect(said()).toContain('server-1 is purged.');
  expect(said()).toContain('server-1 is unpaired. The Hub keeps no history of it.');
});

test('unpairing lists what changes and what stays, then leaves the System selected with its history', async () => {
  const both = { ...replacing('4'), silencedUntil: NOW + 60 * MINUTE };
  const at = await openPage(
    '/collectors',
    { collectors: [row('server-1', { ...both, pairingId: '2' }), row('server-2')] },
    () => {
      void at.reads({ collectors: [row('server-2'), unpaired('server-1')] }, false);
      return Response.json({ change: recordOf('unpair_system') });
    },
  );
  await press('Unpair server-1');
  expect(items()).toHaveLength(6);
  expect(items()[1]).toBe('The waiting replacement code is withdrawn.');
  expect(items()[2]).toMatch(/^Its silence until .+ ends\.$/u);
  expect(page()).toContain('This does not stop or remove the Collector on server-1.');
  expect(at.sent).toEqual([]);

  await press('Unpair server-1');
  expect(at.sent).toEqual(['DELETE /pairings/2']);
  expect(at.system()).toEqual({ system: 'server-1' });
  expect(said()).toContain('server-1 is unpaired. Its history stays.');
  expect(focused()).toBe('server-1');
  expect(document.querySelector('[role="status"] a')?.getAttribute('href')).toBe(
    '/systems/server-1',
  );
  expect(button('Issue Pairing code')).toBeDefined();
  expect(button('Unpair server-1')).toBeUndefined();
});

test('a System without a code or a silence is not told that one ends', async () => {
  await openPage('/collectors', { collectors: [row('server-1')] }, () => new Response());
  await press('Unpair server-1');
  expect(items()).toEqual([
    'The Collector’s token stops working. Its next Report is refused.',
    'server-1 leaves Fleet and Home and moves to unpaired history.',
    'Its Vitals, records, Conditions and Sessions, under the usual retention.',
    'Pairing server-1 again continues the same history.',
  ]);
});

test('a pairing replaced while the question is open is the only one named, and the new one stays', async () => {
  const at = await openPage(
    '/collectors',
    { collectors: [row('server-1', { pairingId: '2' })] },
    () => Response.json({ change: null }),
  );
  await press('Unpair server-1');
  await at.reads({ collectors: [row('server-1', { pairingId: '3' })] });
  await press('Unpair server-1');
  expect(at.sent).toEqual(['DELETE /pairings/2']);
  expect(said()).toBe('Not unpaired: server-1 was paired again since. This is its new pairing.');
});

test('a System unpaired by someone else while the question is open says who did, and drops the question', async () => {
  const at = await openPage('/collectors', { collectors: [row('server-1')] }, () =>
    Response.json({ change: null }),
  );
  await press('Unpair server-1');
  await at.reads({
    collectors: [unpaired('server-1')],
    retired: [
      {
        history: undefined,
        name: 'server-1',
        unpaired: { at: NOW, by: { kind: 'device', name: 'iPhone Safari' } },
      },
    ],
  });
  expect(page()).toContain('by iPhone Safari');
  expect(document.querySelector('[role="group"]')).toBeNull();
  expect(focused()).toBe('server-1');
  expect(at.sent).toEqual([]);
});

test('a System with no history leaves the page on its name once unpaired', async () => {
  const silent = row('pi-1', {
    firstReport: { kind: 'pending' },
    lastReportAt: undefined,
    lastSeenAt: undefined,
  });
  const at = await openPage(
    '/collectors?system=pi-1',
    { collectors: [row('server-1'), silent] },
    () => {
      void at.reads({ collectors: [row('server-1')] }, false);
      return Response.json({ change: recordOf('unpair_system') });
    },
  );
  await press('Unpair pi-1');
  expect(items()).toContain('pi-1 leaves Fleet and Home.');
  expect(items()).toContain(
    'Transcripts kept from an earlier pairing, if any. pi-1 has sent nothing since it was paired.',
  );
  await press('Unpair pi-1');
  expect(said()).toBe('pi-1 is unpaired. The Hub keeps no history of it.');
  expect(focused()).toBe('pi-1');
});

test('an unpairing the Hub did not answer stays on its System and says so once', async () => {
  const silent = row('pi-1', { firstReport: { kind: 'pending' }, lastSeenAt: undefined });
  const at = await openPage(
    '/collectors?system=pi-1',
    { collectors: [row('server-1'), silent] },
    () => {
      void at.reads({ collectors: [row('server-1')] }, false);
      return new Response('lost', { status: 502 });
    },
  );
  await press('Unpair pi-1');
  await press('Unpair pi-1');
  expect(said()).toBe(
    'The Hub did not answer, so this may or may not have unpaired pi-1. It is unpaired now.',
  );
  expect(focused()).toBe('pi-1');
});

test('a code issued after the person left Collectors does not bring them back', async () => {
  const { promise, resolve } = Promise.withResolvers<Response>();
  const at = await openPage('/collectors', { collectors: [row('server-1')] }, () => promise);
  await press('Issue code for a new System');
  await fill('laptop-9');
  await enter();
  await at.leave();
  resolve(issuedAs('laptop-9'));
  await settle();
  expect(at.path()).toBe('/more');
});

test('a browser revoked meanwhile is told so where it asked, and loses the controls', async () => {
  const at = await openPage('/collectors', { collectors: [row('server-1')] }, () =>
    Response.json({ code: 'unauthorized', error: 'x' }, { status: 401 }),
  );
  await press('Unpair server-1');
  await press('Unpair server-1');
  expect(at.sent).toHaveLength(1);
  expect(said()).toContain('This browser is no longer approved, so nothing changed.');
});
