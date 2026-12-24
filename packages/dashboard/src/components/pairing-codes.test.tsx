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
import { NoticeRegion, notify } from './patterns/notice.tsx';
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
  let isRevoked = false;
  const session = operatorSession({
    fetch: async (path, init) => {
      if (path.endsWith('/self') && isRevoked) {
        return Response.json({ code: 'unauthorized', error: 'x' }, { status: 401 });
      }
      if (path.endsWith('/self')) {
        const caller = { id: '1', kind: 'device', name: 'Desk Firefox' };
        return Response.json({ caller, operations: OPERATIONS });
      }
      const body = typeof init.body === 'string' ? ` ${init.body}` : '';
      const request = `${init.method ?? ''} ${path.replace('/api/v1/operator', '')}${body}`;
      sent.push(request);
      const response = await answer(request);
      isRevoked = response.status === 401;
      return response;
    },
    memory: { read: () => [], write: () => {} },
    reread: () => {
      void router.invalidate();
    },
  });
  const root = createRootRoute({
    component: () => (
      <OperatorProvider session={session}>
        <div id="page">
          <Outlet />
        </div>
        <NoticeRegion />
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
  // Takes the place of what an earlier test left.
  for (const about of ['laptop-3', 'pi-1', 'server-1']) {
    notify({ kind: 'done', text: '' }, { about });
  }
  show(<RouterProvider router={router} />);
  await settle();
  return {
    goTo: async (system: string) => {
      await router.navigate({ search: { system }, to: '/collectors' });
      await settle();
    },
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
// In the dialog on top, else on the page.
const button = (name: string) =>
  [...(dialogs().at(-1) ?? document).querySelectorAll<HTMLButtonElement>('button')].find(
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
// The page under the dialogs, and the dialog on top.
const page = () => document.querySelector('#page')?.textContent ?? '';
const dialogs = () => [...document.querySelectorAll('[role="dialog"][data-open]')];
const dialog = () => dialogs().at(-1)?.textContent ?? '';
const saidIn = (part: Element | null | undefined) =>
  [...(part?.querySelectorAll('[role="status"]') ?? [])].map((each) => each.textContent).join('');
const said = () => saidIn(document.querySelector('#page'));
const answered = () => saidIn(dialogs().at(-1));
const notices = () =>
  [...document.querySelectorAll('[data-slot="toast"]')].map((each) => each.textContent).join('');

const escape = async () => {
  await user().keyboard('{Escape}');
  await settle();
};

test('a code for a new System is issued by name in a dialog, then shown in its own with its command', async () => {
  const at = await openPage('/collectors', { collectors: [row('server-1')] }, () => {
    void at.reads({ newSystemCodes: [waitingFor('laptop-3', '9')] }, false);
    return issuedAs('laptop-3');
  });
  const before = page();
  await press('Issue code for a new System');
  expect(document.activeElement?.tagName).toBe('INPUT');

  await fill('Laptop_3');
  await enter();
  expect(dialog()).toContain('Use 1 to 63 lowercase letters');
  expect(at.sent).toEqual([]);

  await fill('server-1');
  expect(dialog()).toContain('server-1 is already paired, so this is a replacement code.');
  expect(button('Issue replacement code')).toBeDefined();
  expect(page()).toBe(before);

  await fill('laptop-3');
  await enter();
  expect(at.sent).toEqual(['POST /pairing-codes {"system":"laptop-3"}']);
  expect(at.system()).toEqual({ system: 'laptop-3' });
  expect(dialogs()).toHaveLength(1);
  expect(dialog()).toStartWith('Pairing code for laptop-3');
  expect(dialog()).toContain(`heimdall-collector pair ${CODE}`);
  expect(page()).not.toContain(CODE);
});

test('a code that is used while its dialog is open says so there, with what is next, until it is closed', async () => {
  const at = await openPage('/collectors', { collectors: [row('server-1')] }, () => {
    void at.reads({ collectors: [row('server-1', replacing('9'))] }, false);
    return issuedAs('server-1', { paired: true });
  });
  await press('Issue replacement code');
  expect(dialog()).toStartWith('Replacement code for server-1');
  expect(dialog()).toContain(CODE);

  const paired = row('server-1', { firstReport: { kind: 'pending' }, pairedAt: NOW + 5000 });
  await at.reads({ collectors: [paired] });
  expect(document.body.textContent).not.toContain(CODE);
  expect(answered()).toContain('A Collector used the code, so server-1 is paired with a new token');
  expect(answered()).toContain('heimdall-collector service restart');

  // Its Collector reports, so there is nothing left to do.
  await at.reads({ collectors: [row('server-1', { pairedAt: NOW + 5000 })] });
  expect(answered()).toBe('A Collector used the code, so server-1 is paired with a new token.');
  await press('Done');
  expect(dialogs()).toEqual([]);
  expect(said()).toBe('');
  expect(notices()).toBe('');
});

test('a code that is used once its dialog is closed says so in a notice, with what is next', async () => {
  const at = await openPage(
    '/collectors?system=laptop-3',
    { collectors: [row('server-1')], newSystemCodes: [waitingFor('laptop-3', '9')] },
    () => new Response(),
  );
  const paired = row('laptop-3', { firstReport: { kind: 'pending' }, pairedAt: NOW + 5000 });
  await at.reads({ collectors: [row('server-1'), paired], newSystemCodes: [] });
  expect(notices()).toContain('A Collector used the code, so laptop-3 is paired.');
  expect(notices()).toContain('heimdall-collector service install');
  expect(said()).toBe('');
});

test('a code that is replaced while its dialog is open is not shown any more', async () => {
  const at = await openPage('/collectors', { collectors: [row('server-1')] }, () => {
    void at.reads({ collectors: [row('server-1', replacing('9'))] }, false);
    return issuedAs('server-1', { paired: true });
  });
  await press('Issue replacement code');
  await at.reads({ collectors: [row('server-1', replacing('10'))] });
  expect(answered()).toBe('A newer code for server-1 replaced that one, which no longer works.');
  expect(document.body.textContent).not.toContain(CODE);
});

test('only its button or Escape closes a code, and the page shows it again while it waits', async () => {
  const at = await openPage('/collectors', { collectors: [row('server-1')] }, () => {
    void at.reads({ collectors: [row('server-1', replacing('9'))] }, false);
    return issuedAs('server-1', { paired: true });
  });
  await press('Issue replacement code');
  await escape();
  expect(dialogs()).toEqual([]);
  expect(page()).not.toContain(CODE);

  await press('Show code');
  expect(dialog()).toContain(CODE);
  expect(at.sent).toHaveLength(1);
});

test('a waiting code shows again after another System was on screen', async () => {
  const both = [row('server-1', replacing('9')), row('server-2')];
  const at = await openPage(
    '/collectors?system=server-1',
    { collectors: [row('server-1'), row('server-2')] },
    () => {
      void at.reads({ collectors: both }, false);
      return issuedAs('server-1', { paired: true });
    },
  );
  await press('Issue replacement code');
  await press('Done');
  await at.goTo('server-2');
  expect(dialogs()).toEqual([]);
  await at.goTo('server-1');
  await press('Show code');
  expect(dialog()).toContain(CODE);
});

test('an issue that is refused leaves the page as it was and says so in a notice', async () => {
  const { promise, resolve } = Promise.withResolvers<Response>();
  await openPage('/collectors', { collectors: [row('server-1')] }, () => promise);
  const before = page();
  await press('Issue replacement code');
  expect(button('Issue replacement code')?.getAttribute('aria-disabled')).toBe('true');
  expect(page()).toBe(before);
  resolve(Response.json({ code: 'conflict', error: 'A purge is running.' }, { status: 409 }));
  await settle();
  expect(notices()).toContain('A purge is running.');
  expect(page()).toBe(before);
  expect(dialogs()).toEqual([]);
});

test('a first code is never announced as one that already waits', async () => {
  const { promise, resolve } = Promise.withResolvers<Response>();
  const at = await openPage('/collectors', { collectors: [row('server-1')] }, () => promise);
  await press('Issue code for a new System');
  await fill('laptop-3');
  await enter();
  await at.reads({ newSystemCodes: [waitingFor('laptop-3', '9')] });
  expect(dialog()).not.toContain('already waits');
  resolve(issuedAs('laptop-3'));
  await settle();
  expect(dialog()).toStartWith('Pairing code for laptop-3');
});

test('with nothing paired yet, the first setup offers the code of the first System', async () => {
  const at = await openPage('/collectors', {}, () => {
    void at.reads({ newSystemCodes: [waitingFor('laptop-3', '9')] }, false);
    return issuedAs('laptop-3');
  });
  await press('Issue code for a new System');
  await fill('laptop-3');
  await enter();
  expect(dialog()).toContain(`heimdall-collector pair ${CODE}`);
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
  const before = page();
  await press('Withdraw code');
  expect(at.sent).toEqual([]);
  expect(page()).toBe(before);
  expect(dialog()).toContain('server-1 keeps its current token, so its Collector is left alone.');
  await press('Withdraw code');
  expect(at.sent).toEqual(['DELETE /pairing-codes/4']);
  expect(dialogs()).toEqual([]);
  expect(notices()).toContain('The code for server-1 is withdrawn. The token it has still works.');
  expect(said()).toBe('');
  expect(button('Issue replacement code')).toBeDefined();
});

test('withdrawing from the code’s own dialog asks on top of it, and closes both once it is done', async () => {
  const at = await openPage('/collectors', { collectors: [row('server-1')] }, (request) => {
    const isIssue = request.startsWith('POST');
    void at.reads({ collectors: [row('server-1', isIssue ? replacing('9') : {})] }, false);
    return isIssue
      ? issuedAs('server-1', { paired: true })
      : Response.json({ change: recordOf('withdraw_pairing_code') });
  });
  await press('Issue replacement code');
  await press('Withdraw code');
  expect(dialogs()).toHaveLength(2);
  await escape();
  expect(dialogs()).toHaveLength(1);
  expect(dialog()).toContain(CODE);

  await press('Withdraw code');
  await press('Withdraw code');
  expect(at.sent.at(-1)).toBe('DELETE /pairing-codes/9');
  expect(dialogs()).toEqual([]);
  expect(notices()).toContain(' is withdrawn.');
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
  expect(dialogs()).toEqual([]);
  expect(notices()).toContain('Not withdrawn: a Collector had already used the code for laptop-3.');
  expect(notices()).toContain('heimdall-collector service install');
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
  expect(notices()).toContain(' is withdrawn.');
  expect(page()).toContain('Not paired');
  expect(button('Issue Pairing code')).toBeDefined();
});

test('a question about a code closes when a newer code replaces it, and never withdraws the newer one', async () => {
  const at = await openPage('/collectors', { collectors: [row('server-1', replacing('4'))] }, () =>
    Response.json({ change: null }),
  );
  await press('Withdraw code');
  await at.reads({ collectors: [row('server-1', replacing('5'))] });
  expect(dialogs()).toEqual([]);
  expect(notices()).toContain(
    'A newer code for server-1 replaced that one, which no longer works.',
  );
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
  expect(answered()).toContain('may or may not have happened');
  expect(answered()).toContain('If a code waits for laptop-3 now, nobody has seen it.');
  expect(document.querySelector('input')?.value).toBe('laptop-3');
  await escape();
  expect(dialogs()).toEqual([]);
});

const unpaired = (name: string) =>
  row(name, { firstReport: undefined, pairedAt: undefined, pairingId: undefined });
const items = () =>
  [...(dialogs().at(-1)?.querySelectorAll('li') ?? [])].map((li) => li.textContent);

test('a purge that follows an unpairing takes the place of what was said of it', async () => {
  const at = await openPage('/collectors', { collectors: [row('server-1')] }, () => {
    void at.reads({ collectors: [unpaired('server-1')] }, false);
    return Response.json({ change: recordOf('unpair_system') });
  });
  await press('Unpair server-1');
  await press('Unpair server-1');
  expect(notices()).toContain('server-1 is unpaired. Its history stays.');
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
  expect(notices()).toContain('server-1 is purged.');
  expect(notices()).not.toContain('Its history stays.');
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
  const before = page();
  await press('Unpair server-1');
  expect(page()).toBe(before);
  expect(items()).toHaveLength(6);
  expect(items()[1]).toBe('The waiting replacement code is withdrawn.');
  expect(items()[2]).toMatch(/^Its silence until .+ ends\.$/u);
  expect(dialog()).toContain('This does not stop or remove the Collector on server-1.');
  expect(at.sent).toEqual([]);

  await press('Unpair server-1');
  expect(at.sent).toEqual(['DELETE /pairings/2']);
  expect(at.system()).toEqual({ system: 'server-1' });
  expect(dialogs()).toEqual([]);
  expect(notices()).toContain('server-1 is unpaired. Its history stays.');
  expect(notices()).toContain('stop it on server-1 with heimdall-collector service uninstall');
  expect(document.querySelector('[data-slot="toast"] a')?.getAttribute('href')).toBe(
    '/systems/server-1',
  );
  expect(said()).toBe('');
  expect(button('Issue Pairing code')).toBeDefined();
  expect(button('Unpair server-1')).toBeUndefined();
});

test('unpairing a System whose code waits tells of the unpairing, not of the code', async () => {
  const at = await openPage(
    '/collectors',
    { collectors: [row('server-1', { ...replacing('4'), pairingId: '2' })] },
    () => Response.json({ change: recordOf('unpair_system') }),
  );
  await press('Unpair server-1');
  await press('Unpair server-1');
  await at.reads({ collectors: [unpaired('server-1')] });
  expect(notices()).toContain('server-1 is unpaired. Its history stays.');
});

test('a browser revoked while it names a new System is not offered the button again', async () => {
  await openPage('/collectors', { collectors: [row('server-1')] }, () =>
    Response.json({ code: 'unauthorized', error: 'x' }, { status: 401 }),
  );
  await press('Issue code for a new System');
  await fill('server-9');
  await press('Issue code');
  document.querySelector('input')?.focus();
  await fill('server-8');
  expect(button('Issue code')).toBeUndefined();
  expect(answered()).toContain('This browser is no longer approved');
  expect(button('Close')).toBeDefined();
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
  expect(notices()).toContain(
    'Not unpaired: server-1 was paired again since. This is its new pairing.',
  );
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
  expect(dialogs()).toEqual([]);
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
  expect(notices()).toContain('pi-1 is unpaired. The Hub keeps no history of it.');
  expect(page()).toContain('Not paired');
});

test('an unpairing the Hub did not answer keeps the question open with the reason', async () => {
  await openPage(
    '/collectors',
    { collectors: [row('server-1')] },
    () => new Response('lost', { status: 502 }),
  );
  await press('Unpair server-1');
  await press('Unpair server-1');
  expect(answered()).toContain('may or may not have happened');
  expect(button('Unpair server-1')).toBeDefined();
  expect(notices()).toBe('');
});

test('what to do after an unpairing is told once the page has read it, however late that is', async () => {
  const at = await openPage('/collectors', { collectors: [row('server-1')] }, () =>
    Response.json({ change: recordOf('unpair_system') }),
  );
  await press('Unpair server-1');
  await press('Unpair server-1');
  expect(dialogs()).toEqual([]);
  await at.reads({ collectors: [unpaired('server-1')] });
  expect(notices()).toContain('stop it on server-1 with heimdall-collector service uninstall');
});

test('one that the next read shows was made after all', async () => {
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
  expect(dialogs()).toEqual([]);
  expect(notices()).toContain(
    'The Hub did not answer, so this may or may not have unpaired pi-1. It is unpaired now.',
  );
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

test('a browser revoked meanwhile keeps the question with the reason, and loses the controls', async () => {
  const at = await openPage('/collectors', { collectors: [row('server-1')] }, () =>
    Response.json({ code: 'unauthorized', error: 'x' }, { status: 401 }),
  );
  await press('Unpair server-1');
  await press('Unpair server-1');
  expect(at.sent).toHaveLength(1);
  expect(answered()).toContain('This browser is no longer approved, so nothing changed.');
  expect(button('Unpair server-1')).toBeUndefined();
  await press('Close');
  expect([...document.querySelectorAll('#page button')].map((each) => each.textContent)).toEqual(
    [],
  );
});
