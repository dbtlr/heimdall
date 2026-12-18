import { Link } from '@tanstack/react-router';

import { nextSort, pageButtons, pageCount, pageRange, sortSearch } from '../lib/agents-sessions.ts';
import { isRunning, RUNNING_TITLE } from '../lib/home-agents.ts';
import { harnessColor, harnessName } from '../lib/lane.ts';
import { formatCost, formatPast, formatSpan } from '../lib/time.ts';
import { cn } from '../lib/utils.ts';
import { NO_KEY } from '../server/agents-overview-types.ts';
import type {
  AgentsBreakdown,
  AgentsRange,
  AgentsSession,
  SessionSort,
  SessionsPage,
  SortDirection,
} from '../server/agents-overview-types.ts';
import { FilterPillLabel } from './patterns/filter-pill.tsx';
import { viewLink, ViewLinkLabel, ViewLinks } from './patterns/view-links.tsx';

// A Session lists a model it used; it sits in a project, on a System, or of a Harness.
const filterPreposition = (by: AgentsBreakdown) => (by === 'model' ? 'using' : 'in');

// The table's columns, each with the sorts its header offers: Model and
// Harness share one column and keep a sort each.
// Duration and Requests show from 1024 px, so a tablet keeps the amounts in view.
type Column = {
  align?: 'right';
  label: string;
  sorts: { label: string; sort: SessionSort }[];
  wide?: boolean;
};
const sortable = (label: string, sort: SessionSort, align?: 'right'): Column => ({
  ...(align === undefined ? {} : { align }),
  label,
  sorts: [{ label, sort }],
});
const WIDE_ONLY = 'hidden lg:table-cell';
const COLUMNS: Column[] = [
  sortable('Project · branch', 'project'),
  sortable('Started', 'started'),
  {
    label: 'Model · Harness',
    sorts: [
      { label: 'Model', sort: 'model' },
      { label: 'Harness', sort: 'harness' },
    ],
  },
  sortable('System', 'system'),
  { label: 'Last request', sorts: [] },
  { ...sortable('Duration', 'duration', 'right'), wide: true },
  { ...sortable('Requests', 'requests', 'right'), wide: true },
  sortable('Cost', 'cost', 'right'),
];

// The heading's sort switch: the two orders the page leads with. Both keep
// running Sessions first.
const HEADING_SORTS: { dir: SortDirection; label: string; sort: SessionSort }[] = [
  { dir: 'desc', label: 'Latest start', sort: 'started' },
  { dir: 'desc', label: 'Cost', sort: 'cost' },
];

export const sessionKey = (session: AgentsSession) =>
  JSON.stringify([session.system, session.harness, session.source, session.sessionId]);

const titleOf = (session: AgentsSession) =>
  session.project ?? `${harnessName(session.harness)} Session ${session.sessionId.slice(0, 8)}`;

export const sessionParams = (
  session: Pick<AgentsSession, 'harness' | 'sessionId' | 'source' | 'system'>,
) => ({
  harness: session.harness,
  name: session.system,
  sessionId: session.sessionId,
  source: session.source,
});

export const SESSION_ROUTE = '/systems/$name/sessions/$harness/$source/$sessionId' as const;

// The period a page's Session amounts cover, which its links to a Session
// carry, so the Session page states its share of it beside its lifetime.
export type PeriodLink = { range: AgentsRange; zone: string | undefined };

// A link to a Session's page from a list of a period's amounts.
export const sessionLink = (
  session: Pick<AgentsSession, 'harness' | 'sessionId' | 'source' | 'system'>,
  period: PeriodLink,
) => ({ params: sessionParams(session), search: period, to: SESSION_ROUTE });

// What a row or card needs: its Session, the time the page was read, and the
// viewer's zone, which the page knows before it shows the table.
export type RowProps = { now: number; session: AgentsSession; timeZone: string };
type LinkedRowProps = RowProps & { period: PeriodLink };

function ProjectBranch({ session }: { session: AgentsSession }) {
  return (
    <>
      <b className="font-semibold">{titleOf(session)}</b>
      {session.branch !== undefined && (
        <span className="font-normal text-muted-foreground"> {session.branch}</span>
      )}
    </>
  );
}

// When the Session's first request was, dated once it is older than
// yesterday, since a Session in a 30-day range can be weeks old.
export function Started({ now, session, timeZone }: RowProps) {
  return (
    <time className="tabular-nums" dateTime={new Date(session.firstRequestAt).toISOString()}>
      {formatPast(session.firstRequestAt, now, timeZone)}
    </time>
  );
}

