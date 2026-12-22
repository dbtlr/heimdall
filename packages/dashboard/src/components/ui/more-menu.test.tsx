// The desktop More, driven by keyboard, pointer and the test-only agent. It
// lives beside the primitives because only this directory may import the
// agent bridge.
import { afterEach, beforeAll, describe, expect, mock, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';

import { APPEARANCE_KEY, chooseAppearance } from '../../lib/appearance.ts';
import type { UpdateState } from '../../lib/update-watch.ts';
import { DesktopMore, DeviceRows } from '../more-menu.tsx';
import { approvedAs, reader, refusal, showRouted } from '../routed-dom.tsx';
import { UpdateContext } from '../update-notice.tsx';
import { settle, show, useDocument } from './test-dom.ts';

useDocument();

let agent: ReturnType<typeof createAgent>;
beforeAll(() => {
  agent = createAgent();
});

afterEach(() => {
  localStorage.clear();
  // A choice storage refused stays with the page until one is kept.
  chooseAppearance('system');
  localStorage.clear();
  document.documentElement.className = '';
});

// The desktop More in a top bar, beside a control before and after it, on a
// router that knows the pages its links lead to.
const showMore = async (path = '/') => {
  const root = createRootRoute({
    component: () => (
      <>
        <header>
          <a href="#before">Before</a>
          <DesktopMore hubVersion="1.2.3" />
          <a href="#after">After</a>
        </header>
        <Outlet />
      </>
    ),
  });
  const pages = [
    '/',
    '/hub',
    '/hub/settings',
    '/hub/settings/$section',
    '/access',
    '/access/approve',
    '/collectors',
    '/doctor',
  ].map((page) =>
    createRoute({ component: () => <p>{page}</p>, getParentRoute: () => root, path: page }),
  );
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: root.addChildren(pages),
  });
  await router.load();
  show(<RouterProvider router={router} />);
  await settle();
  return router;
};

const trigger = () => document.querySelector<HTMLElement>('button[aria-label="More"]')!;
const panel = () => document.querySelector<HTMLElement>('[data-slot="popover-content"]');
const radio = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (element) => element.textContent === name,
  )!;

const openByKeyboard = async (user: ReturnType<typeof userEvent.setup>) => {
  trigger().focus();
  await user.keyboard('{Enter}');
  await settle();
};

describe('desktop More', () => {
  // Focus returning to the trigger after Escape is checked in a real browser by
  // scripts/check-controls.ts: this DOM leaves focus on the body.
  test('opens from the keyboard with focus inside, Tab moves within it, and Escape closes it', async () => {
    await showMore();
    const user = userEvent.setup({ document });
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    await openByKeyboard(user);
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    const first = document.activeElement;
    expect(panel()?.contains(first)).toBe(true);
    await user.tab();
    expect(document.activeElement).not.toBe(first);
    expect(panel()?.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    await settle();
    expect(panel()).toBeNull();
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
  });

  test('keeps a Light or Dark choice on this device and System follows the device', async () => {
    await showMore();
    const user = userEvent.setup({ document });
    await openByKeyboard(user);
    expect(radio('System').getAttribute('aria-checked')).toBe('true');
    await user.click(radio('Light'));
    expect(localStorage.getItem(APPEARANCE_KEY)).toBe('light');
    expect(document.documentElement.className).toBe('light');
    await user.click(radio('Dark'));
    expect(localStorage.getItem(APPEARANCE_KEY)).toBe('dark');
    expect(document.documentElement.className).toBe('dark');
    // This document's device prefers dark; the stub below turns it light.
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia');
    Object.defineProperty(globalThis, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        addEventListener: () => {},
        matches: query === '(prefers-color-scheme: light)',
        removeEventListener: () => {},
      }),
    });
    try {
      await user.click(radio('System'));
    } finally {
      Object.defineProperty(globalThis, 'matchMedia', saved!);
    }
    expect(localStorage.getItem(APPEARANCE_KEY)).toBe('system');
    expect(document.documentElement.className).toBe('light');
  });

  test('shows the stored choice when it opens', async () => {
    localStorage.setItem(APPEARANCE_KEY, 'dark');
    await showMore();
    await openByKeyboard(userEvent.setup({ document }));
    expect(radio('Dark').getAttribute('aria-checked')).toBe('true');
  });

  test('Approve, Hub status, Hub settings, Access, Collectors and Doctor are one step away, and following one closes More', async () => {
    const router = await showMore();
    const user = userEvent.setup({ document });
    await openByKeyboard(user);
    const links = [...panel()!.querySelectorAll('a')].map((link) => [
      link.getAttribute('href'),
      link.querySelector('.font-semibold')?.textContent,
    ]);
    expect(links).toEqual([
      ['/access/approve', 'Changes'],
      ['/hub', 'Hub status'],
      ['/hub/settings', 'Hub settings'],
      ['/access', 'Access'],
      ['/collectors', 'Collectors'],
      ['/doctor', 'Doctor'],
    ]);
    await user.click(panel()!.querySelector<HTMLElement>('a[href="/doctor"]')!);
    await settle();
    expect(router.state.location.pathname).toBe('/doctor');
    expect(panel()).toBeNull();
    expect(trigger().hasAttribute('data-current')).toBe(true);
  });

  test.each([
    ['/hub', 'page'],
    ['/hub/settings/limits', 'page'],
    ['/collectors', 'page'],
    ['/doctor', 'page'],
    ['/', null],
  ] as const)(
    'on %s the trigger tells assistive technology the current page: %s',
    async (path, current) => {
      await showMore(path);
      expect(trigger().getAttribute('aria-current')).toBe(current);
    },
  );

  test.each([
    ['/hub', 'Hub status'],
    ['/hub/settings/limits', 'Hub settings'],
  ])('on %s only %s is the current page in More', async (path, current) => {
    await showMore(path);
    await openByKeyboard(userEvent.setup({ document }));
    expect(
      [...panel()!.querySelectorAll('a[aria-current="page"]')].map(
        (link) => link.querySelector('span')?.textContent,
      ),
    ).toEqual([current]);
  });

  test('has no Administration entry', async () => {
    await showMore();
    await openByKeyboard(userEvent.setup({ document }));
    expect(panel()?.textContent).not.toContain('Administration');
  });

  test('an agent opens More and chooses an appearance by name', async () => {
    await showMore();
    const named = agent.snapshot().filter((entry) => !entry.offPage);
    expect(named.map((entry) => entry.label)).toContain('More');
    const result = await agent.act({
      steps: [
        { action: 'setOpen', args: [true], ref: 'More' },
        { action: 'setValue', args: ['Light'], ref: 'Appearance' },
      ],
    });
    await settle();
    expect(result.ok, result.error?.message).toBe(true);
    expect(localStorage.getItem(APPEARANCE_KEY)).toBe('light');
  });
});

