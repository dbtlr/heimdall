import { Area, ComposedChart, Line, XAxis, YAxis } from 'recharts';

import { niceDomain } from '../lib/chart-scale.ts';
import type { Domain } from '../lib/chart-scale.ts';
import { processRows } from '../lib/detail.ts';
import { harnessColor } from '../lib/lane.ts';
import type { Window } from '../lib/time.ts';
import type { ProcessSeries } from '../server/system-detail-types.ts';
import { PlotGradient, ScaledPlot, usePlotGradientId } from './plot-scale.tsx';
import { ChartContainer } from './ui/chart.tsx';

const HEIGHT = 60;

// The dashes of a process's line, for the overlay that asks for them.
const dashOf = (dash: ((harness: string) => string | undefined) | undefined, harness: string) => {
  const pattern = dash?.(harness);
  return pattern === undefined ? {} : { strokeDasharray: pattern };
};

const hasReading = (processes: readonly ProcessSeries[]) =>
  processes.some((process) => process.points.some((point) => point.cores !== null));

// The scale of `processes`: 0 to the busiest reading, at least a core, widened
// to a tenth of one so every label states its position.
export const processDomain = (processes: readonly ProcessSeries[]): Domain => {
  const readings = processes.flatMap((process) =>
    process.points.flatMap((point) => (point.cores === null ? [] : [point.cores])),
  );
  return niceDomain([0, Math.max(1, ...readings)], 0.1);
};
const NO_MARGIN = { bottom: 0, left: 0, right: 0, top: 0 };

// A cores figure for the scale, to one decimal; the top label names the unit.
const coresLabel =
  (top: number) =>
  (value: number): string => {
    const figure = String(Math.round(value * 10) / 10);
    return value === top ? `${figure} ${figure === '1' ? 'core' : 'cores'}` : figure;
  };

// The CPU cores each Harness process tree kept busy per bucket, 5 minutes
// unless `bucketMs` says otherwise or `edges` lays a long range's, one line
// per process in its Harness's color over a gradient fill, on a scale from 0 to the busiest, widened to a
// tenth of a core so every label states its position. With no reading, the
// scale goes unlabelled. `scaleBeside` draws the scale in the gutter left of it.
// Lanes that compare Harnesses pass one `domain`, so every lane shares a
// scale; an overlay passes `dash` to tell each Harness's lines apart without
// color and leaves out the fills, which would hide each other.
export function ProcessPlot({
  bucketMs,
  dash,
  domain: shared,
  edges,
  filled = true,
  height = HEIGHT,
  label = 'CPU cores per Harness process',
  processes,
  scaleBeside = false,
  window,
}: {
  bucketMs?: number;
  dash?: ((harness: string) => string | undefined) | undefined;
  domain?: Domain | undefined;
  edges?: readonly number[] | undefined;
  filled?: boolean;
  height?: number;
  label?: string;
  processes: readonly ProcessSeries[];
  scaleBeside?: boolean;
  window: Window;
}) {
  const fill = usePlotGradientId();
  const domain = shared ?? processDomain(processes);
  return (
    <ScaledPlot
      beside={scaleBeside}
      domain={domain}
      format={coresLabel(domain[1])}
      height={height}
      labelled={hasReading(processes)}
    >
      {processes.map((process) => (
        <PlotGradient
          color={harnessColor(process.harness)}
          id={`${fill}-${String(process.processId)}`}
          key={process.processId}
        />
      ))}
      <ChartContainer
        aria-label={label}
        className="aspect-auto w-full"
        config={{}}
        initialDimension={{ height, width: 1000 }}
        role="img"
        style={{ height }}
      >
        <ComposedChart
          accessibilityLayer={false}
          data={processRows(processes, window, bucketMs, edges)}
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
          {filled &&
            processes.map((process) => (
              <Area
                activeDot={false}
                dataKey={`p${String(process.processId)}`}
                fill={`url(#${fill}-${String(process.processId)})`}
                fillOpacity={0.6}
                isAnimationActive={false}
                key={`fill-${String(process.processId)}`}
                stroke="none"
              />
            ))}
          {processes.map((process) => (
            <Line
              activeDot={false}
              dataKey={`p${String(process.processId)}`}
              dot={false}
              isAnimationActive={false}
              key={process.processId}
              stroke={harnessColor(process.harness)}
              {...dashOf(dash, process.harness)}
              strokeWidth={dash === undefined ? 1.5 : 1.75}
            />
          ))}
        </ComposedChart>
      </ChartContainer>
    </ScaledPlot>
  );
}
