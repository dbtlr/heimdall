import type { ReactNode } from 'react';

import { crowdsAnEndWhenNarrow } from '../lib/axis.ts';
import type { Tick } from '../lib/axis.ts';
import { LANE_GRID } from '../lib/layout.ts';
import { xPercent } from '../lib/time.ts';
import type { Window } from '../lib/time.ts';
import { cn } from '../lib/utils.ts';

const ALIGN = { end: '-translate-x-full', middle: '-translate-x-1/2', start: '' } as const;

// The axis's padding above its labels and their line, in pixels. A placeholder
// that holds the axis's room before the zone is known reads its height.
const TIME_AXIS_PADDING = 2;
const TIME_AXIS_LINE = 16;
// The same with a line at each tick over its label.
const TIME_AXIS_MARK = 10;
export const TIME_AXIS_HEIGHT = TIME_AXIS_PADDING + TIME_AXIS_LINE;

// The labels under the lanes at `ticks`, with any `children` over them. A
// narrow screen drops the minor ones and any that would crowd an end's label;
// a `compact` axis drops them at every width. A `marked` axis draws a short line
// at each tick, for plots whose marks are read against it.
export function TimeAxis({
  bare = false,
  children,
  compact = false,
  marked = false,
  ticks,
  window,
}: {
  // Without the empty label column of the lanes, for tracks that span their card.
  bare?: boolean;
  children?: ReactNode;
  // For a track in a narrow card, which stays narrow on a wide screen.
  compact?: boolean;
  marked?: boolean;
  ticks: readonly Tick[];
  window: Window;
}) {
  const crowding = (tick: Tick) => tick.minor || crowdsAnEndWhenNarrow(tick, window);
  return (
    <div
      className={cn(!bare && LANE_GRID)}
      data-time-axis
      style={{ paddingTop: marked ? TIME_AXIS_MARK : TIME_AXIS_PADDING }}
    >
      {!bare && <div className="hidden sm:block" />}
      <div
        className="relative text-xs text-muted-foreground tabular-nums"
        data-time-axis-ticks
        style={{ height: TIME_AXIS_LINE }}
      >
        {(compact ? ticks.filter((tick) => !crowding(tick)) : ticks).map((tick) => (
          <span
            className={cn(
              'absolute whitespace-nowrap',
              ALIGN[tick.edge],
              crowding(tick) && 'hidden sm:block',
            )}
            key={tick.at}
            style={{ left: `${String(xPercent(tick.at, window))}%` }}
          >
            {tick.label}
          </span>
        ))}
        {marked &&
          ticks.map(({ at }) => (
            <span
              className="absolute -top-2 h-1.5 w-px bg-plot"
              data-axis-mark
              key={at}
              style={{ left: `${String(xPercent(at, window))}%` }}
            />
          ))}
        {children}
      </div>
    </div>
  );
}