export function RunningTag({ className }: { className?: string }) {
  return (
    <span className={cn('text-status-good', className)} title={RUNNING_TITLE}>
      Running
    </span>
  );
}

// A Session's amount in a list: "At least" the priced subtotal, with the
// count left unpriced, while some requests had no list price, and "No list
// price" when none had one, as every list-price amount reads.
export function CostText({ session }: { session: AgentsSession }) {
  if (session.requests > 0 && session.unpricedRequests >= session.requests) {
    return <span className="font-normal text-muted-foreground">No list price</span>;
  }
  return (
    <>
      {session.unpricedRequests > 0 && (
        <span className="block text-xs font-normal text-muted-foreground">At least </span>
      )}
      {formatCost(session.pricedCostUsd)}
      {session.unpricedRequests > 0 && (
        <span className="block text-xs font-normal text-muted-foreground">
          {session.unpricedRequests} unpriced{' '}
          {session.unpricedRequests === 1 ? 'request' : 'requests'}
        </span>
      )}
    </>
  );
}

const ARIA_SORT = { asc: 'ascending', desc: 'descending' } as const;

function SortLink({
  current,
  label,
  sort,
}: {
  current: { dir: SortDirection; sort: SessionSort };
  label: string;
  sort: SessionSort;
}) {
  const active = current.sort === sort;
  return (
    <Link
      className={cn(
        'inline-flex min-h-11 items-center gap-1 whitespace-nowrap hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        active && 'text-select',
      )}
      resetScroll={false}
      search={(previous) => ({
        ...previous,
        ...sortSearch(nextSort(current, sort)),
        page: undefined,
      })}
      to="."
    >
      {label}
      {active && <span aria-hidden="true">{current.dir === 'asc' ? '▲' : '▼'}</span>}
    </Link>
  );
}

function SortHeader({
  column,
  costLabel,
  current,
}: {
  column: Column;
  costLabel: string;
  current: { dir: SortDirection; sort: SessionSort };
}) {
  const active = column.sorts.find(({ sort }) => sort === current.sort);
  const label = (text: string) => (text === 'Cost' ? costLabel : text);
  return (
    <th
      aria-sort={active === undefined ? undefined : ARIA_SORT[current.dir]}
      className={cn(
        'px-2 font-medium',
        column.align === 'right' ? 'text-right' : 'text-left',
        column.wide === true && WIDE_ONLY,
      )}
      scope="col"
    >
      {column.sorts.length === 0 ? (
        <span className="inline-flex min-h-11 items-center whitespace-nowrap">{column.label}</span>
      ) : (
        column.sorts.map(({ label: text, sort }, index) => (
          <span key={sort}>
            {index > 0 && <span aria-hidden="true"> · </span>}
            <SortLink current={current} label={label(text)} sort={sort} />
          </span>
        ))
      )}
    </th>
  );
}

// When the Session's latest request was, with Running under it while that was
// in the last five minutes.
function LastRequest({ now, session, timeZone }: RowProps) {
  return (
    <>
      <time className="tabular-nums" dateTime={new Date(session.lastRequestAt).toISOString()}>
        {formatPast(session.lastRequestAt, now, timeZone)}
      </time>
      {isRunning(session.lastRequestAt, now) && <RunningTag className="block text-xs" />}
    </>
  );
}

function ModelName({ session }: { session: AgentsSession }) {
  return session.topModel === undefined || session.topModel === NO_KEY ? (
    <span className="text-muted-foreground">unknown model</span>
  ) : (
    <>{session.topModel}</>
  );
}

