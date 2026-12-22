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
// The button that confirms has the trigger's name and follows it.
const confirm = () =>
  [...document.querySelectorAll('button')].findLast((each) => each.textContent === 'Clear silence');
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
      <SystemSilenceProvider detail={detail}>
        <SilenceAlertsButton />
        <SystemSilence />
      </SystemSilenceProvider>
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

test('a silence is set by keyboard for the preset chosen, and the banner then takes focus', async () => {
  const p = await open(detailOf(), { answer: (sent) => silenced(sent) });
  button('Silence alerts')?.focus();
  await p.user.keyboard('{Enter}');
  await settle();
  expect(document.activeElement?.textContent).toBe('Silence alert delivery for server-1');
  expect(button('Silence alerts')?.getAttribute('aria-expanded')).toBe('true');
  expect(button('Silence for 2h')).toBeDefined();

  await p.user.keyboard('{Tab}{ArrowRight}');
  await settle();
  expect(page()).toContain('in 8 hours.');
  button('Silence for 8h')?.focus();
  await p.user.keyboard('{Enter}');
  await settle();

  expect(p.changes).toHaveLength(1);
  const { body, method, path } = p.changes[0]!;
  expect([method, path]).toEqual(['PUT', '/systems/server-1/silence']);
  const until = body?.until ?? '';
  expect(Date.parse(until) - NOW - 8 * HOUR).toBeWithin(0, 5000);
  expect(page()).toContain('8 h left');
  expect(button('Silence alerts')).toBeUndefined();
  expect(document.activeElement?.getAttribute('role')).toBe('group');
  expect(document.activeElement?.textContent).toContain('Set by iPhone');
});

test('Other stands in for the preset, takes what the CLI takes, and sends nothing else', async () => {
  const p = await open(detailOf(), { answer: (sent) => silenced(sent) });
  await p.user.click(button('Silence alerts')!);
  await settle();
  expect(chosen()).toBe('2h');

  const typed = await agent.act({ steps: [{ action: 'setValue', args: ['2w'], ref: 'Other' }] });
  await settle();
  expect(typed.ok, typed.error?.message).toBe(true);
  expect(chosen()).toBeUndefined();
  await p.user.click(button('Cancel')!);
  await settle();
  await p.user.click(button('Silence alerts')!);
  await settle();

  await p.user.type(other(), '2w{Enter}');
  await settle();
  expect(page()).toContain('Use a duration of up to 365 days, such as 30m, 2h, 1d, or 1h30m.');
  expect(p.changes).toEqual([]);

  await p.user.clear(other());
  await p.user.type(other(), '1h30m');
  await settle();
  expect(page()).toContain('in 1 hour 30 minutes.');
  await p.user.click(button('Silence for 1h30m')!);
  await settle();
  expect(p.changes).toHaveLength(1);
});

test('Escape closes the panel and gives focus back, and one task is open at a time', async () => {
  const p = await open(detailOf({ silence: silence() }));
  await p.user.click(button('Change end')!);
  await settle();
  expect(page()).toContain('It replaces ');
  await p.user.click(button('Clear silence')!);
  await settle();
  expect(document.activeElement?.textContent).toBe('Clear the silence on server-1?');
  expect(page()).not.toContain('Change when the silence ends');

  await p.user.click(button('Change end')!);
  await settle();
  expect(page()).not.toContain('Clear the silence on server-1?');
  expect(document.activeElement?.textContent).toBe('Change when the silence ends');
  await p.user.keyboard('{Escape}');
  await settle();
  expect(document.querySelector('form')).toBeNull();
  expect(document.activeElement?.textContent).toBe('Change end');
});

test('clearing names the silence by id, asks once, and gives the header its button back with focus', async () => {
  const p = await open(detailOf({ silence: silence() }), {
    answer: () => Response.json({ change: record('clear_silence') }),
  });
  await p.user.click(button('Clear silence')!);
  await settle();
  await p.user.click(confirm()!);
  await settle();
  expect(p.changes).toEqual([{ body: undefined, method: 'DELETE', path: '/silences/1' }]);
  expect(said()).toBe('Silence cleared. Alerts for server-1 can send again.');
  expect(document.activeElement?.textContent).toBe('Silence alerts');
});

test('a silence replaced or gone while a task is open says what holds now, and an open panel keeps its draft', async () => {
  const p = await open(detailOf({ silence: silence() }));
  await p.user.click(button('Change end')!);
  await settle();
  await p.user.type(other(), '45m');
  const theirs = silence({ id: '2', setBy: { id: '7', kind: 'client', name: 'agent' } });
  await p.read(detailOf({ silence: { ...theirs, until: NOW + 5 * HOUR } }));
  expect(said()).toContain('The client agent replaced the silence meanwhile.');
  await p.read(detailOf());
  expect(said()).toBe('That silence no longer holds. Alerts for server-1 can send again.');
  expect(other().value).toBe('45m');
  expect(button('Silence for 45m')).toBeDefined();
  await p.user.click(button('Cancel')!);

  await p.read(detailOf({ silence: silence() }));
  await p.user.click(button('Clear silence')!);
  await settle();
  await p.read(detailOf({ silence: { ...theirs, until: NOW + 5 * HOUR } }));
  expect(page()).not.toContain('Clear the silence on server-1?');
  expect(said()).toContain('The client agent replaced the silence meanwhile.');
  expect(p.changes).toEqual([]);
});

