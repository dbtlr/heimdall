import { createFileRoute, stripSearchParams } from '@tanstack/react-router';
import type { SearchSchemaInput } from '@tanstack/react-router';
import { useEffect, useMemo } from 'react';

import { NotFoundPage } from '../components/page-states.tsx';
import { SessionCost } from '../components/session-cost.tsx';
import { SessionHeader } from '../components/session-header.tsx';
import { SessionLaunchCard } from '../components/session-launch.tsx';
import { SessionTabs } from '../components/session-tabs.tsx';
import { SessionTimeline } from '../components/session-timeline.tsx';
import { SessionTrace } from '../components/session-trace.tsx';
import { isShownAsRead, keepReadings } from '../lib/kept-readings.ts';
import { showsLaunch } from '../lib/launch-tree.ts';
import { contentFrame } from '../lib/layout.ts';
import { pageHead } from '../lib/page-title.ts';
import type { TitledMatch } from '../lib/page-title.ts';
import { isTimedRefresh } from '../lib/refresh.ts';
import { sessionSearch } from '../lib/session-search.ts';
import type { SessionSearch } from '../lib/session-search.ts';
import { agentLanes, sessionTitle } from '../lib/session.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import type { AgentsRange } from '../server/agents-overview-types.ts';
import { getSessionView } from '../server/session-view-fn.ts';
import type { SessionView } from '../server/session-view-types.ts';

type SessionDeps = { range: AgentsRange | undefined; zone: string | undefined };

export const Route = createFileRoute('/systems/$name_/sessions/$harness/$source/$sessionId')({
  component: SessionPage,
  head: ({
    loaderData,
    match,
  }: {
    loaderData?: { view: SessionView } | undefined;
    match: TitledMatch;
  }) => pageHead(match, loaderData && sessionTitle(loaderData.view), 'Session not found'),
  loader: keepReadings(
    async ({
      deps,
      params,
    }: {
      deps: SessionDeps;
      params: { harness: string; name: string; sessionId: string; source: string };
    }) => ({
      now: Date.now(),
      view: await getSessionView({
        data: {
          harness: params.harness,
          range: deps.range,
          sessionId: params.sessionId,
          source: params.source,
          system: params.name,
          timeZone: deps.zone,
        },
      }),
    }),
  ),
  // Only the period reads anew; a tab, a selection or a filter does not.
  loaderDeps: ({ search }) => ({ range: search.range, zone: search.zone }),
  notFoundComponent: () => (
    <NotFoundPage title="Session not found">
      <p>The Hub holds no such Session. Check the address or go back to your overview.</p>
    </NotFoundPage>
  ),
  // The defaults stay out of the URL, so a plain link opens the Timeline.
  search: { middlewares: [stripSearchParams({ filter: 'everything', tab: 'timeline' })] },
  // The timed refresh leaves an open Session as it was read, unless its readings are
  // kept from a failed read: then it reads them again, so the refresh line can go.
  // For any other load the router decides, so opening the Session again reads it.
  shouldReload: (call) => (isTimedRefresh() && isShownAsRead(call) ? false : undefined),
  validateSearch: (search: Partial<SessionSearch> & SearchSchemaInput) => sessionSearch(search),
});

function SessionPage() {
  const { now, view } = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const lanes = useMemo(() => agentLanes(view), [view]);
  const zone = useTimeZone();
  // A period is dated in the viewer's zone, which a link may not have known.
  useEffect(() => {
    if (search.range !== undefined && zone !== undefined && search.zone !== zone) {
      void navigate({
        replace: true,
        resetScroll: false,
        search: (previous: SessionSearch) => ({ ...previous, zone }),
      });
    }
  }, [navigate, search.range, search.zone, zone]);
  // Moves within the page: the tab, selection, and Trace narrowing, kept in
  // the URL so a link or reload opens the same view.
  const go = (next: Partial<SessionSearch>) => {
    void navigate({
      replace: next.tab === undefined,
      resetScroll: next.tab !== undefined,
      search: (previous: SessionSearch) => ({ ...previous, ...next }),
    });
  };
  return (
    <>
      <main className={`${contentFrame('wide')} pb-8`}>
        <SessionHeader lanes={lanes} now={now} search={search} view={view} />
        {showsLaunch(view.launch) && (
          <SessionLaunchCard launch={view.launch} now={now} totals={view.totals} />
        )}
        <SessionTabs current={search.tab} />
        {search.tab === 'timeline' && (
          <SessionTimeline go={go} lanes={lanes} search={search} view={view} />
        )}
        {search.tab === 'cost' && <SessionCost go={go} lanes={lanes} search={search} view={view} />}
        {search.tab === 'trace' && (
          <SessionTrace go={go} lanes={lanes} search={search} view={view} />
        )}
      </main>
    </>
  );
}
