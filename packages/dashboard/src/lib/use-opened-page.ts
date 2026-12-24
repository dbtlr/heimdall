import { useEffect, useRef } from 'react';
import type { FocusEvent, MouseEvent } from 'react';

const isShown = (element: Element | null) => element?.checkVisibility() === true;

// Keeps the focus where a list gives way to the page of one row, as it does on a phone:
// opening a row focuses the page's title, and going back focuses the row's link. While
// both show, as from 1024 px, the focus stays where it is, and so does one that has
// moved to something else on screen, such as a dialog. `list` and `page` are the props of
// what holds each.
export const useOpenedPage = (isOpen: boolean) => {
  const list = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  // The link of the row that was opened.
  const row = useRef<HTMLElement>(null);
  const wasOpen = useRef(isOpen);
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
    if (wasOpen.current === isOpen) {
      return;
    }
    wasOpen.current = isOpen;
    const { activeElement, body } = document;
    if (
      isShown((isOpen ? list : page).current) ||
      (activeElement !== body && isShown(activeElement))
    ) {
      return;
    }
    if (isOpen) {
      page.current?.querySelector<HTMLElement>('h2[tabindex="-1"]')?.focus({ preventScroll: true });
    } else {
      focusRow();
    }
  }, [isOpen]);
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
