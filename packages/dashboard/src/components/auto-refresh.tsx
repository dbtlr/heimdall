import { useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';

import { isLoadRunning, keepRefreshing, refreshPage } from '../lib/refresh.ts';
import type { RefreshHost } from '../lib/refresh.ts';

// The browser's visibility and timers, which every watcher of the page uses.
export const browser: RefreshHost = {
  isHidden: () => document.hidden,
  onVisibilityChange: (listener) => {
    document.addEventListener('visibilitychange', listener);
    return () => {
      document.removeEventListener('visibilitychange', listener);
    };
  },
  repeat: (tick, everyMs) => {
    const timer = setInterval(tick, everyMs);
    return () => {
      clearInterval(timer);
    };
  },
};

// Reads the page's data again every 15 seconds while the tab is visible,
// through the router, so the page keeps its place and state. A tick that finds
// the last load still running waits for the next. A completed Session keeps its last
// successful reading unless a later read failed.
export function AutoRefresh() {
  const router = useRouter();
  useEffect(
    () =>
      keepRefreshing(
        () => {
          void refreshPage(router);
        },
        browser,
        { isPending: () => isLoadRunning(router.state) },
      ),
    [router],
  );
  return null;
}
