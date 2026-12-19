import { Area, ComposedChart, Line, XAxis, YAxis } from 'recharts';

import { cpuSeries } from '../lib/lane.ts';
import { memoryPercentBuckets } from '../lib/system-readings.ts';
import type { Window } from '../lib/time.ts';
import type { CpuBucket } from '../server/fleet-overview-types.ts';
import type { MemoryBucket } from '../server/system-detail-types.ts';
import { PERCENT_DOMAIN, ScaledPlot } from './plot-scale.tsx';
import type { PlotLimit } from './plot-scale.tsx';
import { ChartContainer } from './ui/chart.tsx';
import type { ChartConfig } from './ui/chart.tsx';

const NO_MARGIN = { bottom: 0, left: 0, right: 0, top: 0 };

// The dashes of the memory line, here and in its key, so the two traces stay
// apart without their colors.
export const MEMORY_DASH = '6 3';

// CPU busy and memory used on one 0 to 100% scale: CPU's mean as a line over
// its low to high band, memory's share of the System's memory as a dashed
// line, each breaking where the Hub has no bucket, and each resource's own
// limit across it. Memory in GiB stays in the reading beside the plot and in
// the Separate layout. Rising together shares a time, not a cause.
export function CpuMemoryPlot({
  bucketMs,
  colors,
  cpu,
  edges,
  height,
  limits,
  memory,
  scaleBeside = false,
  window,
}: {
  bucketMs: number;
  colors: { cpu: string; memory: string };
  cpu: readonly CpuBucket[];
  edges: readonly number[] | undefined;
  height: number;
  limits: readonly PlotLimit[];
  memory: readonly MemoryBucket[];
  scaleBeside?: boolean;
  window: Window;
}) {
  const config = {
    cpu: { color: colors.cpu, label: 'CPU busy' },
    memory: { color: colors.memory, label: 'Memory used' },
  } satisfies ChartConfig;
  const memoryPoints = cpuSeries(memoryPercentBuckets(memory), bucketMs, edges);
  return (
    <ScaledPlot
      beside={scaleBeside}
      domain={PERCENT_DOMAIN}
      height={height}
      labelled={cpu.length > 0 || memory.length > 0}
      limits={limits}
    >
      <ChartContainer
        aria-label="CPU busy and memory used, percent"
        className="aspect-auto w-full"
        config={config}
        initialDimension={{ height, width: 1000 }}
        role="img"
        style={{ height }}
      >
        <ComposedChart accessibilityLayer={false} margin={NO_MARGIN}>
          <XAxis
            allowDataOverflow
            dataKey="t"
            domain={[window.from, window.to]}
            hide
            type="number"
          />
          <YAxis allowDataOverflow domain={PERCENT_DOMAIN} hide />
          <Area
            activeDot={false}
            data={cpuSeries(cpu, bucketMs, edges)}
            dataKey="band"
            fill={colors.cpu}
            fillOpacity={0.2}
            isAnimationActive={false}
            stroke="none"
          />
          <Line
            activeDot={false}
            data={cpuSeries(cpu, bucketMs, edges)}
            dataKey="average"
            dot={false}
            isAnimationActive={false}
            stroke={colors.cpu}
            strokeWidth={1.75}
          />
          <Line
            activeDot={false}
            data={memoryPoints}
            dataKey="average"
            dot={false}
            isAnimationActive={false}
            stroke={colors.memory}
            strokeDasharray={MEMORY_DASH}
            strokeWidth={1.75}
          />
        </ComposedChart>
      </ChartContainer>
    </ScaledPlot>
  );
}
