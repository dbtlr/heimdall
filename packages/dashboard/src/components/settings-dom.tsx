// Test support: a section of Hub settings over a Hub that a test plays, and what a
// person reads in its inspector, in the dialog on top, and in the notices.
import { useLocation } from '@tanstack/react-router';
import userEvent from '@testing-library/user-event';
import type { UserEvent } from '@testing-library/user-event';
import { useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';

import { NoticeRegion } from './patterns/notice.tsx';
import { control, refusal, showRouted } from './routed-dom.tsx';
import type { Answer } from './routed-dom.tsx';
import { settle } from './ui/test-dom.ts';

const toasts = () => document.querySelectorAll('[data-slot="toast"]');
// The notices of the tests before this one, which outlive their page.
let earlier: ReadonlySet<Element> = new Set();

// Shows what `render` makes of a read at `path`. `read` shows the next one.
export const openSettings = async <Read,>(
  render: (read: Read, at: { item: string | undefined; pathname: string }) => ReactNode,
  first: Read,
  {
    answer = () => refusal(500, 'unavailable'),
    path,
    self,
  }: { answer?: Answer; path: string; self: () => Response },
) => {
  let shown = first;
  const hub = { self };
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  function Page() {
    const read = useSyncExternalStore(subscribe, () => shown);
    const { pathname, search } = useLocation();
    const { item } = search as { item?: string };
    return (
      <>
        {render(read, { item, pathname })}
        <NoticeRegion />
      </>
    );
  }
  const routed = await showRouted(<Page />, {
    answer: (asked) => (asked.path === '/self' ? hub.self() : answer(asked)),
    everywhere: true,
    paths: [path],
  });
  earlier = new Set(toasts());
  return {
    ...routed,
    hub,
    read: async (next: Read) => {
      shown = next;
      for (const listener of listeners) {
        listener();
      }
      await settle();
    },
    user: userEvent.setup({ document }),
  };
};

export const words = (from: Element | null | undefined = document.body) =>
  (from?.textContent ?? '').replaceAll(/\s+/gu, ' ');

export const inspector = () =>
  document.querySelector('section h2[tabindex="-1"]')!.closest('section')!;

const openDialogs = () => [...document.querySelectorAll('[role="dialog"][data-open]')];

// The titles of the open dialogs, the outermost first.
export const dialogs = () =>
  openDialogs().map((each) => {
    const title = CSS.escape(each.getAttribute('aria-labelledby') ?? '');
    return words(document.querySelector(`#${title}`));
  });

// The dialog on top, such as an editor or the question over it.
export const dialog = () => {
  const top = openDialogs().at(-1);
  if (top === undefined) {
    throw new Error('No dialog is open.');
  }
  return top;
};

// The button or link that reads `name`: in the dialog on top, or on the page when
// none is open.
export const shownControl = (name: string): HTMLElement => {
  const top = openDialogs().at(-1);
  if (top === undefined) {
    return control(name);
  }
  const found = [...top.querySelectorAll<HTMLElement>('button, a')].find(
    (each) => (each.getAttribute('aria-label') ?? each.textContent?.trim()) === name,
  );
  if (found === undefined) {
    throw new Error(`Nothing in the dialog on top reads "${name}".`);
  }
  return found;
};

export const press = async (user: UserEvent, name: string) => {
  await user.click(shownControl(name));
  await settle();
};

export const isHeld = (name: string) => shownControl(name).getAttribute('aria-disabled') === 'true';

// What the notices over the page say, the newest first, less the button that dismisses
// one.
export const notices = () =>
  [...toasts()]
    .filter((each) => !earlier.has(each))
    .map((each) => words(each).replace(/Dismiss$/u, ''));
