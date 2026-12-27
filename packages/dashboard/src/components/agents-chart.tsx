import type { ReactNode } from 'react';

import { breakdownRows, LEGEND_SHOWN } from '../lib/agents-breakdown.ts';
import {
  barStacks,
  binAmountText,
  costDomain,
  hourNames,
  OTHERS_KEY,
} from '../lib/agents-chart.ts';
import type { BarStack } from '../lib/agents-chart.ts';
import { scaleTicks, yPercent } from '../lib/chart-scale.ts';
import type { Domain } from '../lib/chart-scale.ts';
import { formatClock, formatDate } from '../lib/time.ts';
import { cn } from '../lib/utils.ts';
import type { AgentsBreakdown, PeriodOverview } from '../server/agents-overview-types.ts';
import { SWITCH_LABELS } from './agents-breakdown.tsx';
import { ScaledPlot } from './plot-scale.tsx';

export const dollars = (value: number): string => `$${String(Number(value.toFixed(2)))}`;

// Roughly how many labels the time axis carries.
const AXIS_LABELS = 6;

const axisLabel = (overview: PeriodOverview, index: number): string | undefined => {
  const { buckets, unit } = overview.chart;
  const bucket = buckets[index];
  if (bucket === undefined) {
    return undefined;
  }
  if (unit === 'hour') {
    return index % 3 === 0 ? formatClock(bucket.start, overview.timeZone) : undefined;
  }
  if (index === buckets.length - 1) {
    return 'Today';
  }
  const step = Math.ceil(buckets.length / AXIS_LABELS);
  // Counted back from today, so the labels never crowd the last one.
  return (buckets.length - 1 - index) % step === 0
    ? formatDate(bucket.start, overview.timeZone)
    : undefined;
};

// The time the first day bar counts from when it starts before the period, as
// a trailing 7- or 30-day period's first bar does; else undefined.
const firstBarFrom = ({ chart, from }: PeriodOverview): number | undefined => {
  const first = chart.buckets[0];
  return chart.unit === 'day' && first !== undefined && first.start < from ? from : undefined;
};

// A bar's name for a hover and the chart's text alternative.
export const barName = (overview: PeriodOverview, index: number): string => {
  const { buckets, unit } = overview.chart;
  const start = buckets[index]?.start ?? 0;
  if (unit === 'hour') {
    return `${hourNames(buckets, overview.timeZone)[index] ?? ''}${index === buckets.length - 1 ? ' (so far)' : ''}`;
  }
  if (index === buckets.length - 1) {
    return 'Today (so far)';
  }
  const from = index === 0 ? firstBarFrom(overview) : undefined;
  return from === undefined
    ? formatDate(start, overview.timeZone)
    : `${formatDate(start, overview.timeZone)} (from ${formatClock(from, overview.timeZone)})`;
};

// Which bars count only part of their hour or day, for the chart's heading.
export const partialNote = (overview: PeriodOverview): string => {
  if (overview.chart.unit === 'hour') {
    return 'the current hour is partial';
  }
  const from = firstBarFrom(overview);
  return from === undefined
    ? "today's bar is partial"
    : `the first bar counts from ${formatClock(from, overview.timeZone)}, and today's is partial`;
};

// What a bar cost in words, for a hover and the chart's text alternative.
const barText = ({ total, unpricedRequests }: BarStack): string =>
  binAmountText(total, unpricedRequests);

// One bar: its segments stacked from the bottom, each as tall as its cost on
// the value scale; a key with no priced request draws none. With a pick, the segments of the other keys dim.
function Bar({
  dimmed,
  domain,
  stack,
  title,
  usual,
}: {
  dimmed: (key: string) => boolean;
  domain: Domain;
  stack: BarStack;
  title: string;
  usual: number | undefined;
}) {
  return (
    <div className="relative flex h-full min-w-0 flex-1 flex-col-reverse" title={title}>
      {stack.segments
        .filter((segment) => segment.pricedCostUsd > 0)
        .map((segment) => (
          <span
            className="block min-h-px w-full first:rounded-b-[2px] last:rounded-t-[2px]"
            key={segment.key}
            style={{
              background: segment.color,
              height: `${String(100 - yPercent(segment.pricedCostUsd, domain))}%`,
              opacity: dimmed(segment.key) ? 0.25 : 1,
            }}
          />
        ))}
      {usual !== undefined && (
        <span
          aria-hidden="true"
          className="absolute -inset-x-px border-t-2 border-dashed border-foreground"
          data-usual-by-now={usual}
          style={{ bottom: `${String(100 - yPercent(usual, domain))}%` }}
        />
      )}
    </div>
  );
}

