import { useEffect, useRef } from 'react';
import type { FocusEvent, MouseEvent } from 'react';

import { focusPage } from './arrival-focus.ts';

const isShown = (element: Element | null) => element?.checkVisibility() === true;

// The link in `list` that opens `item` and shows at this width: a list can draw a row as
// a table and as a card, each with the link.
const linkTo = (item: string, list: HTMLElement | null) =>
  [...(list?.querySelectorAll<HTMLElement>('[data-opens]') ?? [])].find(
    (link) => link.dataset.opens === item && isShown(link),
  );

// Keeps the focus where a list gives way to the page of one row, as it does on a phone:
// opening a row focuses the page's title, and going back focuses the row's link. While
// both show, as from 1024 px, the focus stays where it is, and so does one that has
// moved to something else on screen, such as a dialog. With no such title or link, the
// focus goes to the title of the whole page. `list` and `page` are the props of what holds
// each.
//
// `opened` is whether a row is open, or the name of the open item, or `false`. With a
// name, going back focuses the link that carries it as `data-opens`, whichever row was
// followed last, and opening an item moves the focus even while the list shows, since
// that list leaves the open item out.
export const useOpenedPage = (opened: boolean | string) => {
  const list = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  // The link of the row that was opened.
  const row = useRef<HTMLElement>(null);
  const wasOpened = useRef(opened);
  // Whether going back focused that link, and it still holds the focus.
  const isReturned = useRef(false);
  // A change can redraw the row in another part of the list. It is then found by the id
  // of its link, and scrolled to, since it can stand out of sight.
  const focusRow = () => {
    const hasMoved = row.current?.isConnected === false;
    if (hasMoved && row.current !== null) {
      row.current = document.getElementById(row.current.id);
    }
    isReturned.current = row.current !== null;
    row.current?.focus({ preventScroll: !hasMoved });
  };
  useEffect(() => {
    const before = wasOpened.current;
    if (before === opened) {
      return;
    }
    wasOpened.current = opened;
    // The row that going back focused can leave the page as another opens.
    isReturned.current = false;
    const isOpen = opened !== false;
    const isNamed = typeof opened === 'string' || typeof before === 'string';
    const { activeElement, body } = document;
    if (
      (!isNamed && isShown((isOpen ? list : page).current)) ||
      (activeElement !== body && isShown(activeElement))
    ) {
      return;
    }
    if (isOpen) {
      const title = page.current?.querySelector<HTMLElement>('h2[tabindex="-1"]');
      title?.focus({ preventScroll: true });
    } else if (typeof before === 'string') {
      linkTo(before, list.current)?.focus();
    } else {
      focusRow();
    }
    if (document.activeElement === body) {
      focusPage();
    }
  }, [opened]);
  // The list shows as it was held at first, and a read after that can move the row.
  useEffect(() => {
    if (isReturned.current && row.current?.isConnected === false) {
      focusRow();
    }
  });
  return {
    list: {
      onBlurCapture: ({ target }: FocusEvent) => {
        if (target === row.current && target.isConnected) {
          isReturned.current = false;
        }
      },
      onClickCapture: ({ target }: MouseEvent) => {
        row.current = target instanceof Element ? target.closest('a') : null;
      },
      ref: list,
    },
    page: { ref: page },
  };
};
