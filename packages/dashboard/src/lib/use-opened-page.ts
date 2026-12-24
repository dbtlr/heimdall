import { useEffect, useRef } from 'react';
import type { MouseEvent } from 'react';

const isShown = (element: Element | null) => element?.checkVisibility() === true;

// Keeps the focus where a list gives way to the page of one row, as it does on a phone:
// opening a row focuses the page's title, and going back focuses the row's link. While
// both show, as from 1024 px, the focus stays where it is, and so does one that has
// moved to something else on screen, such as a dialog. `list` and `page` are the props of
// what holds each.
export const useOpenedPage = (isOpen: boolean) => {
  const list = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLElement>(null);
  const wasOpen = useRef(isOpen);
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
    const next = isOpen
      ? page.current?.querySelector<HTMLElement>('h2[tabindex="-1"]')
      : row.current;
    next?.focus({ preventScroll: true });
  }, [isOpen]);
  return {
    list: {
      onClickCapture: ({ target }: MouseEvent) => {
        row.current = target instanceof Element ? target.closest('a') : null;
      },
      ref: list,
    },
    page: { ref: page },
  };
};
