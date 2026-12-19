import { Area, ComposedChart, Line, XAxis, YAxis } from 'recharts';

import { niceDomain } from '../lib/chart-scale.ts';
import { LEVEL_STROKE } from '../lib/conditions.ts';
import { memoryRows } from '../lib/detail.ts';
import type { Window } from '../lib/time.ts';
import type { MemoryBucket } from '../server/system-detail-types.ts';
import { PLOT_COLOR, PlotGradient, ScaledPlot, usePlotGradientId } from './plot-scale.tsx';
import { ChartContainer } from './ui/chart.tsx';
import type { ChartConfig } from './ui/chart.tsx';

const HEIGHT = 44;
const GIB = 1024 ** 3;
const NO_MARGIN = { bottom: 0, left: 0, right: 0, top: 0 };
const CONFIG = { used: { color: PLOT_COLOR, label: 'Memory used' } } satisfies ChartConfig;

// A GiB figure for the scale, whole from 10 up; the top label names the unit.
const gibLabel =
  (top: number) =>
  (value: number): string => {
    if (value === 0) {
      return '0';
    }
    const figure = value.toFixed(value >= 10 ? 0 : 1);
    return value === top ? `${figure} GiB` : figure;
  };

// Memory used per bucket, 5 minutes unless `bucketMs` says otherwise or
// `edges` lays a long range's (see bucketSpans), as a
// line over a gradient fill, with each bucket's low to high as a band when
// `band` asks for it, on a scale
// from 0 to the memory the System has, widened to a whole GiB from 10 GiB up
// and a tenth of one below, so every label states its position. With no
// bucket, the System's memory is unknown and the scale goes unlabelled.
// `limitPercent` draws the limit the Hub judges memory by, as a share of the
// memory the System has, not of the scale, which never ends below 1 GiB.
export function MemoryPlot({
  band = false,
  bucketMs,
  buckets,
  color = PLOT_COLOR,
  dash,
  edges,
  height = HEIGHT,
  limitPercent,
  scaleBeside = false,
  window,
}: {
  band?: boolean;
  bucketMs?: number;
  buckets: readonly MemoryBucket[];
  // The trace's color and dashes, as its key beside the plot draws them.
  color?: string;
  dash?: string | undefined;
  edges?: readonly number[] | undefined;
  height?: number;
  limitPercent?: number | undefined;
  scaleBeside?: boolean;
  window: Window;
}) {
  const fill = usePlotGradientId();
  const capacity = Math.max(0, ...buckets.map((bucket) => bucket.totalBytes / GIB));
  const total = Math.max(1, capacity);
  const domain = niceDomain([0, total], total >= 10 ? 1 : 0.1);
  return (
    <ScaledPlot
      beside={scaleBeside}
      domain={domain}
      format={gibLabel(domain[1])}
      height={height}
      labelled={buckets.length > 0}
      limits={
        limitPercent === undefined || buckets.length === 0
          ? []
          : [
              {
                color: LEVEL_STROKE.note,
                label: `${String(limitPercent)}% limit`,
                value: (capacity * limitPercent) / 100,
              },
            ]
      }
    >
      <PlotGradient color={color} id={fill} />
      <ChartContainer
        aria-label="Memory used"
        className="aspect-auto w-full"
        config={CONFIG}
        initialDimension={{ height, width: 1000 }}
        role="img"
        style={{ height }}
      >
        <ComposedChart
          accessibilityLayer={false}
          data={memoryRows(buckets, window, bucketMs, edges)}
          margin={NO_MARGIN}
        >
          <XAxis
            allowDataOverflow
            dataKey="t"
            domain={[window.from, window.to]}
            hide
            type="number"
          />
          <YAxis domain={domain} hide />
          <Area
            activeDot={false}
            dataKey="used"
            fill={`url(#${fill})`}
            isAnimationActive={false}
            stroke="none"
          />
          {band && (
            <Area
              activeDot={false}
              dataKey="band"
              fill={color}
              fillOpacity={0.16}
              isAnimationActive={false}
              stroke="none"
            />
          )}
          <Line
            activeDot={false}
            dataKey="used"
            dot={false}
            isAnimationActive={false}
            stroke={color}
            {...(dash === undefined ? {} : { strokeDasharray: dash })}
            strokeWidth={1.5}
          />
        </ComposedChart>
      </ChartContainer>
    </ScaledPlot>
  );
}
