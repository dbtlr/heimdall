import type { ConditionLevel } from '@heimdall/schema';
import { Moon } from 'lucide-react';
import type { ReactNode } from 'react';

import { axisBreaks } from '../lib/axis-breaks.ts';
import type { AxisBreak } from '../lib/axis-breaks.ts';
import { axisTicks } from '../lib/axis.ts';
import type { Tick } from '../lib/axis.ts';
import { LEVEL_STROKE } from '../lib/conditions.ts';
import { formatGiB } from '../lib/detail.ts';
import { isAsleep } from '../lib/fleet.ts';
import { LANE_GRID } from '../lib/layout.ts';
import {
  coresWords,
  cpuWords,
  harnessLanes,
  holdingBucket,
  laneCores,
  memoryWords,
  sessionsAt,
} from '../lib/system-readings.ts';
import type { Buckets, HarnessLane } from '../lib/system-readings.ts';
import type { ChartLayout } from '../lib/system-search.ts';
import type { Window } from '../lib/time.ts';
import { cn } from '../lib/utils.ts';
import type { SystemDetail } from '../server/system-detail-types.ts';
import { AxisBreaks, TickRules } from './axis-track.tsx';
import { CpuMemoryPlot, MEMORY_DASH } from './cpu-memory-plot.tsx';
import { CpuPlot } from './cpu-plot.tsx';
import { DetailTrack, useAxisMoment } from './detail-track.tsx';
import { MemoryPlot } from './memory-plot.tsx';
import { ExclusiveChoice } from './patterns/exclusive-choice.tsx';
import { PLOT_COLOR } from './plot-scale.tsx';
import type { PlotLimit } from './plot-scale.tsx';
import { processDomain, ProcessPlot } from './process-plot.tsx';

// Where a group's plots sit: `card`, the wide page's card, puts each plot's
// scale in the gutter left of it under a heading; `rows`, the phone's tabs,
// keeps the label column of the rows around it, with the scale over the plot.
export type ChartFrame = 'card' | 'rows';

// The wide card's gutter, which every chart on its axis keeps, so they share
// one x-extent. The card widens it over the long ranges.
export const GUTTER = 'pl-[var(--chart-gutter,3.5rem)]';

// The two layouts each group offers, in the order they read.
const LAYOUTS = [
  { label: 'Separate', value: 'separate' },
  { label: 'Overlay', value: 'overlay' },
] as const;

// The dashes each Harness's lines take on the overlay, and their key's.
const HARNESS_DASH: Record<string, string | undefined> = {
  antigravity: '2 3',
  'claude-code': undefined,
  codex: '7 3',
};
const OTHER_DASH = '4 2 1 2';
export const harnessDash = (harness: string): string | undefined =>
  harness in HARNESS_DASH ? HARNESS_DASH[harness] : OTHER_DASH;

// What the shared axis needs to draw a track: its window, where the Hub has
// no reading, and the tick rules that carry a moment across the lanes.
export type TrackFrame = {
  breaks: readonly AxisBreak[];
  ticks: readonly Tick[];
  timeZone: string | undefined;
  window: Window;
};

// A line in a key: a short stroke with the trace's color and dashes.
export function KeyMark({ color, dash }: { color: string; dash?: string | undefined }) {
  return (
    <svg aria-hidden="true" className="inline-block h-2 w-5 flex-none" viewBox="0 0 20 8">
      <line stroke={color} strokeDasharray={dash} strokeWidth={3} x1={0} x2={20} y1={4} y2={4} />
    </svg>
  );
}

// What a reading says in a break: why the Hub has none there.
const BREAK_WORDS = { asleep: 'Asleep', missing: 'No Reports' } as const;

// The break holding `at`; one reaching the window's end holds that end too,
// where End pins.
const breakAt = (breaks: readonly AxisBreak[], at: number, end: number) =>
  breaks.find((gap) => gap.from <= at && (at < gap.to || (at === end && gap.to === end)))?.kind;

// A series' reading at the moment the axis shows, worded by `read`: its
// bucket's reading when it has one, "No reading" when `read` gives null for a
// bucket sampled too seldom to measure, else a break's reason inside one, else
// `none`, and nothing with no moment.
function Reading({
  none = '—',
  read,
  track,
}: {
  none?: string | undefined;
  read: (at: number) => string | null | undefined;
  track: TrackFrame;
}) {
  const at = useAxisMoment();
  if (at === undefined) {
    return null;
  }
  const reading = read(at);
  const words = reading === null ? undefined : reading;
  const gap = reading === undefined ? breakAt(track.breaks, at, track.window.to) : undefined;
  const missing = gap === undefined ? none : BREAK_WORDS[gap];
  return (
    <span
      className={cn(
        'text-right text-[13px] tabular-nums',
        words === undefined ? 'text-muted-foreground' : 'font-semibold text-foreground',
      )}
      data-reading
    >
      {words ?? (reading === null ? 'No reading' : missing)}
    </span>
  );
}

