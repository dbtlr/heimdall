import { Link } from '@tanstack/react-router';

import { RUNNING_SHOWN, shownRunning, wholeDollars } from '../lib/home-agents.ts';
import { harnessName } from '../lib/lane.ts';
import { modelName } from '../lib/session-format.ts';
import { formatCost, formatSpan, formatWeekday } from '../lib/time.ts';
import { cn } from '../lib/utils.ts';
import { NO_KEY, UNKNOWN_MODEL } from '../server/agents-overview-types.ts';
import type { AgentsSession } from '../server/agents-overview-types.ts';
import type { DayCost, HomeAgents } from '../server/home-types.ts';
import { HomeCard } from './home-cards.tsx';

// A running Session is a row under a phone's width and, from 1024 px, a
// small bordered cell on a surface darker than the card.
const ROW =
  'border-t first:border-t-0 lg:rounded-lg lg:border lg:first:border-t lg:bg-background/45 lg:px-2.5';

// What is usually spent by now: whole dollars from $10, cents below.
const usualText = (usd: number) => (usd >= 10 ? wholeDollars(usd) : formatCost(usd));

// The day's cost, "At least" when a request in it has no list price.
const dayCostText = ({ pricedCostUsd, unpricedRequests }: DayCost) =>
  `${unpricedRequests > 0 ? 'at least ' : ''}${formatCost(pricedCostUsd)}`;

const barColor = (day: DayCost, today: boolean): string => {
  if (today) {
    return 'bg-select';
  }
  return day.pricedCostUsd === 0 ? 'bg-border' : 'bg-plot';
};

// A bar per day, each as tall as its cost beside the costliest, today in the
// selection color and the days before it in the plot color. A day that spent
// nothing keeps a hairline, today's still in the selection color, so the week
// reads as seven days.
function DayBars({ days, timeZone }: { days: readonly DayCost[]; timeZone: string }) {
  const most = Math.max(0, ...days.map(({ pricedCostUsd }) => pricedCostUsd));
  const label = days
    .map(
      (day, index) =>
        `${index === days.length - 1 ? 'today' : formatWeekday(day.start, timeZone)} ${dayCostText(day)}`,
    )
    .join(', ');
  return (
    <div className="w-[44%] max-w-48 flex-none">
      <div
        aria-label={`Cost per day over the last 7 days: ${label}`}
        className="flex h-[46px] items-end gap-[3px]"
        role="img"
      >
        {days.map((day, index) => {
          const today = index === days.length - 1;
          const height = most === 0 ? 0 : (day.pricedCostUsd / most) * 100;
          return (
            <span
              className={cn('min-h-px flex-1 rounded-t-[2px]', barColor(day, today))}
              key={day.start}
              style={{ height: `${String(height)}%` }}
              title={`${today ? 'Today' : formatWeekday(day.start, timeZone)}: ${dayCostText(day)}`}
            />
          );
        })}
      </div>
      <p className="mt-1 text-right text-xs text-muted-foreground">last 7 days</p>
    </div>
  );
}

// Today's list-price cost, large, marked "At least" when a request has no
// list price, and what is usually spent by now when enough days show it.
function TodayCost({ agents }: { agents: HomeAgents }) {
  const { today, usualByNow } = agents;
  return (
    <div className="min-w-0">
      <p className="flex flex-wrap items-center gap-x-2">
        {today.unpricedRequests > 0 && (
          <span className="rounded-md bg-secondary px-1.5 text-xs font-semibold text-muted-foreground">
            At least
          </span>
        )}
        <span className="text-[28px] leading-tight font-semibold tracking-[-0.01em] tabular-nums">
          {formatCost(today.pricedCostUsd)}
        </span>
      </p>
      <p className="text-[13px] text-muted-foreground">
        today
        {usualByNow !== undefined && (
          <span className="block sm:inline">
            <span className="hidden sm:inline"> · </span>usually {usualText(usualByNow)} by now
          </span>
        )}
      </p>
    </div>
  );
}

const modelText = (model: string | undefined): string | undefined => {
  if (model === undefined) {
    return undefined;
  }
  return model === NO_KEY ? UNKNOWN_MODEL : modelName(model);
};

