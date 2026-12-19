import { Link } from '@tanstack/react-router';
import { Moon } from 'lucide-react';
import { useState } from 'react';

import { axisBreaks } from '../lib/axis-breaks.ts';
import { axisTicks } from '../lib/axis.ts';
import { LEVEL_STROKE } from '../lib/conditions.ts';
import { rowStatus } from '../lib/fleet-board.ts';
import { chartHarnesses, harnessColor, harnessName } from '../lib/lane.ts';
import { formatSpanShort } from '../lib/time.ts';
import type { Window } from '../lib/time.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import { cn } from '../lib/utils.ts';
import type { FleetSystemRow } from '../server/fleet-board-types.ts';
import { BUCKET_MS } from '../server/fleet-overview.ts';
import type { Pin } from './activity-list.tsx';
import { AxisBreaks, AxisTrack, SessionStretches, TickRules } from './axis-track.tsx';
import { CpuPlot } from './cpu-plot.tsx';
import { StatusLabel, statusInk } from './patterns/status-label.tsx';
import { TIME_AXIS_HEIGHT, TimeAxis } from './time-axis.tsx';

// A Trends lane, in pixels: the CPU plot, then the strip of Session stretches.
const PLOT_HEIGHT = 40;
const STRETCHES_HEIGHT = 8;

// The label column, the track, and the newest reading, the same on every lane
// and the tick row, so a moment sits at one x on all of them.
const TREND_GRID = 'grid grid-cols-[176px_minmax(0,1fr)_4.5rem] items-center gap-x-4';

// A lane's name, linking to the System, and its status in words and mark.
function LaneLabel({ row }: { row: FleetSystemRow }) {
  const status = rowStatus(row);
  return (
    <div className="min-w-0">
      <Link
        className="block truncate rounded-sm text-sm font-semibold text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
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
    </div>
  );
}

// Last contact can be newer than the sample, so date a retained value by
// the reading itself.
function NewestCpu({ now, row }: { now: number; row: FleetSystemRow }) {
  const { latest } = row;
  if (latest === undefined || row.asleep) {
    return (
      <span className="text-right text-sm text-muted-foreground">
        <span aria-hidden="true">—</span>
        <span className="sr-only">No current reading</span>
      </span>
    );
  }
  const level = row.levels.cpu;
  const ink = level === undefined ? 'text-foreground' : statusInk(level);
  const stale = !latest.current;
  return (
    <span className={cn('text-right text-sm tabular-nums', stale ? 'text-muted-foreground' : ink)}>
      {Math.round(latest.cpuBusyPercent)}%
      {stale && <span className="block text-xs">{formatSpanShort(now - latest.t)} ago</span>}
    </span>
  );
}

type LaneProps = {
  onDrag: (at: number | undefined) => void;
  onPin: (pin: Pin) => void;
  pin: Pin | undefined;
  row: FleetSystemRow;
  shownAt: number | undefined;
  ticks: Parameters<typeof TickRules>[0]['ticks'];
  timeZone: string | undefined;
  window: Window;
};