// One series' key: its mark and name, with its reading at the right.
function Key({
  children,
  color,
  dash,
  none,
  read,
  track,
}: {
  children: ReactNode;
  color: string;
  dash?: string | undefined;
  none?: string | undefined;
  read: (at: number) => string | null | undefined;
  track: TrackFrame;
}) {
  return (
    <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-3">
      <span className="flex items-center gap-1.5 text-[13px] font-semibold">
        <KeyMark color={color} dash={dash} />
        {children}
      </span>
      <Reading none={none} read={read} track={track} />
    </div>
  );
}

// A group's heading, a note on what it shows, and its layout choice.
function GroupHead({
  label,
  layout,
  note,
  onLayout,
  title,
}: {
  label: string;
  layout: ChartLayout;
  note?: string | undefined;
  onLayout: (layout: ChartLayout) => void;
  title: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4">
      <h2 className="text-[13px]">
        <b className="font-semibold">{title}</b>
        {note !== undefined && note !== '' && (
          <span className="block text-xs text-muted-foreground sm:inline"> {note}</span>
        )}
      </h2>
      <ExclusiveChoice label={label} onChange={onLayout} options={LAYOUTS} value={layout} />
    </div>
  );
}

// A plot on the shared axis, with the breaks and tick rules under it: in the
// card's gutter, or beside the keys in the rows' label column.
function Track({
  children,
  frame,
  keys,
  track,
}: {
  children: ReactNode;
  frame: ChartFrame;
  keys: ReactNode;
  track: TrackFrame;
}) {
  const plot = (
    <DetailTrack>
      <TickRules ticks={track.ticks} window={track.window} />
      <AxisBreaks breaks={track.breaks} timeZone={track.timeZone} window={track.window} />
      {children}
    </DetailTrack>
  );
  return frame === 'card' ? (
    <div className="mt-1.5">
      {keys}
      <div className={cn(GUTTER, 'mt-1')}>{plot}</div>
    </div>
  ) : (
    <div className={cn(LANE_GRID, 'py-1.5')}>
      <div className="min-w-0">{keys}</div>
      {plot}
    </div>
  );
}

// Each resource's limit as the Hub judges it, named for its resource, or one
// line for both when they are the same.
const overlayLimits = (limits: SystemDetail['limitPercent']): PlotLimit[] => {
  if (limits === undefined) {
    return [];
  }
  const color = LEVEL_STROKE.note;
  return limits.cpu === limits.memory
    ? [{ color, label: `CPU and memory ${String(limits.cpu)}% limit`, value: limits.cpu }]
    : [
        { color, label: `CPU ${String(limits.cpu)}% limit`, value: limits.cpu },
        { color, label: `Memory ${String(limits.memory)}% limit`, value: limits.memory },
      ];
};

