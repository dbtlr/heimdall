// The System page's silence, driven by keyboard, pointer and the test-only
// agent, which only this directory may import.
import { beforeAll, expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { useState } from 'react';
import { z } from 'zod';

import { operatorSession } from '../../lib/operator.ts';
import type { Silence } from '../../server/silences-types.ts';
import { OperatorProvider } from '../operator.tsx';
import { NoticeRegion } from '../patterns/notice.tsx';
import { fill } from '../routed-dom.tsx';
import { SilenceAlertsButton, SystemSilence, SystemSilenceProvider } from '../system-silence.tsx';
import { settle, show, useDocument } from './test-dom.ts';

useDocument();

let agent: ReturnType<typeof createAgent>;
beforeAll(() => {
  agent = createAgent();
});

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 22, 13, 28);
const iso = (ms: number) => new Date(ms).toISOString();

const silence = (change: Partial<Silence> = {}): Silence => ({
  id: '1',
  setAt: NOW - HOUR,
  setBy: { id: '4', kind: 'device', name: 'iPhone' },
  until: NOW + 2 * HOUR,
  ...change,
});

type Detail = { name: string; now: number; paired: boolean; silence: Silence | undefined };
const detailOf = (change: Partial<Detail> = {}): Detail => ({
  name: 'server-1',
  now: NOW,
  paired: true,
  silence: undefined,
  ...change,
});

const record = (operation: string) => ({
  actor: { id: '4', kind: 'device', name: 'iPhone' },
  at: iso(NOW),
  count: 1,
  detail: null,
  id: '9',
  lastAt: iso(NOW),
  operation,
  outcome: 'applied',
  reason: null,
  target: null,
});
const refuse = (status: number, code: string, error: string) =>
  Response.json({ code, error }, { status });

const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (each) => each.textContent?.trim() === name,
  );
// The text field beside the presets, which hold inputs of their own.
const other = () => document.querySelector<HTMLInputElement>('input:not([type="radio"])')!;
// The titles of the open dialogs, the outermost first.
const dialogs = () =>
  [...document.querySelectorAll('[role="dialog"][data-open]')].map(
    (dialog) =>
      document.querySelector(`#${CSS.escape(dialog.getAttribute('aria-labelledby') ?? '')}`)
        ?.textContent,
  );
const notices = () =>
  [...document.querySelectorAll('[data-slot="toast"]')].map((each) => each.textContent);
// What the page says under the dialogs, for every browser.
const line = () => document.querySelector('#page [data-silence]')?.textContent;
const pageButtons = () =>
  [...document.querySelectorAll('#page button')].map((each) => each.textContent);
const chosen = () => document.querySelector('[role="radio"][aria-checked="true"]')?.textContent;
const said = () =>
  [...document.querySelectorAll('[role="status"]')].map((each) => each.textContent).join('');
const page = () => document.body.textContent ?? '';

const UNTIL = z.object({ until: z.string() });
type Sent = { body: { until: string } | undefined; method: string; path: string };