function SessionRow({ now, period, session, timeZone }: LinkedRowProps) {
  return (
    <tr className="relative border-b border-border/60 hover:bg-card focus-within:bg-card">
      <td className="max-w-72 px-2 py-3 align-top break-words">
        <Link
          className="after:absolute after:inset-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          {...sessionLink(session, period)}
        >
          <ProjectBranch session={session} />
        </Link>
      </td>
      <td className="px-2 py-3 align-top whitespace-nowrap tabular-nums">
        <Started now={now} session={session} timeZone={timeZone} />
      </td>
      <td className="max-w-56 px-2 py-3 align-top">
        <span className="block font-mono text-sm wrap-anywhere">
          <ModelName session={session} />
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span
            aria-hidden="true"
            className="size-2 shrink-0 rounded-full"
            style={{ background: harnessColor(session.harness) }}
          />
          {harnessName(session.harness)}
        </span>
      </td>
      <td className="px-2 py-3 align-top break-words text-muted-foreground">{session.system}</td>
      <td className="px-2 py-3 align-top whitespace-nowrap">
        <LastRequest now={now} session={session} timeZone={timeZone} />
      </td>
      <td
        className={cn('px-2 py-3 text-right align-top whitespace-nowrap tabular-nums', WIDE_ONLY)}
      >
        {formatSpan(session.lastRequestAt - session.firstRequestAt)}
      </td>
      <td className={cn('px-2 py-3 text-right align-top tabular-nums', WIDE_ONLY)}>
        {session.requests}
      </td>
      <td className="px-2 py-3 text-right align-top font-semibold whitespace-nowrap tabular-nums">
        <CostText session={session} />
      </td>
    </tr>
  );
}

function SessionCard({ now, period, session, timeZone }: LinkedRowProps) {
  return (
    <li className="relative flex gap-3 border-b border-border/60 py-3 last:border-b-0">
      <span
        aria-hidden="true"
        className={cn(
          'mt-1.5 size-2.5 shrink-0 rounded-full',
          isRunning(session.lastRequestAt, now) && 'ring-2 ring-offset-2 ring-offset-card',
        )}
        style={{ background: harnessColor(session.harness) }}
      />
      <div className="min-w-0 flex-1">
        <Link
          className="block break-words after:absolute after:inset-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          {...sessionLink(session, period)}
        >
          <ProjectBranch session={session} />
        </Link>
        <p className="mt-0.5 text-sm break-words text-muted-foreground">
          {harnessName(session.harness)} · {session.system} · <ModelName session={session} />
        </p>
        <p className="text-sm break-words text-muted-foreground">
          Started <Started now={now} session={session} timeZone={timeZone} /> · Last request{' '}
          {formatPast(session.lastRequestAt, now, timeZone)}
          {isRunning(session.lastRequestAt, now) && (
            <>
              {' · '}
              <RunningTag />
            </>
          )}
        </p>
      </div>
      <p className="shrink-0 font-semibold tabular-nums">
        <CostText session={session} />
      </p>
    </li>
  );
}

function HeadingSortSwitch({ current }: { current: { dir: SortDirection; sort: SessionSort } }) {
  return (
    <ViewLinks label="Sort Sessions">
      {HEADING_SORTS.map((option) => (
        <Link
          {...viewLink(option.sort === current.sort && option.dir === current.dir)}
          key={option.label}
          resetScroll={false}
          search={(previous) => ({ ...previous, ...sortSearch(option), page: undefined })}
          to="."
        >
          <ViewLinkLabel>{option.label}</ViewLinkLabel>
        </Link>
      ))}
    </ViewLinks>
  );
}

const PAGE_LINK =
  'flex min-h-11 min-w-9 items-center justify-center rounded-md px-2 text-sm tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

function PageLink({ label, page, current }: { current?: boolean; label: string; page: number }) {
  return (
    <Link
      aria-current={current === true ? 'page' : undefined}
      className={cn(
        PAGE_LINK,
        current === true ? 'border border-select bg-select/15 font-semibold' : 'hover:bg-accent',
      )}
      resetScroll={false}
      search={(previous) => ({ ...previous, page: page === 1 ? undefined : page })}
      to="."
    >
      {label}
    </Link>
  );
}

// Prev or Next: a link to the neighbouring page, or, at the first or last
// page, the same label muted and disabled, so the pager never shifts.
function PageStep({ label, page }: { label: string; page: number | undefined }) {
  return page === undefined ? (
    <span aria-disabled="true" className={cn(PAGE_LINK, 'text-muted-foreground/60')}>
      {label}
    </span>
  ) : (
    <PageLink label={label} page={page} />
  );
}