// CPU busy and memory used on the shared axis, overlaid on one percent scale
// by default or each on its own, CPU in percent and memory in GiB. Each trace
// takes its own resource's Condition color, else CPU the neutral plot color
// and memory the first series color, and the keys read both at the moment the
// axis shows. `note` says how the buckets were made.
export function CpuMemoryGroup({
  colors,
  detail,
  frame,
  heights,
  layout,
  note,
  onLayout,
  track,
}: {
  colors: { cpu: string; memory: string };
  detail: SystemDetail;
  frame: ChartFrame;
  heights: { overlay: number; separate: [number, number] };
  layout: ChartLayout;
  note?: string | undefined;
  onLayout: (layout: ChartLayout) => void;
  track: TrackFrame;
}) {
  const { bucketMs, cpu, edges, limitPercent, memory } = detail;
  const buckets: Buckets = { bucketMs, edges };
  const beside = frame === 'card';
  const cpuKey = (
    <Key
      track={track}
      color={colors.cpu}
      read={(at) => {
        const bucket = holdingBucket(cpu, at, buckets);
        return bucket === undefined ? undefined : cpuWords(bucket);
      }}
    >
      CPU busy
    </Key>
  );
  const memoryKey = (
    <Key
      track={track}
      color={colors.memory}
      dash={MEMORY_DASH}
      read={(at) => {
        const bucket = holdingBucket(memory, at, buckets);
        return bucket === undefined ? undefined : memoryWords(bucket);
      }}
    >
      Memory used
    </Key>
  );
  const total = detail.latest?.memoryTotalBytes;
  return (
    <section aria-label="CPU and memory" data-chart-group="cpu-memory" data-layout={layout}>
      <GroupHead
        label="CPU and memory layout"
        layout={layout}
        note={[
          note,
          ...(layout === 'separate' && total !== undefined ? [`of ${formatGiB(total)} GiB`] : []),
        ]
          .filter((part) => part !== undefined && part !== '')
          .join(' · ')}
        onLayout={onLayout}
        title="CPU and memory"
      />
      {layout === 'overlay' ? (
        <Track
          frame={frame}
          keys={
            <>
              {cpuKey}
              {memoryKey}
            </>
          }
          track={track}
        >
          <CpuMemoryPlot
            bucketMs={bucketMs}
            colors={colors}
            cpu={cpu}
            edges={edges}
            height={heights.overlay}
            limits={overlayLimits(limitPercent)}
            memory={memory}
            scaleBeside={beside}
            window={track.window}
          />
          {cpu.length === 0 && memory.length === 0 && <NoReadings />}
        </Track>
      ) : (
        <>
          <Track frame={frame} keys={cpuKey} track={track}>
            <CpuPlot
              bucketMs={bucketMs}
              buckets={cpu}
              color={colors.cpu}
              edges={edges}
              height={heights.separate[0]}
              label="CPU busy"
              limits={
                limitPercent === undefined
                  ? []
                  : [
                      {
                        color: LEVEL_STROKE.note,
                        label: `${String(limitPercent.cpu)}% limit`,
                        value: limitPercent.cpu,
                      },
                    ]
              }
              scaleBeside={beside}
              window={track.window}
            />
            {cpu.length === 0 && <NoReadings />}
          </Track>
          <Track frame={frame} keys={memoryKey} track={track}>
            <MemoryPlot
              band={edges !== undefined}
              bucketMs={bucketMs}
              buckets={memory}
              color={colors.memory}
              dash={MEMORY_DASH}
              edges={edges}
              height={heights.separate[1]}
              limitPercent={limitPercent?.memory}
              scaleBeside={beside}
              window={track.window}
            />
            {memory.length === 0 && <NoReadings />}
          </Track>
        </>
      )}
    </section>
  );
}

// Said over a plot with no bucket in the range, so an empty plot never reads
// as zero.
function NoReadings() {
  return (
    <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-[13px] text-muted-foreground">
      No Vitals in this range
    </p>
  );
}

// One Harness's key: its name and dashes, and its cores at the moment.
function HarnessKey({
  buckets,
  dashed,
  lane,
  track,
}: {
  buckets: Buckets;
  dashed: boolean;
  lane: HarnessLane;
  track: TrackFrame;
}) {
  return (
    <Key
      track={track}
      color={lane.color}
      dash={dashed ? harnessDash(lane.harness) : undefined}
      none="No process"
      read={(at) => {
        const reading = laneCores(lane, at, buckets);
        return reading === undefined || reading === null ? reading : coresWords(reading);
      }}
    >
      {lane.label}
    </Key>
  );
}

