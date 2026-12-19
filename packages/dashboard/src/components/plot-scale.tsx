import { useId } from 'react';
import type { ReactNode } from 'react';

import { scaleTicks, yPercent } from '../lib/chart-scale.ts';
import type { Domain } from '../lib/chart-scale.ts';
import { cn } from '../lib/utils.ts';

// The color of a line that carries no level or Harness: CPU, memory.
export const PLOT_COLOR = 'var(--plot)';

// A limit drawn across a plot: a dashed line at its value, labelled with it.
export type PlotLimit = { color: string; label: string; value: number };

// The percentages a CPU or memory plot shows, 0 at the bottom to 100 at the top.
export const PERCENT_DOMAIN: Domain = [0, 100];

const percentLabel = (value: number): string => `${String(Math.round(value))}%`;

// A vertical gradient of `color`, strong at the top and clear at the bottom,
// for the area under a plot's line. The fill is `url(#<id>)`. It lives in its
// own empty SVG so a Recharts chart and a hand-drawn SVG can both refer to it.
export function PlotGradient({ color, id }: { color: string; id: string }) {
  return (
    <svg aria-hidden="true" className="pointer-events-none absolute size-0 overflow-hidden">
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity={0.42} />
          <stop offset="1" stopColor={color} stopOpacity={0} />
        </linearGradient>
      </defs>
    </svg>
  );
}

// A gradient id unique to the plot, safe inside `url(#…)`.
export const usePlotGradientId = (): string => `plot-fill-${useId().replaceAll(/[^\w-]/gu, '')}`;

// Where a label sits against its line: the top label hangs below the top
// edge, the bottom one stands on the bottom edge, the rest centre on theirs.
const tickShift = (y: number): string => {
  if (y <= 0) {
    return '';
  }
  return y >= 100 ? '-translate-y-full' : '-translate-y-1/2';
};

// A label laid over a plot sits on a backing in the card's color, so the line
// passes behind it instead of through it.
const BACKING = 'rounded-sm bg-card/85 px-0.5';

// For a track that draws a moment's line over its plots, such as a pin: the
// plots' scale and limit labels rise above that line on their backings, so
// the words stay legible while the line above and below them still marks the
// moment. The track puts it on an element around the plots.
export const LABELS_OVER_MARKS = '[&_[data-plot-labels]]:z-20';

// The labels of a plot's value scale, each `y` percent down the layer, the
// same place the plot draws that value.
function ScaleTicks({
  beside = false,
  domain,
  format,
}: {
  beside?: boolean;
  domain: Domain;
  format: (value: number) => string;
}) {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0" data-plot-labels>
      {scaleTicks(domain).map(({ value, y }) => (
        <span
          className={cn(
            'absolute text-xs leading-none text-muted-foreground tabular-nums',
            beside ? 'right-full mr-1.5 whitespace-nowrap' : cn('left-1', BACKING),
            tickShift(y),
          )}
          data-scale-tick={value}
          key={y}
          style={{ top: `${String(y)}%` }}
        >
          {format(value)}
        </span>
      ))}
    </div>
  );
}

// The room the scale labels laid over a plot take from its left edge: the width
// of the widest label in `ch` (the unit resolves at the font size of the element
// that carries this offset, so that element is text-xs like the ticks) plus
// 0.875rem for the labels' left inset and backing padding.
export const tickClearance = (domain: Domain, format: (value: number) => string): string => {
  const widest = Math.max(...scaleTicks(domain).map(({ value }) => format(value).length));
  return `calc(${String(widest)}ch + 0.875rem)`;
};

// A dashed line across the plot at each limit, labelled at the right end in
// the limit's color.
// The line starts at `clearLeft`, right of the scale labels laid over the plot,
// so it never runs through one.
function LimitLines({
  clearLeft,
  domain,
  limits,
}: {
  clearLeft?: string | undefined;
  domain: Domain;
  limits: readonly PlotLimit[];
}) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 text-xs"
      data-limit-lines
      data-plot-labels
      style={clearLeft === undefined ? undefined : { left: clearLeft }}
    >
      {limits.map((limit) => {
        const y = yPercent(limit.value, domain);
        return (
          <div
            className="absolute inset-x-0 border-t border-dashed opacity-90"
            data-limit={limit.value}
            key={`${limit.label}-${String(limit.value)}`}
            style={{ borderColor: limit.color, top: `${String(y)}%` }}
          >
            <span
              className={cn(
                'absolute right-1 text-xs leading-none font-medium',
                BACKING,
                // Below its line, so stacked limits keep their labels apart,
                // unless that would leave the plot.
                y > 85 ? 'bottom-1' : 'top-1',
              )}
              style={{ color: limit.color }}
            >
              {limit.label}
            </span>
          </div>
        );
      })}
    </div>
  );
}

// A plot with its value scale and limits, `height` pixels tall. A plot on a
// shared time axis carries its scale over its left end; one standing alone
// takes a `gutter` for it, left of the plot. A plot whose domain is a stand-in,
// because it has no reading to scale, is not `labelled`.
export function ScaledPlot({
  beside = false,
  children,
  className,
  domain,
  format = percentLabel,
  gutter = false,
  height,
  labelled = true,
  limits = [],
}: {
  // Draws the scale in the gutter the caller leaves left of the plot, right-aligned.
  beside?: boolean;
  children: ReactNode;
  className?: string;
  domain: Domain;
  format?: (value: number) => string;
  gutter?: boolean;
  height: number;
  labelled?: boolean;
  limits?: readonly PlotLimit[];
}) {
  if (!gutter) {
    return (
      <div className={cn('relative w-full', className)} style={{ height }}>
        {children}
        {labelled && <ScaleTicks beside={beside} domain={domain} format={format} />}
        <LimitLines
          clearLeft={labelled && !beside ? tickClearance(domain, format) : undefined}
          domain={domain}
          limits={limits}
        />
      </div>
    );
  }
  return (
    <div className={cn('relative w-full pl-8', className)} style={{ height }}>
      <div className="absolute inset-y-0 left-0 w-8">
        {labelled && <ScaleTicks domain={domain} format={format} />}
      </div>
      <div className="relative h-full">
        {children}
        <LimitLines domain={domain} limits={limits} />
      </div>
    </div>
  );
}
