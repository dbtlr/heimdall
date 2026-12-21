import { ComposedChart, Line, XAxis, YAxis } from 'recharts';

import type { Domain } from '../lib/chart-scale.ts';
import type { UsagePoint } from '../lib/collector-usage.ts';
import type { Window } from '../lib/time.ts';
import { ScaledPlot } from './plot-scale.tsx';
import { ChartContainer } from './ui/chart.tsx';
import type { ChartConfig } from './ui/chart.tsx';

const NO_MARGIN = { bottom: 0, left: 0, right: 0, top: 0 };

// The dots of a bucket's highest-sample line and its key, so it differs from
// the average by more than its stroke.
export const PEAK_DASH = '1 3';

// Each bucket's average as the main line, in `dash` when given, and its
// highest sample as a thinner dotted line of the same color, on a scale from
// `domain` whose labels sit in the gutter left of the plot. Where a point is
// null both lines break: the Hub holds no reading there, which is never zero.
// The CPU and memory plots draw a bucket's low to high as a band; this one
// is for a reading whose peaks matter more than its lows.
export function PeakPlot({
  color,
  dash,
  domain,
  format,
  height,
  label,
  points,
  window,
}: {
  color: string;
  dash?: string | undefined;
  domain: Domain;
  format: (value: number) => string;
  height: number;
  label: string;
  points: readonly UsagePoint[];
  window: Window;
}) {
  const config = {
    average: { color, label: 'Average' },
    high: { color, label: 'Highest sample' },
  } satisfies ChartConfig;
  return (
    <ScaledPlot beside domain={domain} format={format} height={height}>
      <ChartContainer
        aria-label={label}
        className="aspect-auto w-full"
        config={config}
        initialDimension={{ height, width: 1000 }}
        role="img"
        style={{ height }}
      >
        <ComposedChart accessibilityLayer={false} data={[...points]} margin={NO_MARGIN}>
          <XAxis
            allowDataOverflow
            dataKey="t"
            domain={[window.from, window.to]}
            hide
            type="number"
          />
          <YAxis allowDataOverflow domain={[...domain]} hide />
          <Line
            activeDot={false}
            dataKey="high"
            dot={false}
            isAnimationActive={false}
            stroke={color}
            strokeDasharray={PEAK_DASH}
            strokeLinecap="round"
            strokeWidth={1.25}
          />
          <Line
            activeDot={false}
            dataKey="average"
            dot={false}
            isAnimationActive={false}
            stroke={color}
            {...(dash === undefined ? {} : { strokeDasharray: dash })}
            strokeWidth={1.75}
          />
        </ComposedChart>
      </ChartContainer>
    </ScaledPlot>
  );
}
