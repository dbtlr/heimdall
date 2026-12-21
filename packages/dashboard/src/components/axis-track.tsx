import { Moon } from 'lucide-react';
import { useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

import { timeAtFraction } from '../lib/activity-moment.ts';
import type { AxisBreak } from '../lib/axis-breaks.ts';
import type { Tick } from '../lib/axis.ts';
import { harnessColor } from '../lib/lane.ts';
import { formatWhen, pinnedX, spanBox, xPercent } from '../lib/time.ts';
import type { Window } from '../lib/time.ts';
import { cn } from '../lib/utils.ts';
import type { AxisStretch } from '../server/activity-types.ts';
import { LABELS_OVER_MARKS } from './plot-scale.tsx';

// The parts every lane on the shared time axis draws from: a track that pins a
// moment by pointer or keyboard, the pin's line, the Session stretches under a
// trace, the breaks where it has no reading, and the tick rules across it.
// Activity's lanes and Fleet's Trends compose them, so a moment, a gap, and a
// Session sit at the same place on every axis.

type Drag = {
  // The time under the pointer, undefined while the track has no width.
  at: (event: { clientX: number }) => number | undefined;
  onDrag: (at: number | undefined) => void;
  onPin: (at: number) => void;
};

// The pointer handlers of a lane's track. A press starts a drag whose line
// follows the pointer, and its release pins the time under it. A pointer the
// browser takes back, as when a touch scrolls the page, ends the drag with
// nothing pinned, so no line is left without a pin.
export const trackPointer = ({ at, onDrag, onPin }: Drag) => {
  let dragging = false;
  return {
    onPointerCancel: () => {
      dragging = false;
      onDrag(undefined);
    },
    onPointerDown: (event: {
      clientX: number;
      currentTarget: { setPointerCapture: (id: number) => void };
      pointerId: number;
    }) => {
      dragging = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      onDrag(at(event));
    },
    onPointerMove: (event: { clientX: number }) => {
      if (dragging) {
        onDrag(at(event));
      }
    },
    onPointerUp: (event: { clientX: number }) => {
      if (!dragging) {
        return;
      }
      dragging = false;
      const moment = at(event);
      onDrag(undefined);
      if (moment !== undefined) {
        onPin(moment);
      }
    },
  };
};

// Where the left and right arrow keys move a pin on a track: a step of
// `stepMs` from the pin when it is on this track, else from the window's end,
// held to the window.
export const steppedPin = (
  key: string,
  { pinAt, stepMs, window }: { pinAt: number | undefined; stepMs: number; window: Window },
): number | undefined => {
  const direction = ({ ArrowLeft: -1, ArrowRight: 1 } as Record<string, number>)[key];
  if (direction === undefined) {
    return undefined;
  }
  const from = pinAt ?? window.to;
  return timeAtFraction(
    (from + direction * stepMs - window.from) / (window.to - window.from),
    window,
  );
};

// The vertical line at the pinned moment, in the selection color.
export function PinLine({ at, window }: { at: number; window: Window }) {
  const x = pinnedX(at, window);
  return x === undefined ? null : (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-y-0 z-10 w-0.5 -translate-x-1/2 bg-select"
      data-pin-line
      style={{ left: `${String(x)}%` }}
    />
  );
}

// A lane's track: dragging across it, or the arrow keys on it, pins a moment,
// and the pinned or dragged moment draws as a line over `children`, behind
// their plots' scale and limit labels. `pinAt` is
// the pin when it was set on this track, where the keys start from; `shownAt`
// is the line, which a pin on another lane or a drag anywhere also sets.
export function AxisTrack({
  children,
  className,
  label,
  onDrag,
  onPin,
  pinAt,
  shownAt,
  stepMs,
  window,
}: {
  children: ReactNode;
  className?: string;
  label: string;
  onDrag: (at: number | undefined) => void;
  onPin: (at: number) => void;
  pinAt: number | undefined;
  shownAt: number | undefined;
  stepMs: number;
  window: Window;
}) {
  const track = useRef<HTMLDivElement>(null);
  // The handlers keep the drag between renders; the latest props are read
  // through `props` so a re-render mid-drag does not end it.
  const props = useRef({ onDrag, onPin, window });
  props.current = { onDrag, onPin, window };
  const [pointer] = useState(() =>
    trackPointer({
      at: (event) => {
        const box = track.current?.getBoundingClientRect();
        return box === undefined || box.width === 0
          ? undefined
          : timeAtFraction((event.clientX - box.left) / box.width, props.current.window);
      },
      onDrag: (moment) => {
        props.current.onDrag(moment);
      },
      onPin: (moment) => {
        props.current.onPin(moment);
      },
    }),
  );
  const step = (event: KeyboardEvent) => {
    const at = steppedPin(event.key, { pinAt, stepMs, window });
    if (at !== undefined) {
      event.preventDefault();
      onPin(at);
    }
  };
  return (
    <div
      aria-label={label}
      className={cn(
        'relative min-w-0 cursor-col-resize touch-pan-y outline-none focus-visible:ring-2 focus-visible:ring-select',
        LABELS_OVER_MARKS,
        className,
      )}
      onKeyDown={step}
      ref={track}
      role="group"
      tabIndex={0}
      // Every handler trackPointer makes, so none is left unattached.
      {...pointer}
    >
      {children}
      {shownAt !== undefined && <PinLine at={shownAt} window={window} />}
    </div>
  );
}

// One bar per stretch of an agent Session, colored by Harness: a color that
// means nothing else. A stretch that began before the window starts at its
// left edge.
export function SessionStretches({
  height,
  stretches,
  window,
}: {
  height: number;
  stretches: readonly AxisStretch[];
  window: Window;
}) {
  return (
    <div aria-hidden="true" className="relative overflow-hidden" data-stretches style={{ height }}>
      {stretches.map((stretch) => {
        const { left, width } = spanBox({ end: stretch.endedAt, start: stretch.startedAt }, window);
        return (
          <div
            className="absolute inset-y-px min-w-[3px] rounded-[2px]"
            data-stretch={stretch.harness}
            key={`${stretch.harness}-${String(stretch.startedAt)}`}
            style={{
              backgroundColor: harnessColor(stretch.harness),
              left: `${String(left)}%`,
              width: `${String(width)}%`,
            }}
          />
        );
      })}
    </div>
  );
}

// A break needs about this much of the window to hold its words.
const BREAK_LABEL_PERCENT = { asleep: 14, missing: 12 } as const;

// Where a trace has no reading: missing Reports hatched, and known sleep
// shaded with a moon, each named in words at its foot, clear of a limit
// label, where it is wide enough. The trace's own line breaks at both.
export function AxisBreaks({
  breaks,
  timeZone,
  window,
}: {
  breaks: readonly AxisBreak[];
  timeZone: string | undefined;
  window: Window;
}) {
  return breaks.map((gap) => {
    const { left, width } = spanBox({ end: gap.to, start: gap.from }, window);
    const since =
      gap.kind === 'asleep' && timeZone !== undefined
        ? ` since ${formatWhen(gap.since, window.to, timeZone)}`
        : '';
    const words = gap.kind === 'missing' ? 'No Reports' : 'Asleep';
    return (
      <div
        className={cn(
          'pointer-events-none @container absolute inset-y-0 flex items-end justify-center overflow-hidden pb-0.5 text-xs text-muted-foreground',
          gap.kind === 'missing' ? 'missing-hatch' : 'bg-sleep-shade',
        )}
        data-break={gap.kind}
        key={`${gap.kind}-${String(gap.from)}`}
        style={{ left: `${String(left)}%`, width: `${String(width)}%` }}
      >
        {width >= BREAK_LABEL_PERCENT[gap.kind] ? (
          <span className="flex items-center gap-1.5 rounded-sm bg-card/80 px-1.5 whitespace-nowrap">
            {gap.kind === 'asleep' && <Moon aria-hidden="true" className="size-3" />}
            {words}
            {/* Only a break wide enough shows when the sleep began; a narrow
                plot names it without clipping the time. */}
            {since !== '' && <span className="sr-only @min-[11rem]:not-sr-only">{since}</span>}
          </span>
        ) : (
          <span className="sr-only">
            {words}
            {since}
          </span>
        )}
      </div>
    );
  });
}

// A faint rule at each tick between the ends, so a moment reads across lanes.
export function TickRules({ ticks, window }: { ticks: readonly Tick[]; window: Window }) {
  return ticks
    .filter(({ edge }) => edge === 'middle')
    .map((tick) => (
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 w-px bg-border/60"
        key={tick.at}
        style={{ left: `${String(xPercent(tick.at, window))}%` }}
      />
    ));
}
