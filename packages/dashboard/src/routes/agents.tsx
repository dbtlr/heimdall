import { createFileRoute } from '@tanstack/react-router';
import type { SearchSchemaInput } from '@tanstack/react-router';
import { useEffect } from 'react';

import { AgentsCost } from '../components/agents-cost.tsx';
import { AgentsFigures, rangeName } from '../components/agents-headline.tsx';
import { AgentsRangePicker } from '../components/agents-range-picker.tsx';
import { AgentsRunning } from '../components/agents-running.tsx';
import { AgentsSessions } from '../components/agents-sessions.tsx';
import { CostByRole } from '../components/cost-by-role.tsx';
import { breakdownRows, nameOf } from '../lib/agents-breakdown.ts';
import { agentsSearch, breakdownOf, sessionsQueryOf } from '../lib/agents-search.ts';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { titled } from '../lib/page-title.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import { getAgentsOverview } from '../server/agents-overview-fn.ts';
import type { AgentsRange, SessionsQuery } from '../server/agents-overview-types.ts';

type AgentsDeps = { query: SessionsQuery; range: AgentsRange; zone: string | undefined };

export const Route = createFileRoute('/agents')({
  component: Agents,
  head: titled('Agents'),
  loader: keepReadings(({ deps: { query, range, zone } }: { deps: AgentsDeps }) =>
    zone === undefined
      ? undefined
      : getAgentsOverview({ data: { ...query, range, timeZone: zone } }),
  ),
  // The Sessions table is read with the period, in one snapshot, so a sort or
  // a page reads the page asked for rather than filtering a list in the browser.
  loaderDeps: ({ search }) => ({
    query: sessionsQueryOf(search),
    range: search.range,
    zone: search.zone,
  }),
  validateSearch: (
    search: {
      by?: unknown;
      dir?: unknown;
      page?: unknown;
      pick?: unknown;
      range?: unknown;
      sort?: unknown;
      view?: unknown;
      zone?: unknown;
    } & SearchSchemaInput,
  ) => agentsSearch(search),
});

function Agents() {
  const overview = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const timeZone = useTimeZone();
  useEffect(() => {
    if (timeZone !== undefined && search.zone !== timeZone) {
      void navigate({
        replace: true,
        resetScroll: false,
        search: (previous) => ({ ...previous, zone: timeZone }),
      });
    }
  }, [navigate, search.zone, timeZone]);
  const ready = timeZone !== undefined && overview?.timeZone === timeZone;
  const by = breakdownOf(search);
  // A pick that matches no key is ignored.
  const picked = ready
    ? breakdownRows(overview, by).find((row) => row.key === search.pick)
    : undefined;
  const order = sessionsQueryOf(search);
  const period = { range: search.range, zone: search.zone };
  const rangeText =
    overview === undefined || overview.range === 'today'
      ? 'today'
      : `in ${rangeName(overview.range)}`;
  return (
    <main className={`${contentFrame('wide')} pb-8`}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 pt-5 pb-4 sm:pt-6">
        <div>
          <h1 className="text-2xl font-semibold">Agents</h1>
          {ready && (
            <p className="text-sm text-muted-foreground">
              {overview.sessionCount} {overview.sessionCount === 1 ? 'Session' : 'Sessions'} on{' '}
              {overview.systemCount} {overview.systemCount === 1 ? 'System' : 'Systems'} {rangeText}
              {overview.running.length === 0 && ' · None running'}
            </p>
          )}
        </div>
        {/* On a phone the range picker shares the title's row and the figures wrap under both. */}
        {ready && (
          <div className="order-last w-full sm:order-none sm:w-auto">
            <AgentsFigures overview={overview} />
          </div>
        )}
        <AgentsRangePicker current={search.range} />
      </div>
      {!ready ? (
        <p className="py-5 text-muted-foreground" role="status">
          Loading requests in your time zone…
        </p>
      ) : (
        <div className="space-y-4">
          <AgentsRunning
            edges={overview.recentEdges}
            now={overview.now}
            period={period}
            running={overview.running}
            timeZone={overview.timeZone}
          />
          <AgentsCost
            by={search.by}
            overview={overview}
            pick={picked?.key}
            view={search.view ?? 'spend'}
          />
          <CostByRole
            compact
            missedTags={{ rangeText, tags: overview.missedTags }}
            periodName={overview.range === 'today' ? 'Today' : rangeName(overview.range)}
            split={overview.roleSplit}
          />
          <div>
            <AgentsSessions
              by={by}
              costLabel={
                overview.range === 'today' ? 'Cost today' : `Cost · ${rangeName(overview.range)}`
              }
              dir={order.dir}
              now={overview.now}
              period={period}
              pick={
                search.pick === undefined ? undefined : (picked?.name ?? nameOf(by, search.pick))
              }
              rangeText={rangeText}
              sessionCount={overview.sessionCount}
              sort={order.sort}
              table={overview.table}
              timeZone={overview.timeZone}
            />
            <p className="mt-3 text-sm text-muted-foreground">
              Token usage at API list prices, including subagents. Subscription charges may differ.
              Session amounts include only requests in this period; running Sessions show their
              lifetime cost above.
            </p>
          </div>
        </div>
      )}
    </main>
  );
}
