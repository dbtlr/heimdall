import type { RefObject } from 'react';

// Moves focus to whichever of `places` this width shows, once the page has it.
export const focusShown = (...places: readonly RefObject<HTMLElement | null>[]) => {
  requestAnimationFrame(() => {
    const shown =
      places.find(({ current }) => (current?.getClientRects().length ?? 0) > 0) ??
      places.find(({ current }) => current !== null);
    shown?.current?.focus({ preventScroll: true });
  });
};
