import { Link } from '@tanstack/react-router';
import { BellOff, Moon } from 'lucide-react';
import type { ReactNode } from 'react';

import { forecastWords } from '../lib/disk-forecast.ts';
import type { CellPart } from '../lib/fleet-board.ts';
import {
  costWords,
  exceptionView,
  fleetCounts,
  jobsCell,
  rowStatus,
  servicesCell,
} from '../lib/fleet-board.ts';
import { deliveryFailingShown } from '../lib/fleet.ts';
import { wholeDollars } from '../lib/home-agents.ts';
import { jobRunsLink } from '../lib/job-runs.ts';
import { clockAt, whenAt } from '../lib/phrase.ts';
import type { Phrase } from '../lib/phrase.ts';
import { formatSpanShort, silenceLeft } from '../lib/time.ts';
import { emptyFleet } from '../lib/unpaired.ts';
import { cn } from '../lib/utils.ts';
import { NO_PROJECT } from '../server/agents-overview-types.ts';
import type {
  DiskOutlook,
  FleetAgents,
  FleetBoard,
  FleetJob,
  FleetSystemRow,
  FleetView,
} from '../server/fleet-board-types.ts';
import { BOARD_HISTORY_MS } from '../server/fleet-board-types.ts';
import type { JobState } from '../server/home-types.ts';
import type { Pin } from './activity-list.tsx';
import { ConditionGlyph } from './condition-glyph.tsx';
import { PhraseText } from './date-time.tsx';
import { EmptyFleetScene } from './fleet-scenes.tsx';
import { CpuSparkline, Meter } from './fleet-tiles.tsx';
import { FleetTrends, TrendsLegend } from './fleet-trends.tsx';
import { HomeCard } from './home-cards.tsx';
import { StatusLabel, statusInk } from './patterns/status-label.tsx';
import { viewLink, ViewLinkLabel, ViewLinks } from './patterns/view-links.tsx';
import { PinnedMomentCard, useMomentRead } from './pinned-moment.tsx';

// Which capped lists the address asks to show whole: `?exceptions=all`,
// `?disks=all`, kept in the URL so Back restores them.
export type BoardExpansion = { disks: boolean; exceptions: boolean };

const LINK = 'text-[13px] font-medium text-link hover:underline';

// A link that shows a capped list whole, or its first few again, on this page.
function ExpandLink({
  children,
  list,
  shown,
}: {
  children: ReactNode;
  list: keyof BoardExpansion;
  shown: boolean;
}) {
  return (
    <Link
      activeOptions={{ exact: true, includeSearch: true }}
      className={cn(LINK, 'inline-flex min-h-11 items-center')}
      resetScroll={false}
      search={(previous) => ({ ...previous, [list]: shown ? undefined : 'all' })}
      to="/"
    >
      {children}
    </Link>
  );
}

// Failing alert delivery, which belongs to the Hub, in a plain line with the
// way to Hub status, on Fleet and Home whether or not a System is paired.
// Nothing while delivery works or its failure is too new to show.
export function DeliveryFailingLine({
  className,
  glance,
}: {
  className?: string;
  glance: Pick<FleetBoard, 'deliveryFailingSince' | 'now'>;
}) {
  const failingSince = deliveryFailingShown(glance);
  if (failingSince === undefined) {
    return null;
  }
  return (
    <p className={cn('text-[13px]', className)}>
      <StatusLabel mark="warning">
        <PhraseText
          phrase={['Alert delivery has failed since ', whenAt(failingSince, glance.now)]}
        />
      </StatusLabel>{' '}
      <Link className={LINK} to="/hub">
        View Hub status
      </Link>
    </p>
  );
}

// The counts the page leads with, each against its whole, in one line split
// by rules, then failing alert delivery.
function Counts({ board }: { board: FleetBoard }) {
  return (
    <>
      <p className="flex flex-wrap gap-x-5 gap-y-1.5 text-[13px] text-muted-foreground">
        {fleetCounts(board.summary).map((count) => (
          <span className="border-l pl-5 first:border-l-0 first:pl-0" key={count}>
            {count}
          </span>
        ))}
      </p>
      <DeliveryFailingLine className="mt-2" glance={board} />
    </>
  );
}

