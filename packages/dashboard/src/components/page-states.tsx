import { useMatches, useRouter } from '@tanstack/react-router';
import type { ErrorComponentProps } from '@tanstack/react-router';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';

import { focusPage, focusReplacement } from '../lib/arrival-focus.ts';
import { GUIDE } from '../lib/guides.ts';
import { refreshFailures } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { whenAt } from '../lib/phrase.ts';
import { PhraseText } from './date-time.tsx';
import { KeeperScene, SceneGuide, SceneLink, SceneRetry } from './keeper-scene.tsx';

// Reads every page again, as a refresh does, and says so while it runs.
const useRetry = () => {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    setBusy(true);
    try {
      await router.invalidate();
    } finally {
      setBusy(false);
    }
  };
  return { busy, retry };
};

// The plain line above a page whose latest refresh failed: what failed, when
// the oldest readings below it were read, and a way to read them again. Nothing while
// the page's refreshes succeed, or while a page shows its load failure
// instead. The page itself keeps its readings; see keepReadings.
export function RefreshNotice() {
  const failures = useSyncExternalStore(
    refreshFailures.subscribe,
    refreshFailures.snapshot,
    refreshFailures.snapshot,
  );
  // The oldest readings on screen: the layout can have read since the page, also when
  // the layout's read is the one that failed, since a completed Session stays fixed.
  const updatedAt = useMatches({
    select: (matches) => {
      const shown = matches.filter(
        ({ loaderData, status }) => status === 'success' && loaderData !== undefined,
      );
      return shown.some(({ id }) => failures.has(id))
        ? Math.min(...shown.map((match) => (failures.get(match.id) ?? match).updatedAt))
        : Infinity;
    },
  });
  if (updatedAt === Infinity) {
    return null;
  }
  return <RefreshLine updatedAt={updatedAt} />;
}

// The line itself. When a refresh that succeeds takes it away with focus on
// its Retry, focus moves to the page rather than falling to the document.
function RefreshLine({ updatedAt }: { updatedAt: number }) {
  const { busy, retry } = useRetry();
  const line = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const shown = line.current;
    return () => {
      if (shown?.contains(document.activeElement) === true) {
        focusPage();
      }
    };
  }, []);
  return (
    <div className={contentFrame('wide')} ref={line}>
      <div
        className="flex min-h-13 items-center justify-between gap-3 border-b py-1 text-sm"
        role="status"
      >
        <p>
          Couldn’t refresh this page
          <span className="block text-xs text-muted-foreground">
            <PhraseText phrase={['Last updated at ', whenAt(updatedAt, Date.now())]} />
          </span>
        </p>
        <SceneRetry busy={busy} onRetry={retry}>
          Retry
        </SceneRetry>
      </div>
    </div>
  );
}

// Every route's error: the keeper mending the bridge in place of the page,
// inside the layout, so its navigation and refresh stay up and the next
// refresh that succeeds replaces it. A page already on screen keeps its
// readings through a failed refresh instead; see keepReadings. The error's
// own words sit behind a disclosure.
export function RouteError({ error }: ErrorComponentProps) {
  const { busy, retry } = useRetry();
  const scene = useRef<HTMLElement>(null);
  // Try again and a refresh replace this page, with the page itself or the failure
  // again, which the router can draw more than once. Focus that was on it moves each
  // time to the title of what replaced it, once that is in the document. This page can
  // itself replace one that had just opened from an earlier read, and takes over from it.
  useLayoutEffect(() => {
    focusReplacement();
    const shown = scene.current;
    return () => {
      if (shown?.contains(document.activeElement) === true) {
        queueMicrotask(() => {
          if (document.activeElement === document.body) {
            focusPage();
          }
        });
      }
    };
  }, []);
  const detail = error instanceof Error ? error.message : String(error);
  return (
    <main className={`${contentFrame('wide')} py-4 sm:py-6`} ref={scene}>
      <KeeperScene
        actions={
          <>
            <SceneRetry busy={busy} onRetry={retry}>
              Try again
            </SceneRetry>
            <SceneGuide href={GUIDE.dashboardRead}>Troubleshoot the dashboard</SceneGuide>
          </>
        }
        pose="repair"
        title="Couldn’t load this page"
      >
        <p>The dashboard didn’t get this page’s readings from its server. Try again in a moment.</p>
      </KeeperScene>
      {detail !== '' && (
        <details className="mt-3 max-w-[860px] text-[13px] text-muted-foreground">
          <summary className="min-h-11 cursor-pointer leading-[44px]">Error details</summary>
          <pre className="font-mono text-xs whitespace-pre-wrap">{detail}</pre>
        </details>
      )}
    </main>
  );
}

// The page for an address the dashboard has nothing at. A page that knows
// what was asked for names it in `title` and says so in `children`.
export function NotFoundPage({
  children = <p>Check the address or go back to your overview.</p>,
  title = 'Page not found',
}: {
  children?: ReactNode;
  title?: string;
}) {
  return (
    <main className={`${contentFrame('wide')} py-4 sm:py-6`}>
      <KeeperScene
        actions={<SceneLink to="/">Go to overview</SceneLink>}
        eyebrow="Error 404"
        pose="lost"
        title={title}
      >
        {children}
      </KeeperScene>
    </main>
  );
}