// The bars of the cost of each local day, or for Today each local hour, split
// by `by` into the keys of `rows`, over a time axis. Today's bar is partial
// and in the day views carries a dashed mark at what is usually spent by now.
// With a pick, the other keys dim.
export function CostPlot({
  by,
  overview,
  pick,
}: {
  by: AgentsBreakdown;
  overview: PeriodOverview;
  pick: string | undefined;
}) {
  const { buckets, cells, unit } = overview.chart;
  const rows = breakdownRows(overview, by);
  const stacks = barStacks(cells, buckets.length, by, rows);
  const usual = unit === 'day' ? overview.usualByNow : undefined;
  const domain = costDomain(Math.max(0, usual ?? 0, ...stacks.map(({ total }) => total)));
  // The merged "others" segment is lit only while the pick is one of them,
  // a row past the legend's fold.
  const pickedPastFold = rows.findIndex((row) => row.key === pick) >= LEGEND_SHOWN;
  const dimmed = (key: string) =>
    pick !== undefined && (key === OTHERS_KEY ? !pickedPastFold : key !== pick);
  const per = unit === 'hour' ? 'hour' : 'day';
  const keyNames = new Map(rows.map((row) => [row.key, row.name]));
  const segmentName = (key: string) => (key === OTHERS_KEY ? 'Others' : (keyNames.get(key) ?? key));
  const summary = stacks
    .map((stack, index) => {
      const parts = stack.segments
        .map(
          ({ key, pricedCostUsd, unpricedRequests }) =>
            `${segmentName(key)} ${binAmountText(pricedCostUsd, unpricedRequests)}`,
        )
        .join(', ');
      return `${barName(overview, index)} ${barText(stack)}${parts === '' ? '' : ` (${parts})`}`;
    })
    .join('; ');
  return (
    <div>
      <ScaledPlot domain={domain} format={dollars} gutter height={190}>
        <div aria-hidden="true" className="absolute inset-0">
          {scaleTicks(domain).map(({ y }) => (
            <div
              className="absolute inset-x-0 border-t border-border/60"
              key={y}
              style={{ top: `${String(y)}%` }}
            />
          ))}
        </div>
        <div
          aria-label={`Cost per ${per} by ${SWITCH_LABELS[by]}: ${summary}`}
          className="absolute inset-0 flex items-stretch gap-[3px]"
          role="img"
        >
          {stacks.map((stack, index) => (
            <Bar
              dimmed={dimmed}
              domain={domain}
              key={buckets[index]?.start ?? index}
              stack={stack}
              title={`${barName(overview, index)}: ${barText(stack)}`}
              usual={index === stacks.length - 1 ? usual : undefined}
            />
          ))}
        </div>
      </ScaledPlot>
      {/* Each label sits centered under the bar of the hour or day it names;
          Today's ends at the chart's edge. */}
      <div aria-hidden="true" className="flex gap-[3px] pt-1 pl-8 text-xs text-muted-foreground">
        {buckets.map((bucket, index) => (
          <span className="relative h-4 min-w-0 flex-1" key={bucket.start}>
            <span
              className={cn(
                'absolute whitespace-nowrap tabular-nums',
                unit === 'day' && index === buckets.length - 1
                  ? 'right-0'
                  : 'left-1/2 -translate-x-1/2',
              )}
            >
              {axisLabel(overview, index)}
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

// A project's cost per day or hour by Harness, with its keys listed beside
// the bars and `belowPlot` under them. The first day bar of the 7- and 30-day
// periods is partial, counting from the period's start, and the heading says so.
export function AgentsChart({
  belowPlot,
  overview,
}: {
  belowPlot?: ReactNode;
  overview: PeriodOverview;
}) {
  const rows = breakdownRows(overview, 'harness');
  const usual = overview.chart.unit === 'day' ? overview.usualByNow : undefined;
  return (
    <section
      aria-labelledby="agents-chart-heading"
      className="card-surface flex flex-col rounded-xl border p-4"
    >
      <h2
        className="flex flex-wrap items-baseline gap-x-3 text-base font-semibold"
        id="agents-chart-heading"
      >
        Cost per {overview.chart.unit === 'hour' ? 'hour' : 'day'}, by {SWITCH_LABELS.harness}
        <span className="text-sm font-normal text-muted-foreground">
          {partialNote(overview)}
          {usual === undefined ? '' : ' · dashed: usual by now'}
        </span>
      </h2>
      {/* The split is fixed, so its key is a plain list beside the bars. */}
      <ul aria-label="Keys of the chart" className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {rows.map((row) => (
          <li className="flex items-center gap-1.5" key={row.key}>
            <span
              aria-hidden="true"
              className="size-2.5 shrink-0 rounded-[3px]"
              style={{ background: row.color }}
            />
            {row.name}
          </li>
        ))}
      </ul>
      <div className="mt-4">
        <CostPlot by="harness" overview={overview} pick={undefined} />
      </div>
      {belowPlot !== undefined && <div className="mt-3 pl-8">{belowPlot}</div>}
    </section>
  );
}
