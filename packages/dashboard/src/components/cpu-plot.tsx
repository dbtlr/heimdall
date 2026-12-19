import { Area, ComposedChart, Line, XAxis, YAxis } from 'recharts';

import { spanHolding } from '../lib/bucket-edges.ts';
import { cpuSeries } from '../lib/lane.ts';
import { clockSpan } from '../lib/phrase.ts';
import { formatBucket } from '../lib/time.ts';
import type { Window } from '../lib/time.ts';
import type { CpuBucket } from '../server/fleet-overview-types.ts';
import { InZone, PhraseText } from './date-time.tsx';
import {
  PERCENT_DOMAIN,
  PLOT_COLOR,
  PlotGradient,
  ScaledPlot,
  usePlotGradientId,
} from './plot-scale.tsx';
import type { PlotLimit } from './plot-scale.tsx';
import { ChartContainer, ChartTooltip } from './ui/chart.tsx';
import type { ChartConfig } from './ui/chart.tsx';

const BUCKET_MS = 5 * 60_000;
const NO_MARGIN = { bottom: 0, left: 0, right: 0, top: 0 };
const CONFIG = { average: { color: PLOT_COLOR, label: 'CPU busy' } } satisfies ChartConfig;

const percent = (value: number) => `${String(Math.round(value))}%`;

// The tooltip for the hovered bucket, named by its clock span, or over a long
// range, whose buckets are the `edges`, by its date as well.
function BucketTooltip({
  active,
  bucketMs,
  buckets,
  edges,
  label,
}: {
  active?: boolean | undefined;
  bucketMs: number;
  buckets: readonly CpuBucket[];
  edges: readonly number[] | undefined;
  label?: number | string | undefined;
}) {
  const endOf = (t: number) =>
    (edges === undefined ? undefined : spanHolding(edges, t)?.end) ?? t + bucketMs;
  const bucket =
    typeof label === 'number'
      ? buckets.find((found) => found.t <= label && label <= endOf(found.t))
      : undefined;
  if (active !== true || bucket === undefined) {
    return null;
  }
  const end = endOf(bucket.t);
  return (
    <div className="rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md">
      <p className="text-muted-foreground">
        {edges === undefined ? (
          <PhraseText phrase={clockSpan(bucket.t, end)} />
        ) : (
          <InZone>{(timeZone) => formatBucket(bucket.t, end, timeZone)}</InZone>
        )}
      </p>
      <p>
        CPU {percent(bucket.average)}, low {percent(bucket.low)}, high {percent(bucket.high)}
      </p>
    </div>
  );
}

// A System's CPU busy over the window on a 0 to 100% scale: each bucket's low
// to high as a band, the average as a line over a gradient fill. The x axis is
// the window, so every lane lines up, and a gap in the Vitals is a break in
// the line. Over a long range the buckets run between the `edges`.
export function CpuPlot({
  bucketMs = BUCKET_MS,
  buckets,
  color = PLOT_COLOR,
  edges,
  height = 46,
  limits = [],
  label,
  scaleBeside = false,
  window,
}: {
  bucketMs?: number;
  buckets: readonly CpuBucket[];
  // The trace's color: neutral unless a CPU Condition gives it its level's.
  color?: string | undefined;
  edges?: readonly number[] | undefined;
  height?: number;
  limits?: readonly PlotLimit[];
  label: string;
  scaleBeside?: boolean;
  window: Window;
}) {
  const fill = usePlotGradientId();
  return (
    <ScaledPlot beside={scaleBeside} domain={PERCENT_DOMAIN} height={height} limits={limits}>
      <PlotGradient color={color} id={fill} />
      <ChartContainer
        aria-label={label}
        className="aspect-auto w-full"
        config={CONFIG}
        initialDimension={{ height, width: 1000 }}
        role="img"
        style={{ height }}
      >
        <ComposedChart
          accessibilityLayer={false}
          data={cpuSeries(buckets, bucketMs, edges)}
          margin={NO_MARGIN}
        >
          <XAxis
            allowDataOverflow
            dataKey="t"
            domain={[window.from, window.to]}
            hide
            type="number"
          />
          <YAxis allowDataOverflow domain={PERCENT_DOMAIN} hide />
          <ChartTooltip
            content={({ active, label: at }) => (
              <BucketTooltip
                active={active}
                bucketMs={bucketMs}
                buckets={buckets}
                edges={edges}
                label={at}
              />
            )}
          />
          <Area
            activeDot={false}
            dataKey="average"
            fill={`url(#${fill})`}
            isAnimationActive={false}
            stroke="none"
          />
          <Area
            activeDot={false}
            dataKey="band"
            fill={color}
            fillOpacity={0.16}
            isAnimationActive={false}
            stroke="none"
          />
          <Line
            activeDot={false}
            dataKey="average"
            dot={false}
            isAnimationActive={false}
            stroke={color}
            strokeWidth={1.5}
          />
        </ComposedChart>
      </ChartContainer>
    </ScaledPlot>
  );
}