// The page of one System, for a browser with `operations`, in front of a Hub
// that answers each change with `answer`. `read` is the page read again.
const open = async (
  first: Detail,
  {
    answer = () => refuse(503, 'unavailable', 'x'),
    operations = ['set_silence', 'clear_silence'],
  }: {
    answer?: (sent: Sent) => Promise<Response> | Response;
    operations?: string[] | undefined;
  } = {},
) => {
  const changes: Sent[] = [];
  const hub = { isAway: false, operations: operations as string[] | undefined };
  let read: ((detail: Detail) => void) | undefined;
  const session = operatorSession({
    fetch: async (path, init) => {
      if (init.method === 'GET') {
        if (hub.isAway) {
          return refuse(502, 'hub_unreachable', 'x');
        }
        return hub.operations === undefined
          ? refuse(401, 'unauthorized', 'x')
          : Response.json({
              caller:
                hub.operations.length === 0 ? null : { id: '4', kind: 'device', name: 'iPhone' },
              operations: hub.operations,
            });
      }
      const sent = {
        body: typeof init.body === 'string' ? UNTIL.parse(JSON.parse(init.body)) : undefined,
        method: init.method ?? '',
        path: path.replace('/api/v1/operator', ''),
      };
      changes.push(sent);
      return answer(sent);
    },
    memory: { read: () => [], write: () => {} },
    reread: () => {},
  });
  function Page() {
    const [detail, setDetail] = useState(first);
    read = setDetail;
    return (
      <>
        <div id="page">
          <SystemSilenceProvider detail={detail}>
            <SilenceAlertsButton />
            <SystemSilence />
          </SystemSilenceProvider>
        </div>
        <NoticeRegion />
      </>
    );
  }
  const root = createRootRoute({
    component: () => (
      <OperatorProvider session={session}>
        <Page />
      </OperatorProvider>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/'] }),
    routeTree: root,
  });
  await router.load();
  show(<RouterProvider router={router} />);
  await settle();
  return {
    changes,
    hub,
    read: async (detail: Detail) => {
      read?.(detail);
      await settle();
    },
    user: userEvent.setup({ document }),
  };
};

const silenced = ({ body }: Sent, change: Partial<Silence> = {}) => {
  const until = body?.until ?? '';
  return Response.json({
    change: record('set_silence'),
    silence: { ...silence(change), id: '2', setAt: iso(NOW), system: 'server-1', until },
  });
};

const press = async (p: { user: ReturnType<typeof userEvent.setup> }, name: string) => {
  await p.user.click(button(name)!);
  await settle();
};

test('a silence is set by keyboard for the preset chosen, and the page then says who holds it', async () => {
  const p = await open(detailOf(), { answer: (sent) => silenced(sent) });
  expect(line()).toBe('Alerts are not silenced.');
  button('Silence alerts')?.focus();
  await p.user.keyboard('{Enter}');
  await settle();
  expect(dialogs()).toEqual(['Silence alerts for server-1']);
  expect(document.activeElement?.closest('[role="dialog"]')).not.toBeNull();
  expect(pageButtons()).toEqual(['Silence alerts']);
  expect(page()).toContain('Conditions still show and count toward its health.');
  expect(button('Silence for 2h')).toBeDefined();

  await p.user.keyboard('{Tab}{ArrowRight}');
  await settle();
  button('Silence for 8h')?.focus();
  await p.user.keyboard('{Enter}');
  await settle();

  expect(p.changes).toHaveLength(1);
  const { body, method, path } = p.changes[0]!;
  expect([method, path]).toEqual(['PUT', '/systems/server-1/silence']);
  expect(Date.parse(body?.until ?? '') - NOW - 8 * HOUR).toBeWithin(0, 5000);
  expect(dialogs()).toEqual([]);
  expect(notices().join('')).toContain('server-1 is silent until');
  expect(line()).toContain('Silenced until');
  expect(line()).toContain('Set by iPhone');
  expect(pageButtons()).toEqual(['Change silence']);
});

test('another length stands in for the preset, takes what the CLI takes, and sends nothing else', async () => {
  const p = await open(detailOf(), { answer: (sent) => silenced(sent) });
  await press(p, 'Silence alerts');
  expect(chosen()).toBe('2h');

  const typed = await agent.act({
    steps: [{ action: 'setValue', args: ['2w'], ref: 'Or another length' }],
  });
  await settle();
  expect(typed.ok, typed.error?.message).toBe(true);
  expect(chosen()).toBeUndefined();
  await press(p, 'Cancel');
  await press(p, 'Silence alerts');
  expect(other().value).toBe('');

  await fill(p.user, other(), '2w');
  await p.user.keyboard('{Enter}');
  await settle();
  expect(page()).toContain('Use a duration of up to 365 days, such as 30m, 2h, 1d, or 1h30m.');
  expect(p.changes).toEqual([]);

  await fill(p.user, other(), '1h30m');
  await press(p, 'Silence for 1h30m');
  expect(p.changes).toHaveLength(1);
});

test('a silence is cleared by id, from a question over its dialog that Escape closes alone', async () => {
  const p = await open(detailOf({ silence: silence() }), {
    answer: () => Response.json({ change: record('clear_silence') }),
  });
  await press(p, 'Change silence');
  expect(page()).toContain('New end: ');
  await press(p, 'Clear silence now');
  expect(dialogs()).toEqual(['Change the silence on server-1', 'Clear the silence on server-1?']);
  await p.user.keyboard('{Escape}');
  await settle();
  expect(dialogs()).toEqual(['Change the silence on server-1']);
  expect(p.changes).toEqual([]);

  await press(p, 'Clear silence now');
  await press(p, 'Clear silence');
  expect(p.changes).toEqual([{ body: undefined, method: 'DELETE', path: '/silences/1' }]);
  expect(dialogs()).toEqual([]);
  expect(notices().join('')).toContain('Silence cleared. Alerts for server-1 can send again.');
  expect(line()).toBe('Alerts are not silenced.');
  expect(pageButtons()).toEqual(['Silence alerts']);
});

test('a silence replaced or gone while its dialog is open says what holds now, keeps the draft, and takes back the question', async () => {
  const p = await open(detailOf({ silence: silence() }));
  await press(p, 'Change silence');
  await fill(p.user, other(), '45m');
  await press(p, 'Clear silence now');
  const theirs = silence({ id: '2', setBy: { id: '7', kind: 'client', name: 'agent' } });
  await p.read(detailOf({ silence: { ...theirs, until: NOW + 5 * HOUR } }));
  expect(dialogs()).toEqual(['Change the silence on server-1']);
  expect(said()).toContain('The client agent replaced the silence meanwhile.');

  await p.read(detailOf());
  expect(dialogs()).toEqual(['Silence alerts for server-1']);
  expect(said()).toContain('That silence no longer holds. Alerts for server-1 can send again.');
  expect(other().value).toBe('45m');
  expect(button('Silence for 45m')).toBeDefined();
  expect(p.changes).toEqual([]);
});

test('a clear that finds nothing to clear says so and leaves the page to show what holds', async () => {
  const p = await open(detailOf({ silence: silence() }), {
    answer: () => Response.json({ change: null }),
  });
  await press(p, 'Change silence');
  await press(p, 'Clear silence now');
  await press(p, 'Clear silence');
  expect(dialogs()).toEqual([]);
  expect(notices().join('')).toContain('That silence no longer held, so nothing changed.');
});

test('a silence ends on the page by the dashboard server’s clock', async () => {
  await open(detailOf({ silence: silence({ until: NOW + 1500 }) }));
  expect(line()).toContain('Silenced until');
  await Bun.sleep(2200);
  await settle();
  expect(line()).toBe('Alerts are not silenced.');
  expect(pageButtons()).toEqual(['Silence alerts']);
});

test('a stopped Hub leaves focus on the button that asked, which then sends nothing', async () => {
  const p = await open(detailOf(), {
    answer: () => {
      p.hub.isAway = true;
      return refuse(502, 'hub_unreachable', 'x');
    },
  });
  await press(p, 'Silence alerts');
  await press(p, 'Silence for 2h');
  expect(document.activeElement?.textContent).toBe('Silence for 2h');
  await p.user.keyboard('{Enter}');
  await settle();
  expect(p.changes).toHaveLength(1);
});

test('an answer that never came keeps the draft and says what the page shows, until the silence turns up', async () => {
  const p = await open(detailOf());
  await press(p, 'Silence alerts');
  await fill(p.user, other(), '3h');
  await press(p, 'Silence for 3h');
  expect(said()).toContain('The Hub did not confirm this');
  expect(said()).toContain('This page shows no silence.');
  expect(other().value).toBe('3h');

  const until = Date.parse(p.changes[0]?.body?.until ?? '');
  await p.read(detailOf({ silence: silence({ until }) }));
  expect(dialogs()).toEqual([]);
  expect(line()).toContain('Silenced until');
});

test('a browser revoked meanwhile keeps the open dialog with the reason, and loses every control', async () => {
  const p = await open(detailOf(), {
    answer: () => {
      p.hub.operations = undefined;
      return refuse(401, 'unauthorized', 'x');
    },
  });
  await press(p, 'Silence alerts');
  await fill(p.user, other(), '45m');
  await press(p, 'Silence for 45m');
  expect(dialogs()).toEqual(['Silence alerts for server-1']);
  expect(said()).toContain('This browser is no longer approved, so nothing changed.');
  expect(other().value).toBe('45m');
  expect(button('Silence for 45m')).toBeUndefined();
  await press(p, 'Close');
  expect(dialogs()).toEqual([]);
  expect(pageButtons()).toEqual([]);
});

test('a System unpaired while its dialog is open can no longer be silenced, and the dialog says why', async () => {
  const p = await open(detailOf());
  await press(p, 'Silence alerts');
  await p.read(detailOf({ paired: false }));
  expect(said()).toContain('server-1 is no longer paired');
  expect(button('Silence for 2h')).toBeUndefined();
  expect(pageButtons()).toEqual([]);
});

test('a reader sees who set the silence and no control, and an unpaired System has neither', async () => {
  const reader = await open(
    detailOf({ silence: silence({ setBy: { id: null, kind: 'cli', name: null } }) }),
    { operations: [] },
  );
  expect(line()).toContain('Set from the command line');
  expect(line()).toContain('Conditions still count');
  expect(pageButtons()).toEqual([]);
  await reader.read(detailOf({ paired: false }));
  expect(line()).toBeUndefined();
  expect(pageButtons()).toEqual([]);
});