// The CPU cores each Harness's process trees kept busy, in a labelled lane per
// Harness by default, or overlaid with each Harness's own dashes; every lane
// shares one scale in cores, so a taller line is a busier Harness. A process
// running beside a spike shares its time, not necessarily its cause.
export function HarnessGroup({
  detail,
  frame,
  layout,
  note,
  onLayout,
  track,
}: {
  detail: SystemDetail;
  frame: ChartFrame;
  layout: ChartLayout;
  note?: string | undefined;
  onLayout: (layout: ChartLayout) => void;
  track: TrackFrame;
}) {
  const { bucketMs, edges, processes } = detail;
  const buckets: Buckets = { bucketMs, edges };
  const lanes = harnessLanes(processes);
  const domain = processDomain(processes);
  const scale = `0–${String(domain[1])} ${domain[1] === 1 ? 'core' : 'cores'}`;
  const beside = frame === 'card';
  return (
    <section aria-label="Harness processes" data-chart-group="harnesses" data-layout={layout}>
      <GroupHead
        label="Harness process layout"
        layout={layout}
        note={[
          `CPU cores per process tree, ${layout === 'separate' ? `${scale} on every lane` : scale}`,
          note,
        ]
          .filter((part) => part !== undefined && part !== '')
          .join(' · ')}
        onLayout={onLayout}
        title="Harness processes"
      />
      {lanes.length === 0 && (
        <p className="py-2 text-[13px] text-muted-foreground">No Harness process in this range.</p>
      )}
      {lanes.length > 0 && layout === 'separate'
        ? lanes.map((lane) => (
            <div data-harness-lane={lane.harness} key={lane.harness}>
              <Track
                frame={frame}
                keys={<HarnessKey buckets={buckets} dashed={false} lane={lane} track={track} />}
                track={track}
              >
                <ProcessPlot
                  bucketMs={bucketMs}
                  domain={domain}
                  edges={edges}
                  height={46}
                  label={`${lane.label}: CPU cores per process tree`}
                  processes={lane.processes}
                  scaleBeside={beside}
                  window={track.window}
                />
              </Track>
            </div>
          ))
        : lanes.length > 0 && (
            <Track
              frame={frame}
              keys={lanes.map((lane) => (
                <HarnessKey buckets={buckets} dashed key={lane.harness} lane={lane} track={track} />
              ))}
              track={track}
            >
              <ProcessPlot
                bucketMs={bucketMs}
                dash={harnessDash}
                domain={domain}
                edges={edges}
                filled={false}
                height={120}
                label="CPU cores per Harness process tree, overlaid"
                processes={processes}
                scaleBeside={beside}
                window={track.window}
              />
            </Track>
          )}
    </section>
  );
}

// The track frame of a System's page: its window, the breaks in its Vitals,
// where only the quiet time after a paired, sleeping System last reported is
// sleep, and the ticks of its range in the viewer's zone, none before the
// zone is known.
export const systemTrack = (detail: SystemDetail, timeZone: string | undefined): TrackFrame => {
  const window = { from: detail.from, to: detail.to };
  return {
    breaks: axisBreaks(detail.gaps, {
      asleepSince: detail.paired && isAsleep(detail, detail.now) ? detail.lastSeenAt : undefined,
      window,
    }),
    ticks: timeZone === undefined ? [] : axisTicks(detail.range, window, timeZone),
    timeZone,
    window,
  };
};

// The color of each trace: its own resource's open Condition, never the
// System's worst, else CPU the neutral plot color and memory the first series.
export const resourceColors = (
  levels: Partial<Record<'cpu' | 'memory', ConditionLevel>>,
): { cpu: string; memory: string } => ({
  cpu: levels.cpu === undefined ? PLOT_COLOR : LEVEL_STROKE[levels.cpu],
  memory: levels.memory === undefined ? 'var(--series-1)' : LEVEL_STROKE[levels.memory],
});

// A key to the breaks drawn across the tracks: missing Reports hatched, and
// known sleep shaded with a moon, each only when the range holds one.
export function BreakKey({ breaks }: { breaks: readonly AxisBreak[] }) {
  const missing = breaks.filter(({ kind }) => kind === 'missing').length;
  const asleep = breaks.some(({ kind }) => kind === 'asleep');
  if (missing === 0 && !asleep) {
    return null;
  }
  return (
    <span className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
      {missing > 0 && (
        <span className="flex items-center gap-1.5">
          <i aria-hidden="true" className="missing-hatch inline-block h-2.5 w-4 border" />
          No Reports{missing > 1 ? `, ${String(missing)} times` : ''}
        </span>
      )}
      {asleep && (
        <span className="flex items-center gap-1.5">
          <i aria-hidden="true" className="inline-block h-2.5 w-4 border bg-sleep-shade" />
          <Moon aria-hidden="true" className="size-3" />
          Asleep
        </span>
      )}
    </span>
  );
}

// How many Sessions had a stretch in the 5-minute bucket holding the moment
// the axis shows, beside the Sessions chart, as the CPU reading reads that
// bucket; they share the time with any load, not necessarily its cause.
export function SessionsReading({
  bucketMs,
  sessions,
}: {
  bucketMs: number;
  sessions: SystemDetail['sessions'];
}) {
  const at = useAxisMoment();
  if (at === undefined) {
    return null;
  }
  const count = sessionsAt(sessions, at, { bucketMs });
  const minutes = String(Math.round(bucketMs / 60_000));
  return (
    <span className="text-[13px] font-semibold tabular-nums" data-reading>
      {`${count === 0 ? 'None' : String(count)} in these ${minutes} minutes`}
    </span>
  );
}
