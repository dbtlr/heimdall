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
  // Where the row's link leads, since a change can redraw the row elsewhere in the list.
  const row = useRef<string>(null);
  const wasOpen = useRef(isOpen);
  // The link that going back focused, for as long as it holds the focus.
  const returned = useRef<HTMLElement>(null);
  const focusRow = () => {
    returned.current =
      [...(list.current?.querySelectorAll('a') ?? [])].find(
        (each) => each.getAttribute('href') === row.current,
      ) ?? null;
    returned.current?.focus({ preventScroll: true });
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
  // The list shows as it was held at first, and a read after that can redraw the row in
  // another part of it, which takes the focus off the page.
  useEffect(() => {
    if (returned.current?.isConnected === false) {
      focusRow();
    }
  });
  return {
    list: {
      onBlurCapture: ({ target }: FocusEvent) => {
        if (target === returned.current && target.isConnected) {
          returned.current = null;
        }
      },
      onClickCapture: ({ target }: MouseEvent) => {
        row.current =
          target instanceof Element ? (target.closest('a')?.getAttribute('href') ?? null) : null;
      },
      ref: list,
    },
    page: { ref: page },
  };
};