describe('this device in More', () => {
  const READY: UpdateState = { build: 'next', kind: 'ready', version: '9.9.9' };

  test.each([
    ['system', 'Reload', { kind: 'current' }],
    ['light', 'Reload', { kind: 'current' }],
    ['dark', 'Update', READY],
    ['light', 'Update', READY],
  ] as const)(
    'with %s chosen, %s loads the page and leaves the choice stored',
    async (choice, action, state) => {
      localStorage.setItem(APPEARANCE_KEY, choice);
      const onReload = mock(() => {});
      await showRouted(
        <UpdateContext value={state}>
          <DeviceRows onReload={onReload} />
        </UpdateContext>,
      );
      const button = [...document.querySelectorAll('button')].find(
        (candidate) => candidate.textContent === action,
      );
      expect(button).toBeDefined();
      await userEvent.setup({ document }).click(button!);
      expect(onReload).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem(APPEARANCE_KEY)).toBe(choice);
    },
  );

  test('still says the choice holds for this page only when More opens again', async () => {
    await showMore();
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    });
    try {
      const user = userEvent.setup({ document });
      await openByKeyboard(user);
      await user.click(radio('Light'));
      expect(panel()?.textContent).toContain('This page only');
      await user.keyboard('{Escape}');
      await settle();
      expect(panel()).toBeNull();
      await openByKeyboard(user);
      expect(radio('Light').getAttribute('aria-checked')).toBe('true');
      expect(panel()?.textContent).toContain('This page only');
    } finally {
      Object.defineProperty(globalThis, 'localStorage', saved!);
    }
  });

  test('says a choice holds for this page only when storage refuses it', async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    });
    try {
      await showRouted(<DeviceRows />);
      await userEvent.setup({ document }).click(radio('Light'));
      expect(document.documentElement.className).toBe('light');
      expect(document.body.textContent).toContain('This page only');
    } finally {
      Object.defineProperty(globalThis, 'localStorage', saved!);
    }
  });

  test.each([
    ['Read only on this device', reader, true],
    ['Allowed on this device', approvedAs('iPhone'), false],
    ['No longer approved: read only', () => refusal(401, 'unauthorized'), true],
    ['Can’t reach the Hub right now', () => refusal(502, 'hub_unreachable'), false],
    ['Needs a newer Hub', () => refusal(404, 'unknown_operation'), false],
  ] as const)(
    'Changes reads "%s", and offers Approve only to a reader',
    async (words, answer, offered) => {
      await showRouted(<DeviceRows />, { answer });
      expect(document.body.textContent).toContain(words);
      const links = [...document.querySelectorAll('a')].map((link) => link.getAttribute('href'));
      expect(links).toEqual(offered ? ['/access/approve'] : []);
    },
  );
});
