import type { AnyRouter } from '@tanstack/react-router';

// How often the pages read their data again.
export const REFRESH_EVERY_MS = 15_000;

// What refreshing needs from the page: whether it is hidden, a call to tell
// when that changes, and a repeating timer. The browser supplies them in the
// app; a test supplies its own.
export type RefreshHost = {
  // Calls `tick` every `everyMs` until the returned function cancels it.
  repeat: (tick: () => void, everyMs: number) => () => void;
  isHidden: () => boolean;
  // Calls `listener` whenever the page is hidden or shown; the returned function stops it.
  onVisibilityChange: (listener: () => void) => () => void;
};

// Calls `refresh` every `everyMs` while the page is visible. A hidden page
// pauses it, and showing the page refreshes at once and starts the period
// over, so a returning reader sees what `refresh` reads as it is now. A tick, or
// a showing, that finds the previous load still `isPending` is skipped, so a slow
// load is never cut off and started again. Returns a function that stops it all.
export const keepRefreshing = (
  refresh: () => void,
  host: RefreshHost,
  { everyMs = REFRESH_EVERY_MS, isPending }: { everyMs?: number; isPending: () => boolean },
): (() => void) => {
  const refreshUnlessPending = () => {
    if (!isPending()) {
      refresh();
    }
  };
  let cancel: (() => void) | undefined;
  const pause = () => {
    cancel?.();
    cancel = undefined;
  };
  const resume = () => {
    cancel ??= host.repeat(refreshUnlessPending, everyMs);
  };
  const stopListening = host.onVisibilityChange(() => {
    if (host.isHidden()) {
      pause();
    } else if (cancel === undefined) {
      refreshUnlessPending();
      resume();
    }
  });
  if (!host.isHidden()) {
    resume();
  }
  return () => {
    stopListening();
    pause();
  };
};

// Whether the router is still reading a page: loading it, or reloading a match
// in the background, which TanStack Router does with its status back at idle.
export const isLoadRunning = ({
  isLoading,
  matches,
}: {
  isLoading: boolean;
  matches: readonly { isFetching: false | string }[];
}): boolean => isLoading || matches.some((match) => match.isFetching !== false);

// A Session's data is read once it is shown, and a refresh would restart its heavy load,
// so the timed refresh leaves the Session page out, unless its last read failed.
const SESSION_ROUTE = '/systems/$name_/sessions/$harness/$source/$sessionId';

let isTimed = false;

// Whether the router is starting the timed refresh's own load, which is when it asks the
// Session route's `shouldReload`.
export const isTimedRefresh = (): boolean => isTimed;

// Reads the page on screen again, except a Session shown as it was last read. The filter
// only keeps the Session from being marked invalid, which would read it whatever its route
// says. The router still reads a page that is not marked, so the route's `shouldReload` has
// to decline.
export const refreshPage = async (router: AnyRouter): Promise<void> => {
  const load = router.invalidate({ filter: (match) => match.routeId !== SESSION_ROUTE });
  isTimed = true;
  // The refresh's own load has begun by now. The next one is somebody's navigation.
  const stopListening = router.subscribe('onBeforeLoad', () => {
    isTimed = false;
  });
  try {
    await load;
  } finally {
    stopListening();
    isTimed = false;
  }
};
