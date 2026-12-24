import type { ReactNode } from 'react';

import {
  cpuDomain,
  latestCpuText,
  rssDomain,
  scaleLabel,
  usageBucketWords,
  usageRows,
  usageTrack,
} from '../lib/collector-usage.ts';
import type { UsagePoint } from '../lib/collector-usage.ts';
import { agoText } from '../lib/hub-passes.ts';
import { sizeText } from '../lib/size.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import { cn } from '../lib/utils.ts';
import type { CollectorUsage } from '../server/collector-usage-types.ts';
import type { CollectorRow } from '../server/collectors-types.ts';
import { QUIET_AFTER_MS } from '../server/fleet-overview-types.ts';
import { AxisBreaks, TickRules } from './axis-track.tsx';
import { MEMORY_DASH } from './cpu-memory-plot.tsx';
import { PEAK_DASH, PeakPlot } from './peak-plot.tsx';
import { PLOT_COLOR } from './plot-scale.tsx';
import { RangePicker } from './range-picker.tsx';
import { BreakKey, KeyMark } from './system-chart-groups.tsx';
import type { TrackFrame } from './system-chart-groups.tsx';
import { TimeAxis } from './time-axis.tsx';

const MIB = 1024 ** 2;
const MEMORY_COLOR = 'var(--series-1)';
const PLOT_HEIGHT = 56;

// A lane in a narrow section is its name and latest sample over the plot;
// once the section is 40rem wide, the name, the plot with its scale in the
// gutter, then the latest sample. The section's width decides, not the
// screen's, so the desktop inspector's narrow card keeps a wide plot.
const LANE =
  'grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 @min-[40rem]:grid-cols-[7.5rem_minmax(0,1fr)_5.5rem]';
const PLOT_CELL =
  'col-span-2 pl-12 @min-[40rem]:col-span-1 @min-[40rem]:col-start-2 @min-[40rem]:row-start-1';

// The latest sample's value and what it is, beside its lane: never a bucket
// average, and aged once it is no longer current.
function Latest({ at, now, value }: { at: number | undefined; now: number; value: string }) {
  if (at === undefined) {
    return (
      <p className="text-right text-xs text-muted-foreground @min-[40rem]:col-start-3 @min-[40rem]:row-start-1">
        No sample kept
      </p>
    );
  }
  return (
    <p className="text-right @min-[40rem]:col-start-3 @min-[40rem]:row-start-1" data-latest>
      <b className="block text-[15px] font-semibold tabular-nums">{value}</b>
      <span className="text-xs text-muted-foreground">
        latest sample{now - at > QUIET_AFTER_MS ? `, ${agoText(at, now)}` : ''}
      </span>
    </p>
  );
}

// One lane: its name and unit, its plot on the shared axis with the breaks
// and tick rules under it, and the latest sample.
function Lane({
  children,
  latest,
  name,
  track,
  unit,
}: {
  children: ReactNode;
  latest: ReactNode;
  name: string;
  track: TrackFrame;
  unit: string;
}) {
  return (
    <div className={cn(LANE, 'items-center gap-y-1 py-1.5')}>
      <p className="text-[13px] @min-[40rem]:row-start-1">
        <b className="block font-semibold">{name}</b>
        <span className="text-xs text-muted-foreground">{unit}</span>
      </p>
      {latest}
      <div className={PLOT_CELL}>
        <div className="relative">
          <TickRules ticks={track.ticks} window={track.window} />
          <AxisBreaks breaks={track.breaks} timeZone={track.timeZone} window={track.window} />
          {children}
        </div>
      </div>
    </div>
  );
}

function KeyItem({ children, mark }: { children: ReactNode; mark: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      {mark}
      {children}
    </span>
  );
}

function Heading({ children }: { children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 px-4 pt-1 sm:px-[var(--inset,1.25rem)]">
      <h3 className="py-2 text-sm font-semibold">Collector process</h3>
      {children}
    </div>
  );
}

