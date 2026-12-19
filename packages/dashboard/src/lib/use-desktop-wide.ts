import { useSyncExternalStore } from 'react';

import { DESKTOP_MEDIA, isDesktopWide } from './viewport.ts';

const subscribe = (onChange: () => void) => {
  const desktop = globalThis.matchMedia(DESKTOP_MEDIA);
  desktop.addEventListener('change', onChange);
  return () => {
    desktop.removeEventListener('change', onChange);
  };
};

// Whether the window is desktop-wide, following it as it is resized; undefined
// while rendering on the server and on the first client render, which must
// match it, so both layouts render there and CSS shows one. A layout the
// window no longer shows can then leave the page, so its charts never measure
// a hidden, zero-size box.
export const useDesktopWide = (): boolean | undefined =>
  useSyncExternalStore(
    subscribe,
    () => isDesktopWide() === true,
    () => undefined,
  );