// One running Session, linking to its page: a live mark, its project and
// branch, its cost so far, and under them its System, Harness, the model it
// asks most, and how long since it started. `phoneOnlyHidden` hides it below
// 1024 px, where the card lists only the first few.
function RunningRow({
  now,
  phoneOnlyHidden,
  session,
}: {
  now: number;
  phoneOnlyHidden: boolean;
  session: AgentsSession;
}) {
  const facts = [
    session.system,
    harnessName(session.harness),
    modelText(session.topModel),
    formatSpan(Math.max(0, now - session.firstRequestAt)),
  ].filter((fact) => fact !== undefined);
  return (
    <li className={cn(ROW, phoneOnlyHidden && 'max-lg:hidden')}>
      <Link
        className="block py-2 hover:underline lg:py-1.5"
        params={{
          harness: session.harness,
          name: session.system,
          sessionId: session.sessionId,
          source: session.source,
        }}
        to="/systems/$name/sessions/$harness/$source/$sessionId"
      >
        <span className="flex min-w-0 items-baseline justify-between gap-3">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span
              aria-label="Running"
              className="size-2 flex-none self-center rounded-full bg-status-good"
              role="img"
            />
            <span className="min-w-0 truncate text-[14px] font-semibold">
              {session.project ??
                `${harnessName(session.harness)} Session ${session.sessionId.slice(0, 8)}`}
              {session.branch !== undefined && (
                <span className="text-[13px] font-normal text-muted-foreground">
                  {' '}
                  {session.branch}
                </span>
              )}
            </span>
          </span>
          <span className="flex-none text-[14px] tabular-nums">
            {session.unpricedRequests > 0 && (
              <span className="text-xs text-muted-foreground">at least </span>
            )}
            {formatCost(session.pricedCostUsd)}
          </span>
        </span>
        <span className="mt-0.5 block truncate text-[12.5px] text-muted-foreground">
          {facts.join(' · ')}
        </span>
      </Link>
    </li>
  );
}

// The running Sessions, the latest request first. Every Session is rendered:
// a phone lists the first RUNNING_SHOWN as rows, with "+N more" after them,
// and from 1024 px all of them fill an auto-fill grid of cells and the link is
// hidden. With none running, it says when the latest Session's last request
// was.
function Running({ agents, now }: { agents: HomeAgents; now: number }) {
  const { shown } = shownRunning(agents.running, Number.POSITIVE_INFINITY);
  const more = Math.max(0, shown.length - RUNNING_SHOWN);
  if (shown.length === 0) {
    return (
      <p className="mt-3 border-t pt-2.5 text-[13px] text-muted-foreground lg:mt-0 lg:border-t-0 lg:pt-2">
        No Session is running.
        {agents.latestRequestAt !== undefined && (
          // Its own line on a phone: run together, the sentence sits where
          // Inter and its fallback break it differently, and Home shifts as
          // Inter loads.
          <span className="block lg:inline">
            <span className="hidden lg:inline"> </span>The latest ended{' '}
            {formatSpan(Math.max(0, now - agents.latestRequestAt))} ago.
          </span>
        )}
      </p>
    );
  }
  return (
    <>
      <ul
        aria-label="Sessions running now"
        className="mt-2.5 lg:mt-0 lg:grid lg:grid-cols-[repeat(auto-fill,minmax(270px,1fr))] lg:gap-2"
      >
        {shown.map((session, index) => (
          <RunningRow
            key={JSON.stringify([
              session.system,
              session.harness,
              session.source,
              session.sessionId,
            ])}
            now={now}
            phoneOnlyHidden={index >= RUNNING_SHOWN}
            session={session}
          />
        ))}
      </ul>
      {more > 0 && (
        <Link
          className="mt-1 inline-block text-[13px] text-link hover:underline lg:hidden"
          to="/agents"
        >
          +{more} more
        </Link>
      )}
    </>
  );
}

// Home's Agents card: today's list-price cost against what is usually spent
// by now, the last 7 days' cost, and the Sessions running now: stacked below
// 1024 px, and from there in two columns, the cost and bars at 300 px on the
// left and the Sessions filling the rest. It waits for the viewer's time zone,
// which its days are counted in, and says so when no Session was ever
// recorded.
export function AgentsCard({ agents, now }: { agents: HomeAgents | undefined; now: number }) {
  let body;
  if (agents === undefined) {
    body = (
      <p className="text-[13px] text-muted-foreground" role="status">
        Loading agent work in your time zone…
      </p>
    );
  } else if (agents.running.length === 0 && agents.latestRequestAt === undefined) {
    body = <p className="text-[13px] text-muted-foreground">No agent Session has been recorded.</p>;
  } else {
    body = (
      <div className="lg:grid lg:grid-cols-[300px_minmax(0,1fr)] lg:items-start lg:gap-6">
        <div className="flex items-start justify-between gap-4">
          <TodayCost agents={agents} />
          <DayBars days={agents.days} timeZone={agents.timeZone} />
        </div>
        <div className="min-w-0">
          <Running agents={agents} now={now} />
        </div>
      </div>
    );
  }
  return (
    <HomeCard
      id="home-agents"
      link={
        <Link className="text-xs text-link hover:underline" to="/agents">
          Spend and Sessions →
        </Link>
      }
      title="Agents"
    >
      {body}
    </HomeCard>
  );
}