test('a clear that finds nothing to clear, and an end that passes, say so', async () => {
  const p = await open(detailOf({ silence: silence() }), {
    answer: () => Response.json({ change: null }),
  });
  await p.user.click(button('Clear silence')!);
  await settle();
  await p.user.click(confirm()!);
  await p.read(detailOf());
  expect(said()).toBe('That silence no longer holds. Alerts for server-1 can send again.');

  await p.read(detailOf({ silence: silence({ until: NOW + 1500 }) }));
  expect(page()).toContain('Alerts silenced');
  await Bun.sleep(2200);
  await settle();
  expect(page()).not.toContain('Alerts silenced');
  expect(said()).toMatch(/^The silence ended at \d\d:28\. Alerts for server-1 can send again\.$/u);
  expect(button('Silence alerts')).toBeDefined();
});

test('clearing a silence that was replaced moves focus once, to what the next read shows, and never later', async () => {
  const p = await open(detailOf({ silence: silence() }), {
    answer: () => Response.json({ change: null }),
  });
  await p.user.click(button('Clear silence')!);
  await settle();
  await p.user.click(confirm()!);
  await settle();
  const theirs = silence({ id: '2', until: NOW + 5 * HOUR });
  await p.read(detailOf({ silence: theirs }));
  expect(document.activeElement?.textContent).toContain('Alerts silenced');
  // Somebody clears the newer one while the person is busy elsewhere.
  document.querySelector<HTMLElement>('[role="status"]')!.parentElement!.focus();
  const busy = document.activeElement;
  await p.read(detailOf());
  expect(button('Silence alerts')).toBeDefined();
  expect(document.activeElement === busy).toBe(true);
});

test('clearing on a System that was unpaired says only that the silence is over, and takes focus there', async () => {
  const p = await open(detailOf({ silence: silence() }), {
    answer: () => Response.json({ change: null }),
  });
  await p.user.click(button('Clear silence')!);
  await settle();
  await p.user.click(confirm()!);
  await settle();
  await p.read(detailOf({ paired: false }));
  expect(said()).toBe('That silence no longer holds.');
  expect(document.activeElement?.textContent).toBe('That silence no longer holds.');
});

test('a stopped Hub leaves focus on the button that asked, which then sends nothing', async () => {
  const p = await open(detailOf(), {
    answer: () => {
      p.hub.isAway = true;
      return refuse(502, 'hub_unreachable', 'x');
    },
  });
  await p.user.click(button('Silence alerts')!);
  await settle();
  await p.user.click(button('Silence for 2h')!);
  await settle();
  expect(document.activeElement?.textContent).toBe('Silence for 2h');
  await p.user.keyboard('{Enter}');
  await settle();
  expect(p.changes).toHaveLength(1);
});

test('an answer that never came keeps the draft and says what the page shows, until the silence turns up', async () => {
  const p = await open(detailOf());
  await p.user.click(button('Silence alerts')!);
  await settle();
  await p.user.click(button('Silence for 2h')!);
  await settle();
  expect(said()).toContain('The Hub did not confirm this');
  expect(said()).toContain('This page shows no silence.');
  expect(button('Silence for 2h')).toBeDefined();

  const until = Date.parse(p.changes[0]?.body?.until ?? '');
  await p.read(detailOf({ silence: silence({ until }) }));
  expect(document.querySelector('form')).toBeNull();
  expect(said()).toBe('');
  expect(document.activeElement?.textContent).toContain('Alerts silenced');
});

test('a browser revoked meanwhile, or a System unpaired, loses the controls and hears why', async () => {
  const p = await open(detailOf(), {
    answer: () => {
      p.hub.operations = undefined;
      return refuse(401, 'unauthorized', 'x');
    },
  });
  await p.user.click(button('Silence alerts')!);
  await settle();
  await p.user.click(button('Silence for 2h')!);
  await settle();
  expect(document.querySelectorAll('button')).toHaveLength(0);
  expect(said()).toBe('This browser is no longer approved, so nothing changed.');
});

test('a reader sees who set the silence and no control, and an unpaired System has none', async () => {
  const reader = await open(
    detailOf({ silence: silence({ setBy: { id: null, kind: 'cli', name: null } }) }),
    { operations: [] },
  );
  expect(page()).toContain('Set from the command line');
  expect(document.querySelectorAll('button')).toHaveLength(0);
  await reader.read(detailOf());
  expect(document.querySelectorAll('button')).toHaveLength(0);
  document.body.replaceChildren();

  await open(detailOf({ paired: false }));
  expect(document.querySelectorAll('button')).toHaveLength(0);
});