// The Collector's own CPU and resident memory over the range the URL names,
// on one time axis: each bucket's average and its highest sample, breaks
// where no Report arrived and the known sleep, and the latest sample beside
// each lane. It is Heimdall's own use, never the whole System's Vitals.
export function CollectorUsageSection({
  row,
  usage,
}: {
  row: CollectorRow;
  usage: CollectorUsage;
}) {
  const timeZone = useTimeZone();
  if (!usage.sampled) {
    return (
      <section aria-label="Collector process" className="pb-3" data-collector-usage>
        <Heading />
        <p className="px-4 text-sm text-muted-foreground sm:px-[var(--inset,1.25rem)]">
          No accepted samples yet.
        </p>
      </section>
    );
  }
  const track = usageTrack(usage, row, timeZone);
  const { buckets, latest } = usage;
  const layout = { bucketMs: usage.bucketMs, edges: usage.edges, window: track.window };
  const cpu = usageRows(buckets, (b) => [b.cpuAverage, b.cpuHigh], layout);
  const rss: UsagePoint[] = usageRows(
    buckets,
    (b) => [b.rssAverage / MIB, b.rssHigh / MIB],
    layout,
  );
  const [cpuScale, rssScale] = [cpuDomain(buckets, latest), rssDomain(buckets, latest)];
  const width = usageBucketWords(usage.range);
  const cores =
    usage.cpuCores === undefined
      ? '% of all cores'
      : `% of all ${String(usage.cpuCores)} ${usage.cpuCores === 1 ? 'core' : 'cores'}`;
  return (
    <section aria-label="Collector process" className="@container pb-3" data-collector-usage>
      <Heading>
        <RangePicker current={usage.range} named={false} />
      </Heading>
      <p className="px-4 text-xs text-muted-foreground sm:px-[var(--inset,1.25rem)]">
        Heimdall’s own use, not the whole System. {width} buckets.
      </p>
      <div className="px-4 pt-1 sm:px-[var(--inset,1.25rem)]">
        <Lane
          latest={
            <Latest
              at={latest?.t}
              now={usage.to}
              value={latest === undefined ? '' : latestCpuText(latest.cpuPercent)}
            />
          }
          name="CPU"
          track={track}
          unit={cores}
        >
          <PeakPlot
            color={PLOT_COLOR}
            domain={cpuScale}
            format={scaleLabel(cpuScale[1], '%')}
            height={PLOT_HEIGHT}
            label={`Collector CPU, ${cores}: ${width} averages and highest samples`}
            points={cpu}
            window={track.window}
          />
        </Lane>
        <Lane
          latest={
            <Latest
              at={latest?.t}
              now={usage.to}
              value={latest === undefined ? '' : sizeText(latest.rssBytes)}
            />
          }
          name="Resident memory"
          track={track}
          unit="MiB"
        >
          <PeakPlot
            color={MEMORY_COLOR}
            dash={MEMORY_DASH}
            domain={rssScale}
            format={scaleLabel(rssScale[1], ' MiB')}
            height={PLOT_HEIGHT}
            label={`Collector resident memory in MiB: ${width} averages and highest samples`}
            points={rss}
            window={track.window}
          />
        </Lane>
        <div className={LANE}>
          <div className={cn(PLOT_CELL, 'min-w-0')}>
            <TimeAxis bare compact ticks={track.ticks} window={track.window} />
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <KeyItem mark={<KeyMark color={PLOT_COLOR} />}>CPU, {width} average</KeyItem>
          <KeyItem mark={<KeyMark color={PLOT_COLOR} dash={PEAK_DASH} />}>Highest sample</KeyItem>
          <KeyItem mark={<KeyMark color={MEMORY_COLOR} dash={MEMORY_DASH} />}>
            Resident memory
          </KeyItem>
          <BreakKey breaks={track.breaks} />
        </div>
      </div>
    </section>
  );
}
