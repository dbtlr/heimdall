import { Area, ComposedChart, Line, XAxis, YAxis } from 'recharts';

import { niceDomain } from '../lib/chart-scale.ts';
import { loadRows } from '../lib/detail.ts';
import type { Window } from '../lib/time.ts';
import type { LoadBucket } from '../server/system-detail-types.ts';
import { PLOT_COLOR, PlotGradient, ScaledPlot, usePlotGradientId } from './plot-scale.tsx';
import { ChartContainer } from './ui/chart.tsx';
import type { ChartConfig } from './ui/chart.tsx';

// The latest reported logical core count, used by the note and reference line.
export const coreCountNote = (cores: number): string =>
  `${String(cores)} ${cores === 1 ? 'core' : 'cores'} now`;

const NO_MARGIN = { bottom: 0, left: 0, right: 0, top: 0 };
const CONFIG = { value: { color: PLOT_COLOR, label: 'Load' } } satisfies ChartConfig;

// The scale's top: the highest load over the window, or the highest band
// with `band`, or the known core count, widened so its top, middle, and
// bottom are whole numbers, and never under 2.
export const loadDomain = (buckets: readonly LoadBucket[], cores?: number, band = false) => {
  const high = Math.max(
    2,
    cores ?? 0,
    ...buckets.map((bucket) => (band ? bucket.high : bucket.value)),
  );
  return niceDomain([0, high], high > 10 ? 5 : 1);
};

// The 1-minute load average per bucket, 5 minutes unless `bucketMs` says
// otherwise or `edges` lays a long range's, as a line over a gradient fill on a scale from 0, with each
// bucket's low to high as a band when `band` asks for it. A gap in the Vitals
// is a break in the line.
export function LoadPlot({
  band = false,
  bucketMs,
  buckets,
  edges,
  cores,
  height,
  scaleBeside = false,
  window,
}: {
  band?: boolean;
  bucketMs?: number;
  buckets: readonly LoadBucket[];
  edges?: readonly number[] | undefined;
  cores?: number | undefined;
  height: number;
  scaleBeside?: boolean;
  window: Window;
}) {
  const fill = usePlotGradientId();
  const domain = loadDomain(buckets, cores, band);
  return (
    <ScaledPlot
      beside={scaleBeside}
      domain={domain}
      format={(value) => String(value)}
      height={height}
      labelled={buckets.length > 0 || cores !== undefined}
      limits={
        cores === undefined
          ? []
          : [
              {
                color: 'var(--muted-foreground)',
                label: coreCountNote(cores),
                value: cores,
              },
            ]
      }
    >
      <PlotGradient color={PLOT_COLOR} id={fill} />
      <ChartContainer
        aria-label="Load, 1 minute"
        className="aspect-auto w-full"
        config={CONFIG}
        initialDimension={{ height, width: 1000 }}
        role="img"
        style={{ height }}
      >
        <ComposedChart
          accessibilityLayer={false}
          data={loadRows(buckets, window, bucketMs, edges)}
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
            dataKey="value"
            fill={`url(#${fill})`}
            isAnimationActive={false}
            stroke="none"
          />
          {band && (
            <Area
              activeDot={false}
              dataKey="band"
              fill={PLOT_COLOR}
              fillOpacity={0.16}
              isAnimationActive={false}
              stroke="none"
            />
          )}
          <Line
            activeDot={false}
            dataKey="value"
            dot={false}
            isAnimationActive={false}
            stroke={PLOT_COLOR}
            strokeWidth={1.5}
          />
        </ComposedChart>
      </ChartContainer>
    </ScaledPlot>
  );
}