// One System over the six hours: its CPU busy, in its CPU Condition's color
// only, the breaks where the Hub has no Vitals, and its Sessions under it.
function TrendLane({ onDrag, onPin, pin, row, shownAt, ticks, timeZone, window }: LaneProps) {
  const level = row.levels.cpu;
  const breaks = axisBreaks(row.gaps, {
    asleepSince: row.asleep ? row.lastSeenAt : undefined,
    window,
  });
  return (
    <div className={cn(TREND_GRID, 'border-t py-1.5 first:border-t-0')} data-trend-lane={row.name}>
      <LaneLabel row={row} />
      <AxisTrack
        label={`${row.name}: drag or use the arrow keys to pin a moment`}
        onDrag={onDrag}
        onPin={(at) => {
          onPin({ at, system: row.name });
        }}
        pinAt={pin?.system === row.name ? pin.at : undefined}
        shownAt={shownAt}
        stepMs={BUCKET_MS}
        window={window}
      >
        <div className="relative" style={{ height: PLOT_HEIGHT }}>
          <TickRules ticks={ticks} window={window} />
          <AxisBreaks breaks={breaks} timeZone={timeZone} window={window} />
          {row.latest === undefined ? (
            <p className="absolute inset-0 flex items-center text-[13px] text-muted-foreground">
              No Vitals yet
            </p>
          ) : (
            <CpuPlot
              buckets={row.cpu}
              color={level === undefined ? undefined : LEVEL_STROKE[level]}
              height={PLOT_HEIGHT}
              label={`${row.name} CPU busy over the last 6 hours${level === undefined ? '' : `, ${level}`}`}
              limits={
                row.cpuLimitPercent === undefined
                  ? []
                  : [
                      {
                        color: 'var(--status-warning)',
                        label: `${String(row.cpuLimitPercent)}% limit`,
                        value: row.cpuLimitPercent,
                      },
                    ]
              }
              window={window}
            />
          )}
        </div>
        <SessionStretches
          height={STRETCHES_HEIGHT}
          stretches={row.stretches ?? []}
          window={window}
        />
      </AxisTrack>
      <NewestCpu now={window.to} row={row} />
    </div>
  );
}

const SWATCH = 'inline-block h-2 w-3.5 flex-none rounded-[2px]';
const LEGEND_ITEM = 'inline-flex items-center gap-[5px]';

// What the lanes' lines, bars, and breaks mean.
export function TrendsLegend() {
  return (
    <p className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1 text-[13px] text-muted-foreground">
      <span className={LEGEND_ITEM}>
        <span aria-hidden="true" className="w-[18px] border-t-2 border-plot" />
        CPU busy, 0–100%
      </span>
      {chartHarnesses.map((harness) => (
        <span className={LEGEND_ITEM} key={harness}>
          <i
            aria-hidden="true"
            className={SWATCH}
            style={{ backgroundColor: harnessColor(harness) }}
          />
          {harnessName(harness)}
        </span>
      ))}
      <span className={LEGEND_ITEM}>
        <i aria-hidden="true" className={cn(SWATCH, 'missing-hatch border border-border')} />
        No Reports
      </span>
      <span className={LEGEND_ITEM}>
        <Moon aria-hidden="true" className="size-3" />
        Asleep
      </span>
    </p>
  );
}

// Every paired System on one six-hour axis: CPU busy with its Sessions under
// it, ticks shared by every lane, and one pinned moment across them all.
// Overlap shows what ran together, not what caused the load.
export function FleetTrends({
  onPin,
  pin,
  rows,
  window,
}: {
  onPin: (pin: Pin) => void;
  pin: Pin | undefined;
  rows: readonly FleetSystemRow[];
  window: Window;
}) {
  const timeZone = useTimeZone();
  // While a drag is under way the line follows it; the pin lands on release.
  const [drag, setDrag] = useState<number | undefined>();
  const ticks = timeZone === undefined ? [] : axisTicks('6h', window, timeZone);
  return (
    <div data-fleet-trends>
      <div
        className={cn(
          TREND_GRID,
          'rounded-t-md bg-muted/50 px-2.5 py-2 text-[13px] font-medium text-muted-foreground',
        )}
      >
        <span>System</span>
        <span>CPU and Sessions, last 6 hours</span>
        <span className="text-right">Latest</span>
      </div>
      <div className="border-b px-2.5">
        {rows.map((row) => (
          <TrendLane
            key={row.name}
            onDrag={setDrag}
            onPin={onPin}
            pin={pin}
            row={row}
            shownAt={drag ?? pin?.at}
            ticks={ticks}
            timeZone={timeZone}
            window={window}
          />
        ))}
      </div>
      <div className={cn(TREND_GRID, 'px-2.5')}>
        <span />
        {timeZone === undefined ? (
          <div style={{ height: TIME_AXIS_HEIGHT }} />
        ) : (
          <TimeAxis bare ticks={ticks} window={window} />
        )}
        <span />
      </div>
    </div>
  );
}
