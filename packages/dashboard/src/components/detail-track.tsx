import { createContext, useContext, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { steppedSample } from '../lib/detail.ts';
import { LANE_GRID } from '../lib/layout.ts';
import { formatClock, formatDate, formatDated, inWindow, pinnedX, xPercent } from '../lib/time.ts';
import type { Window } from '../lib/time.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import { cn } from '../lib/utils.ts';
import type { Range } from '../server/fleet-overview-types.ts';
import { trackPointer } from './axis-track.tsx';
import { LABELS_OVER_MARKS } from './plot-scale.tsx';

type Axis = {
  at: number | undefined;
  bucketMs: number | undefined;
  // The time a press is being dragged across, before its release pins it.
  dragged: number | undefined;
  drag: (t: number | undefined) => void;
  edges: readonly number[] | undefined;
  hovered: number | undefined;
  hover: (t: number | undefined) => void;
  select: (t: number) => void;
  selected: number | undefined;
  window: Window;
};

const AxisContext = createContext<Axis | undefined>(undefined);

const useAxis = (): Axis => {
  const axis = useContext(AxisContext);
  if (axis === undefined) {
    throw new Error('A detail track must sit inside a DetailAxis.');
  }
  return axis;
};

// The shared time axis of the System detail stack: every track under it shows
// the time the pointer is over, and selecting a time on any of them selects
// it for the inspector. `selected` is the sample read for the pinned time `at`,
// the stored one nearest it, or the middle of the bucket holding it. The
// keyboard steps a bucket of `bucketMs`, 5 minutes unless it says otherwise.
export function DetailAxis({
  at,
  bucketMs,
  children,
  edges,
  onSelect,
  selected,
  window,
}: {
  at?: number | undefined;
  bucketMs?: number | undefined;
  children: ReactNode;
  edges?: readonly number[] | undefined;
  onSelect: (t: number) => void;
  selected: number | undefined;
  window: Window;
}) {
  const [hovered, hover] = useState<number | undefined>();
  const [dragged, drag] = useState<number | undefined>();
  return (
    <AxisContext.Provider
      value={{
        at,
        bucketMs,
        drag,
        dragged,
        edges,
        hover,
        hovered,
        select: onSelect,
        selected,
        window,
      }}
    >
      {children}
    </AxisContext.Provider>
  );
}

// A vertical mark across a track `x` percent from its left, or none.
function Mark({ className, x }: { className: string; x: number | undefined }) {
  return x === undefined ? null : (
    <div
      aria-hidden="true"
      className={cn('pointer-events-none absolute inset-y-0', className)}
      style={{ left: `${String(x)}%` }}
    />
  );
}

// The time the readings beside the charts show: the one being dragged to,
// else the pinned time, else the sample read for it; undefined with neither.
export const useAxisMoment = (): number | undefined => {
  const { at, dragged, selected } = useAxis();
  return dragged ?? at ?? selected;
};

// The time under the pointer in a track, undefined while it has no width.
const timeAt = (element: HTMLElement | null, clientX: number, { from, to }: Window) => {
  const box = element?.getBoundingClientRect();
  return box === undefined || box.width === 0
    ? undefined
    : from + Math.min(1, Math.max(0, (clientX - box.left) / box.width)) * (to - from);
};

// A press on a link or button in a track, such as a Session's stretch, is
// that control's, not the start of a drag.
const onControl = (target: EventTarget | null) =>
  target instanceof Element && target.closest('a, button') !== null;

// The plot side of a detail row: its children on the axis, with the time the
// readings show and the pointer's time marked. A press pins the time under it on
// release, and dragging before then scrubs every track's line and reading to
// the time under the pointer, as on the Activity axis. `onSelect` replaces
// the axis's select for a row that picks something nearer than a time.
export function DetailTrack({
  children,
  className,
  onSelect,
}: {
  children: ReactNode;
  className?: string;
  onSelect?: ((t: number) => void) | undefined;
}) {
  const { drag, dragged, hover, hovered, select, window } = useAxis();
  const track = useRef<HTMLDivElement>(null);
  // The handlers keep a drag across renders and read the latest props here.
  const props = useRef({ drag, pin: onSelect ?? select, window });
  props.current = { drag, pin: onSelect ?? select, window };
  const [pointer] = useState(() =>
    trackPointer({
      at: (event) => timeAt(track.current, event.clientX, props.current.window),
      onDrag: (t) => {
        props.current.drag(t);
      },
      onPin: (t) => {
        props.current.pin(t);
      },
    }),
  );
  // The pinned time rather than the sample read for it, which can lie across
  // a gap from it.
  const shown = useAxisMoment();
  const selectedX = shown === undefined ? undefined : pinnedX(shown, window);
  return (
    <div
      className={cn('relative min-w-0 cursor-crosshair touch-pan-y', LABELS_OVER_MARKS, className)}
      data-detail-track
      onMouseLeave={() => hover(undefined)}
      onMouseMove={(event) => hover(timeAt(event.currentTarget, event.clientX, window))}
      onPointerCancel={pointer.onPointerCancel}
      onPointerDown={(event) => {
        if (event.button === 0 && !onControl(event.target)) {
          pointer.onPointerDown(event);
        }
      }}
      onPointerMove={pointer.onPointerMove}
      onPointerUp={pointer.onPointerUp}
      ref={track}
    >
      {children}
      <Mark className="w-[5px] -translate-x-1/2 bg-select/25" x={selectedX} />
      <Mark className="w-px -translate-x-1/2 bg-select" x={selectedX} />
      {hovered !== undefined && dragged === undefined && inWindow(hovered, window) && (
        <Mark className="w-px bg-hover-mark" x={xPercent(hovered, window)} />
      )}
    </div>
  );
}

// The label and line share a time. Inspect names the sample or bucket that
// supplies the readings, which can start before the pin.
export function SystemPinLabel({ range }: { range: Range }) {
  const { window } = useAxis();
  const moment = useAxisMoment();
  const zone = useTimeZone();
  if (moment === undefined) {
    return null;
  }
  const x = pinnedX(moment, window);
  if (x === undefined) {
    return null;
  }
  return (
    <span
      className={cn(
        'absolute -top-px rounded bg-select px-2 font-semibold whitespace-nowrap text-background',
        x > 90 && '-translate-x-full',
        x >= 10 && x <= 90 && '-translate-x-1/2',
      )}
      style={{ left: `${String(x)}%` }}
    >
      {zone !== undefined && (range === '30d' || range === '1y') && formatDate(moment, zone)}
      {range === '30d' && ' '}
      {zone !== undefined && range !== '1y' && formatClock(moment, zone)}
    </span>
  );
}

// The keyboard's way to pin a sample: `children`, the axis's time labels, as a
// slider over the window. The arrow keys move the pinned time a bucket, an hour
// with Shift or Page Up and Page Down, and Home and End move it to the window's
// ends; with none pinned it stands at the newest time. It steps from the pinned
// time, not the sample nearest it, so presses carry on across a gap in the
// samples, and it never stands outside the window.
export function SampleSlider({ children }: { children: ReactNode }) {
  const { at: pinned, bucketMs, edges, select, selected, window } = useAxis();
  const timeZone = useTimeZone();
  const at = Math.min(window.to, Math.max(window.from, pinned ?? selected ?? window.to));
  return (
    <div
      aria-label="Pinned sample"
      aria-valuemax={window.to}
      aria-valuemin={window.from}
      aria-valuenow={at}
      aria-valuetext={timeZone === undefined ? undefined : formatDated(at, window.to, timeZone)}
      className="rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      onKeyDown={(event) => {
        const next = steppedSample(event, at, window, bucketMs, edges);
        if (next !== undefined) {
          event.preventDefault();
          select(next);
        }
      }}
      role="slider"
      tabIndex={0}
    >
      {children}
    </div>
  );
}

// One row of the stack: a label beside its track, stacked on a phone.
export function DetailRow({
  children,
  label,
  note,
  onSelect,
}: {
  children: ReactNode;
  label: string;
  note?: string | undefined;
  onSelect?: ((t: number) => void) | undefined;
}) {
  return (
    <section aria-label={label} className={cn(LANE_GRID, 'border-t py-2.5')}>
      <div className="flex flex-wrap items-baseline gap-x-2.5 sm:block sm:pt-0.5">
        <p className="text-sm font-semibold">{label}</p>
        {note !== undefined && <p className="text-[12.5px] text-muted-foreground">{note}</p>}
      </div>
      <DetailTrack onSelect={onSelect}>{children}</DetailTrack>
    </section>
  );
}
