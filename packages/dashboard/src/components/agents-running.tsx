import { Link } from '@tanstack/react-router';

import { recentMost, recentWords } from '../lib/agents-running.ts';
import { costWords } from '../lib/fleet-board.ts';
import { RUNNING_TITLE } from '../lib/home-agents.ts';
import { harnessColor, harnessName } from '../lib/lane.ts';
import { formatClock, formatPast } from '../lib/time.ts';
import { cn } from '../lib/utils.ts';
import { NO_KEY } from '../server/agents-overview-types.ts';
import type { RunningSession } from '../server/agents-overview-types.ts';
import { sessionKey, sessionLink } from './agents-sessions.tsx';
import type { PeriodLink } from './agents-sessions.tsx';

// A Session's twelve bins: a bar per bin as tall as its requests on the scale
// every strip shares, on a fine floor that marks a counted bin, so a bin with
// no requests reads as zero. A bin before the Session began has neither.
function RecentBars({
  color,
  edges,
  most,
  session,
  timeZone,
}: {
  color: string;
  edges: readonly number[];
  most: number;
  session: RunningSession;
  timeZone: string;
}) {
  return (
    <span
      aria-label={recentWords(session.recentRequests, edges, timeZone)}
      className="col-start-2 row-span-2 row-start-1 flex h-8 items-end gap-0.5 self-center sm:my-2"
      role="img"
    >
      {session.recentRequests.map((requests, index) => (
        <span
          className={cn(
            'flex h-full min-w-0 flex-1 flex-col justify-end',
            requests !== null && 'border-b border-border',
          )}
          key={edges[index]}
        >
          {requests !== null && requests > 0 && (
            <span
              className="block w-full rounded-t-[2px]"
              style={{ background: color, height: `${String((requests / most) * 100)}%` }}
            />
          )}
        </span>
      ))}
    </span>
  );
}

/**
 * The Sessions with a request in the last five minutes, each with what it has
 * cost over its whole life and its requests per five minutes over the last
 * hour. Shown only while a Session runs, at midnight too, since running reads
 * the last five minutes whatever the period.
 */
export function AgentsRunning({
  edges,
  now,
  period,
  running,
  timeZone,
}: {
  edges: readonly number[];
  now: number;
  period: PeriodLink;
  running: readonly RunningSession[];
  timeZone: string;
}) {
  if (running.length === 0) {
    return null;
  }
  const most = recentMost(running);
  return (
    <section
      aria-labelledby="agents-running-heading"
      className="card-surface rounded-xl border p-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h2
          className="text-base font-semibold text-status-good-text"
          id="agents-running-heading"
          title={RUNNING_TITLE}
        >
          {running.length} running {running.length === 1 ? 'Session' : 'Sessions'}
        </h2>
        <p className="text-[13px] text-muted-foreground">
          Lifetime cost · 0–{most} requests per 5 min · {formatClock(edges[0] ?? now, timeZone)} to
          now
        </p>
      </div>
      <ul className="mt-2 grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        {running.map((session) => {
          const color = harnessColor(session.harness);
          return (
            // On a phone the bars sit beside the name and Harness, so the
            // strip stays short with several Sessions running.
            <li
              className="relative grid min-w-0 grid-cols-[minmax(0,1fr)_34%] gap-x-3 border-t border-border/60 pt-2 sm:block sm:border-t-0 sm:pt-0"
              key={sessionKey(session)}
            >
              <div className="flex items-baseline justify-between gap-3">
                <Link
                  className="min-w-0 font-semibold wrap-anywhere after:absolute after:inset-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  {...sessionLink(session, period)}
                >
                  {session.project ?? `${harnessName(session.harness)} Session`}
                </Link>
                <span className="shrink-0 tabular-nums">{costWords(session)}</span>
              </div>
              <RecentBars
                color={color}
                edges={edges}
                most={most}
                session={session}
                timeZone={timeZone}
              />
              <p className="flex items-center gap-1.5 text-sm">
                <span
                  aria-hidden="true"
                  className="size-2.5 shrink-0 rounded-[3px]"
                  style={{ background: color }}
                />
                {harnessName(session.harness)}
              </p>
              <p className="col-span-2 text-[13px] wrap-anywhere text-muted-foreground">
                {session.system}
                {session.topModel !== undefined && session.topModel !== NO_KEY
                  ? ` · ${session.topModel}`
                  : ''}{' '}
                · Last request{' '}
                <time dateTime={new Date(session.lastRequestAt).toISOString()}>
                  {formatPast(session.lastRequestAt, now, timeZone)}
                </time>
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