const TINT = {
  alert: 'bg-status-critical/[0.07]',
  warning: 'bg-status-serious/[0.07]',
} as const;

// The open alerts, then warnings, a line each linking to its evidence, and,
// past the read's cap, how many more with a way to list them all. Nothing at
// all on a day with none: the Systems lead instead.
function Exceptions({ board, expanded }: { board: FleetBoard; expanded: boolean }) {
  const { omitted, shown } = board.exceptions;
  if (shown.length === 0) {
    return null;
  }
  return (
    <section aria-labelledby="fleet-exceptions" className="mt-4">
      <h2 className="sr-only" id="fleet-exceptions">
        Alerts and warnings
      </h2>
      <ul className="flex flex-col gap-1.5">
        {shown.map((exception) => {
          const view = exceptionView(exception, board.now);
          const { item } = exception;
          return (
            <li key={`${item.system}/${item.kind}/${item.subject}`}>
              <Link
                className={cn(
                  'flex min-h-12 items-center gap-x-4 rounded-md px-3.5 py-2 text-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  TINT[view.level],
                )}
                {...view.link}
              >
                <span className="w-16 flex-none font-semibold">
                  <StatusLabel mark={view.level}>
                    {view.level === 'alert' ? 'Alert' : 'Warning'}
                  </StatusLabel>
                </span>
                <span className="min-w-0 wrap-anywhere text-foreground">{view.title}</span>
                <span className="flex-none text-[13px] text-muted-foreground">
                  <PhraseText phrase={view.when} />
                </span>
                <span className="ml-auto flex-none font-medium whitespace-nowrap text-link">
                  {view.action}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {(omitted > 0 || expanded) && (
        <p className="flex items-center gap-3 text-[13px] text-muted-foreground">
          {omitted > 0 &&
            `${String(omitted)} more ${omitted === 1 ? 'alert or warning' : 'alerts and warnings'}.`}
          <ExpandLink list="exceptions" shown={expanded}>
            {expanded ? 'Show the first few' : `Show all ${String(shown.length + omitted)}`}
          </ExpandLink>
        </p>
      )}
    </section>
  );
}

const CELL = 'px-2.5 py-2 align-middle';

// A row's name with its status mark and words, so the state reads without
// color: the worst open level, a moon while asleep, the healthy dot only on a
// current Report, and a hollow ring for missing evidence. The name's link
// covers the row, as a Services row's does.
function SystemCell({ row }: { row: FleetSystemRow }) {
  const status = rowStatus(row);
  return (
    <td className={CELL}>
      <Link
        className="block rounded-sm font-semibold wrap-anywhere text-link after:absolute after:inset-0 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        params={{ name: row.name }}
        to="/systems/$name"
      >
        {row.name}
      </Link>
      <span className="mt-0.5 block text-[13px]">
        {status.mark === 'asleep' ? (
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <Moon aria-hidden="true" className="size-3" />
            Asleep
          </span>
        ) : (
          <StatusLabel
            className={
              status.mark === 'alert' || status.mark === 'warning'
                ? undefined
                : 'text-muted-foreground'
            }
            mark={status.mark}
          >
            {status.words}
          </StatusLabel>
        )}
      </span>
    </td>
  );
}

// When the Hub last heard from the System, and a silence on its alerts.
function LastSeenCell({ now, row }: { now: number; row: FleetSystemRow }) {
  return (
    <td className={cn(CELL, 'whitespace-nowrap text-muted-foreground tabular-nums')}>
      {row.lastSeenAt === undefined ? 'Never' : `${formatSpanShort(now - row.lastSeenAt)} ago`}
      {row.silence !== undefined && row.silence.until > now && (
        <span className="mt-0.5 flex items-center gap-1 text-xs">
          <BellOff aria-hidden="true" className="size-3" />
          Silenced {silenceLeft(now, row.silence.until)}
        </span>
      )}
    </td>
  );
}

// The row's newest Vitals: its CPU over six hours beside the newest reading,
// and its memory and disk meters, each colored only by its own Condition. A
// reading older than the quiet limit is muted and dated. A System asleep or
// never heard from says so across the three columns instead.
function VitalsCells({ from, now, row }: { from: number; now: number; row: FleetSystemRow }) {
  const { latest } = row;
  if (latest === undefined || row.asleep) {
    return (
      <td className={cn(CELL, 'text-[13px] text-muted-foreground')} colSpan={3}>
        {latest === undefined ? (
          'No Vitals yet'
        ) : (
          <PhraseText
            phrase={[
              'Asleep since ',
              whenAt(row.lastSeenAt ?? latest.t, now),
              ', last read at ',
              clockAt(latest.t),
            ]}
          />
        )}
      </td>
    );
  }
  const stale = !latest.current;
  const cpuLevel = row.levels.cpu;
  return (
    <>
      <td className={CELL}>
        <div className="flex items-center gap-2.5">
          <div className={cn('min-w-0 flex-1', stale && 'opacity-60')}>
            <CpuSparkline
              from={from}
              gaps={row.gaps}
              height={32}
              hours={BOARD_HISTORY_MS / 3_600_000}
              latest={latest.cpuBusyPercent}
              level={cpuLevel}
              now={now}
              points={row.cpu}
            />
          </div>
          <span
            className={cn(
              'w-10 flex-none text-right text-sm tabular-nums',
              cpuLevel === undefined ? 'text-foreground' : statusInk(cpuLevel),
            )}
          >
            {Math.round(latest.cpuBusyPercent)}%
          </span>
        </div>
        {stale && (
          <span className="mt-0.5 block text-xs text-muted-foreground">
            <PhraseText phrase={['As of ', whenAt(latest.t, now)]} />
          </span>
        )}
      </td>
      <td className={CELL}>
        <Meter bare label="Memory" level={row.levels.memory} percent={latest.memoryUsedPercent} />
      </td>
      <td className={CELL}>
        <Meter
          bare
          label="Disk"
          level={row.levels.disk}
          mount={row.disk?.mount}
          percent={row.disk?.usedPercent}
        />
      </td>
    </>
  );
}

// A count cell in words, each failure or missed deadline in its level's ink.
function CountCell({ cell }: { cell: readonly CellPart[] }) {
  return (
    <td className={cn(CELL, 'text-sm')}>
      {cell.map((part, index) => (
        <span
          className={cn(
            part.level === undefined ? undefined : cn('font-semibold', statusInk(part.level)),
            part.text === 'None' && 'text-muted-foreground',
          )}
          key={part.text}
        >
          {index > 0 && ', '}
          {part.text}
        </span>
      ))}
    </td>
  );
}

function ProjectsCell({ row }: { row: FleetSystemRow }) {
  const { names, omitted } = row.projects;
  return (
    <td className={cn(CELL, 'text-[13px] wrap-anywhere')}>
      {names.length === 0 ? (
        <span className="text-muted-foreground">None</span>
      ) : (
        <>
          {names.join(', ')}
          {omitted > 0 && <span className="text-muted-foreground"> +{omitted}</span>}
        </>
      )}
    </td>
  );
}

// One row per paired System, in name order so rows stay put on refresh:
// Last seen, CPU over six hours with its newest reading, memory, disk,
// Services, jobs and the projects with a running Session there.
function SystemsTable({ board }: { board: FleetBoard }) {
  return (
    <table className="w-full table-fixed border-collapse text-left text-sm">
      <thead>
        <tr className="bg-muted/50 text-[13px] text-muted-foreground">
          <th className="w-[17%] rounded-tl-md px-2.5 py-2 font-medium" scope="col">
            System
          </th>
          <th className="w-[8%] px-2.5 py-2 font-medium" scope="col">
            Last seen
          </th>
          <th className="w-[20%] px-2.5 py-2 font-medium" scope="col">
            CPU, 6 h
          </th>
          <th className="w-[11%] px-2.5 py-2 font-medium" scope="col">
            Memory
          </th>
          <th className="w-[11%] px-2.5 py-2 font-medium" scope="col">
            Disk
          </th>
          <th className="w-[10%] px-2.5 py-2 font-medium" scope="col">
            Services
          </th>
          <th className="w-[13%] px-2.5 py-2 font-medium" scope="col">
            Jobs
          </th>
          <th className="rounded-tr-md px-2.5 py-2 font-medium" scope="col">
            Active projects
          </th>
        </tr>
      </thead>
      <tbody>
        {board.systems.map((row) => (
          <tr
            className="relative border-b hover:bg-muted/40 focus-within:bg-muted/40"
            key={row.name}
          >
            <SystemCell row={row} />
            <LastSeenCell now={board.now} row={row} />
            <VitalsCells from={board.from} now={board.now} row={row} />
            <CountCell cell={servicesCell(row.services)} />
            <CountCell cell={jobsCell(row.jobs)} />
            <ProjectsCell row={row} />
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const VIEW_NAMES: Record<FleetView, string> = { systems: 'Systems', trends: 'Trends' };

// The links between the Systems section's views. Each keeps the rest of the
// address; leaving Trends drops its pin, which Back restores.
function ViewSwitch({ view }: { view: FleetView }) {
  return (
    <ViewLinks label="Systems view">
      {(['systems', 'trends'] as const).map((each) => (
        <Link
          {...viewLink(each === view)}
          key={each}
          resetScroll={false}
          search={(previous) => ({
            ...previous,
            pin: undefined,
            pinOn: undefined,
            view: each === 'systems' ? undefined : each,
          })}
          to="/"
        >
          <ViewLinkLabel>{VIEW_NAMES[each]}</ViewLinkLabel>
        </Link>
      ))}
    </ViewLinks>
  );
}

// The paired Systems, a row of readings each, or in Trends on one six-hour
// axis with their Sessions and a pinned moment. Both views show the same
// Systems under the same counts and exceptions.
function SystemsSection({
  board,
  onPin,
  pin,
  view,
}: {
  board: FleetBoard;
  onPin: (pin: Pin | undefined) => void;
  pin: Pin | undefined;
  view: FleetView;
}) {
  const trends = view === 'trends';
  return (
    <section aria-labelledby="fleet-systems" className="mt-6">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="flex items-center gap-4">
          <h2 className="text-base font-semibold" id="fleet-systems">
            Systems
          </h2>
          <ViewSwitch view={view} />
        </div>
        {trends ? (
          <TrendsLegend />
        ) : (
          <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <span aria-hidden="true" className="w-[18px] border-t-2 border-plot" />
            CPU, last 6 hours, 0–100%
          </p>
        )}
      </div>
      {trends && (
        <FleetTrends
          onPin={onPin}
          pin={pin}
          rows={board.systems}
          window={{ from: board.from, to: board.now }}
        />
      )}
      {!trends && <SystemsTable board={board} />}
      {trends && <TrendsMoment board={board} onPin={onPin} pin={pin} />}
    </section>
  );
}

// What the pinned moment on Trends holds: the Sessions running then and the
// pinned System's Vitals, read when the pin moves, with the changes near it a
// link away in Activity.
function TrendsMoment({
  board,
  onPin,
  pin,
}: {
  board: FleetBoard;
  onPin: (pin: Pin | undefined) => void;
  pin: Pin | undefined;
}) {
  const read = useMomentRead(pin);
  return (
    <PinnedMomentCard
      events={undefined}
      now={board.now}
      onClear={() => {
        onPin(undefined);
      }}
      pin={pin}
      read={read}
    />
  );
}

// A thin bar filled to a share of its whole, in the given fill.
function Bar({ fill, share }: { fill: string; share: number }) {
  return (
    <span aria-hidden="true" className="block h-1.5 min-w-8 flex-1 rounded-full bg-border">
      <span
        className={cn('block h-full rounded-full', fill)}
        style={{ width: `${String(Math.min(100, Math.max(0, share * 100)))}%` }}
      />
    </span>
  );
}

const LINE = 'grid min-h-11 items-center gap-x-2 border-t first:border-t-0';

// Today's list-price cost and what is usually spent by now, then the costliest
// projects, each with its share of the costliest, and the rest summed.
function AgentWork({ agents }: { agents: FleetAgents | undefined }) {
  let body: ReactNode;
  if (agents === undefined) {
    body = (
      <p className="text-[13px] text-muted-foreground" role="status">
        Loading agent work in your time zone…
      </p>
    );
  } else if (agents.today.requests === 0) {
    body = (
      <p className="text-[13px] text-muted-foreground">
        {agents.latestRequestAt === undefined
          ? 'No agent Session has been recorded.'
          : 'No agent work today.'}
      </p>
    );
  } else {
    const most = Math.max(0, ...agents.projects.map(({ pricedCostUsd }) => pricedCostUsd));
    body = (
      <>
        <p className="flex flex-wrap items-baseline gap-x-3">
          <span className="text-[21px] font-semibold tabular-nums">{costWords(agents.today)}</span>
          {agents.usualByNow !== undefined && (
            <span className="text-[13px] text-muted-foreground">
              Usually {wholeDollars(agents.usualByNow)} by now
            </span>
          )}
        </p>
        <ul className="mt-2">
          {agents.projects.map((project) => (
            <li
              className={cn(LINE, 'grid-cols-[minmax(0,1fr)_minmax(2rem,0.8fr)_auto] text-[13px]')}
              key={project.project ?? NO_PROJECT}
            >
              {project.project === undefined ? (
                <span className="text-muted-foreground">{NO_PROJECT}</span>
              ) : (
                <Link
                  className="min-w-0 py-1 font-semibold wrap-anywhere text-link hover:underline"
                  params={{ name: project.project }}
                  to="/projects/$name"
                >
                  {project.project}
                </Link>
              )}
              <Bar fill="bg-plot" share={most === 0 ? 0 : project.pricedCostUsd / most} />
              <span className="text-right tabular-nums">{costWords(project)}</span>
            </li>
          ))}
        </ul>
        {agents.omitted.projects > 0 && (
          <p className="border-t pt-2 text-[13px] text-muted-foreground">
            {agents.omitted.projects} more {agents.omitted.projects === 1 ? 'project' : 'projects'},{' '}
            {costWords(agents.omitted.totals)}
          </p>
        )}
      </>
    );
  }
  return (
    <HomeCard
      heading="section"
      id="fleet-agents"
      link={
        <Link className={LINK} to="/agents">
          All agent work
        </Link>
      }
      title="Agent work"
    >
      <p className="-mt-1.5 mb-2 text-[13px] text-muted-foreground">Today, at list price</p>
      {body}
    </HomeCard>
  );
}

const RUN_WORDS: Record<JobState, string> = {
  due: 'Not run yet',
  failing: 'Failed',
  ok: 'Passed',
  overdue: 'Overdue',
  unknown: 'Unavailable',
};

const RUN_MARK: Record<JobState, 'alert' | 'unknown' | 'up' | 'warning'> = {
  due: 'unknown',
  failing: 'alert',
  ok: 'up',
  overdue: 'warning',
  unknown: 'unknown',
};

// A run dates an unknown job only when it failed.
const runWord = ({ lastRunAt, state }: FleetJob) =>
  state === 'unknown' && lastRunAt !== undefined ? 'Failed' : RUN_WORDS[state];

// Whether the job ran, or may have, while the Hub names no run of it.
const runUnavailable = ({ lastSuccess, state }: FleetJob) =>
  state === 'failing' ||
  state === 'unknown' ||
  (state === 'overdue' && lastSuccess.kind === 'unreported');

// When a job's latest run finished, or, never having run, when it is due.
const runTime = (job: FleetJob, now: number): Phrase => {
  if (job.lastRunAt !== undefined) {
    return [whenAt(job.lastRunAt, now)];
  }
  if (runUnavailable(job)) {
    return ['Run unavailable'];
  }
  return job.at === undefined
    ? ['No run recorded']
    : ['Due ', { at: job.at, format: 'ahead', now }];
};

// Each recorded job's latest outcome, failing first, each opening its runs.
function LatestRuns({ board }: { board: FleetBoard }) {
  const { omitted, recent } = board.jobs;
  return (
    <HomeCard
      heading="section"
      id="fleet-runs"
      link={
        <Link className={LINK} to="/jobs">
          All jobs
        </Link>
      }
      title="Latest runs"
    >
      {recent.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">No job is recorded.</p>
      ) : (
        <ul>
          {recent.map((job) => (
            <li key={`${job.system}/${job.name}`}>
              <Link
                className={cn(
                  LINE,
                  'grid-cols-[minmax(0,1fr)_auto_auto] text-[13px] hover:underline',
                )}
                {...jobRunsLink(job)}
              >
                <span className="min-w-0 py-1 wrap-anywhere">
                  <b className="font-semibold text-link">{job.name}</b>{' '}
                  <span className="text-muted-foreground">{job.system}</span>
                </span>
                <span className={cn(job.state === 'failing' && 'font-semibold')}>
                  <StatusLabel
                    className={
                      job.state === 'failing' || job.state === 'overdue'
                        ? undefined
                        : 'text-muted-foreground'
                    }
                    mark={RUN_MARK[job.state]}
                  >
                    {runWord(job)}
                  </StatusLabel>
                </span>
                <span className="min-w-14 text-right text-muted-foreground tabular-nums">
                  <PhraseText phrase={runTime(job, board.now)} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {omitted > 0 && (
        <p className="border-t pt-2 text-[13px] text-muted-foreground">
          {omitted} more {omitted === 1 ? 'job' : 'jobs'}.{' '}
          <Link className={LINK} to="/jobs">
            Show all jobs
          </Link>
        </p>
      )}
    </HomeCard>
  );
}

// One mount: its System and path, how full it is, and the estimate.
function DiskLine({ outlook }: { outlook: DiskOutlook }) {
  return (
    <li className="border-t py-2 first:border-t-0">
      <p className="flex min-w-0 items-baseline gap-2 text-[13px]">
        <Link
          className="font-semibold text-link hover:underline"
          params={{ name: outlook.system }}
          to="/systems/$name"
        >
          {outlook.system}
        </Link>
        <span
          className="min-w-0 truncate font-mono text-xs text-muted-foreground"
          title={outlook.mount}
        >
          {outlook.mount}
        </span>
      </p>
      <div className="mt-1">
        <Meter
          bare
          label="Disk"
          level={outlook.level}
          mount={outlook.mount}
          percent={outlook.usedPercent}
        />
      </div>
      <p className="mt-0.5 text-[13px] text-muted-foreground">
        {forecastWords(outlook.forecast, outlook.fromNewestReading, outlook.spanMs)}
      </p>
    </li>
  );
}

// Each mount by how soon it reaches the Hub's next limit, as estimated from a
// straight line over up to seven days, and past the cap a way to see them all.
function DiskOutlookCard({ board, expanded }: { board: FleetBoard; expanded: boolean }) {
  const { omitted, outlook } = board.disks;
  return (
    <HomeCard heading="section" id="fleet-disks" title="Disk outlook">
      <p className="-mt-1.5 mb-1 text-[13px] text-muted-foreground">
        Estimates from up to 7 days of readings
      </p>
      {outlook.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">No disk readings yet.</p>
      ) : (
        <ul>
          {outlook.map((disk) => (
            <DiskLine key={`${disk.system}/${disk.mount}`} outlook={disk} />
          ))}
        </ul>
      )}
      {(omitted > 0 || expanded) && (
        <p className="flex items-center gap-3 border-t text-[13px] text-muted-foreground">
          {omitted > 0 && `${String(omitted)} more ${omitted === 1 ? 'mount' : 'mounts'}.`}
          <ExpandLink list="disks" shown={expanded}>
            {expanded ? 'Show the first few' : `Show all ${String(outlook.length + omitted)}`}
          </ExpandLink>
        </p>
      )}
    </HomeCard>
  );
}

// The unpaired Systems, kept apart, each opening its history.
function UnpairedRows({ board }: { board: FleetBoard }) {
  return (
    <section aria-labelledby="fleet-unpaired" className="mt-6">
      <h2 className="mb-2 text-base font-semibold" id="fleet-unpaired">
        Unpaired, history kept
      </h2>
      {board.unpaired.length === 0 ? (
        <p>No System is unpaired.</p>
      ) : (
        <ul className="border-t">
          {board.unpaired.map((row) => (
            <li
              className="flex min-h-11 items-center justify-between gap-3 border-b"
              key={row.name}
            >
              <Link
                className="inline-flex items-center gap-1.5 font-semibold wrap-anywhere text-link hover:underline"
                params={{ name: row.name }}
                to="/systems/$name"
              >
                <ConditionGlyph kind="unknown" />
                {row.name}
              </Link>
              <span className="text-[13px] text-muted-foreground">
                {row.lastSeenAt === undefined ? (
                  'Never seen'
                ) : (
                  <PhraseText phrase={['Last seen ', whenAt(row.lastSeenAt, board.now)]} />
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// The desktop Fleet page: its counts in context, then the open alerts and
// warnings when there are any, then the paired Systems as rows or Trends, then agent work,
// the latest runs and the disk outlook in frames of their own. With no System
// paired, the keeper's scene takes the page; with paired Systems yet to send a
// first Report, it stands above their rows, so their names stay in view.
export function FleetBoardView({
  board,
  expanded,
  footer,
  onPin,
  pin,
  showUnpaired,
  view,
}: {
  board: FleetBoard;
  expanded: BoardExpansion;
  footer: ReactNode;
  onPin: (pin: Pin | undefined) => void;
  pin: Pin | undefined;
  showUnpaired: boolean;
  view: FleetView;
}) {
  const empty = emptyFleet(board.systems, board.unpairedCount);
  if (empty !== undefined && empty.kind !== 'waiting') {
    return (
      <>
        <div className="pt-6">
          <EmptyFleetScene empty={empty} />
        </div>
        <DeliveryFailingLine className="mt-3" glance={board} />
        {showUnpaired && <UnpairedRows board={board} />}
        {footer}
      </>
    );
  }
  return (
    <>
      <header className="flex items-baseline justify-between gap-3 pt-6 pb-3">
        <h1 className="text-2xl font-semibold">Fleet</h1>
        <p className="text-[13px] text-muted-foreground">
          <PhraseText phrase={['As of ', clockAt(board.now)]} />
        </p>
      </header>
      <Counts board={board} />
      <Exceptions board={board} expanded={expanded.exceptions} />
      {empty !== undefined && (
        <div className="mt-6">
          <EmptyFleetScene empty={empty} heading="h2" />
        </div>
      )}
      <SystemsSection board={board} onPin={onPin} pin={pin} view={view} />
      <div className="mt-5 grid grid-cols-3 items-start gap-4">
        <AgentWork agents={board.agents} />
        <LatestRuns board={board} />
        <DiskOutlookCard board={board} expanded={expanded.disks} />
      </div>
      {showUnpaired && <UnpairedRows board={board} />}
      {footer}
    </>
  );
}