function Pager({ rangeText, table }: { rangeText: string; table: SessionsPage }) {
  const pages = pageCount(table.total);
  const { first, last } = pageRange(table.page, table.sessions.length);
  const previous = table.page > 1 ? table.page - 1 : undefined;
  const next = table.page < pages ? table.page + 1 : undefined;
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <p className="text-sm text-muted-foreground tabular-nums">
        {first}–{last} of {table.total} {table.total === 1 ? 'Session' : 'Sessions'} {rangeText}
      </p>
      {pages > 1 && (
        <>
          <nav aria-label="Pages" className="hidden items-center gap-0.5 sm:flex">
            <PageStep label="‹ Prev" page={previous} />
            {pageButtons(table.page, pages).map((button, index) =>
              button === 'gap' ? (
                // oxlint-disable-next-line react/no-array-index-key -- a gap has no number of its own.
                <span
                  aria-hidden="true"
                  className="px-1 text-muted-foreground"
                  key={`gap-${index}`}
                >
                  …
                </span>
              ) : (
                <PageLink
                  current={button === table.page}
                  key={button}
                  label={String(button)}
                  page={button}
                />
              ),
            )}
            <PageStep label="Next ›" page={next} />
          </nav>
          <nav aria-label="Pages" className="flex items-center gap-2 sm:hidden">
            <PageStep label="‹ Prev" page={previous} />
            <PageStep label="Next ›" page={next} />
          </nav>
        </>
      )}
    </div>
  );
}

const DIMENSION_LABELS: Record<AgentsBreakdown, string> = {
  harness: 'Harness',
  model: 'Model',
  project: 'Project',
  system: 'System',
};

// The Sessions of the period in a table, sortable by each column, and as
// cards on a phone, running Sessions first in every order. `pick` names the
// breakdown row, of dimension `by`, the list is filtered to, if any; the
// heading then counts the matches of all `sessionCount`. `rangeText`
// finishes "of 96 Sessions …" and `costLabel` heads the period's amounts.
// Times are written in `timeZone`, the viewer's.
export function AgentsSessions({
  by,
  costLabel,
  dir,
  now,
  period,
  pick,
  rangeText,
  sessionCount,
  sort,
  table,
  timeZone,
}: {
  by: AgentsBreakdown;
  costLabel: string;
  dir: SortDirection;
  now: number;
  period: PeriodLink;
  pick?: string | undefined;
  rangeText: string;
  sessionCount: number;
  sort: SessionSort;
  table: SessionsPage;
  timeZone: string;
}) {
  const preposition = filterPreposition(by);
  const current = { dir, sort };
  return (
    <section
      aria-labelledby="agents-sessions-heading"
      className="card-surface rounded-xl border px-3 py-4 sm:px-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <h2 className="text-base font-semibold" id="agents-sessions-heading">
          Sessions{' '}
          <span className="text-sm font-normal text-muted-foreground tabular-nums">
            {table.total}
            {pick === undefined ? '' : ` of ${String(sessionCount)}`} · {table.running} running
          </span>
        </h2>
        <HeadingSortSwitch current={current} />
      </div>
      {pick !== undefined && (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">{DIMENSION_LABELS[by]}</span>
          <Link
            aria-label={`Show all Sessions, not only those ${preposition} ${pick}`}
            className="group flex min-h-11 max-w-full items-center"
            resetScroll={false}
            search={(previous) => ({ ...previous, page: undefined, pick: undefined })}
            to="."
          >
            <FilterPillLabel>{pick}</FilterPillLabel>
          </Link>
        </p>
      )}
      <p className="text-[13px] text-muted-foreground">
        Running means a request in the last 5 minutes. Running Sessions appear first.
        {by === 'model' && pick !== undefined && ' Session costs include all models.'}
      </p>
      {table.sessions.length === 0 ? (
        <p className="mt-3 rounded-xl border px-4 py-5 text-muted-foreground">
          {pick === undefined
            ? 'No requests in this period.'
            : `No Sessions ${preposition} ${pick} in this period.`}
        </p>
      ) : (
        <>
          <div className="mt-2 hidden overflow-x-auto sm:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b text-xs text-muted-foreground">
                  {COLUMNS.map((column) => (
                    <SortHeader
                      column={column}
                      costLabel={costLabel}
                      current={current}
                      key={column.label}
                    />
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.sessions.map((session) => (
                  <SessionRow
                    key={sessionKey(session)}
                    now={now}
                    period={period}
                    session={session}
                    timeZone={timeZone}
                  />
                ))}
              </tbody>
            </table>
          </div>
          <ul className="mt-2 sm:hidden">
            {table.sessions.map((session) => (
              <SessionCard
                key={sessionKey(session)}
                now={now}
                period={period}
                session={session}
                timeZone={timeZone}
              />
            ))}
          </ul>
          <Pager rangeText={rangeText} table={table} />
        </>
      )}
    </section>
  );
}
