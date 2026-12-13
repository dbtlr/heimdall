import type { Tick } from '../lib/axis.ts';
import { yPercent } from '../lib/chart-scale.ts';
import { LEVEL_STROKE } from '../lib/conditions.ts';
import { amount, names, passSummary } from '../lib/doctor.ts';
import type { DailyPoint } from '../lib/doctor.ts';
import { formatDate, xPercent } from '../lib/time.ts';
import type { Window } from '../lib/time.ts';
import { DAY_MS } from '../server/scale-types.ts';
import type { ScaleReading, Statistic } from '../server/scale-types.ts';
import { ConditionChart } from './condition-chart.tsx';
import { ConditionGlyph } from './condition-glyph.tsx';
import { TimeAxis } from './time-axis.tsx';

const percent = (n: number) => `${String(n)}%`;

const ticksFor = (points: DailyPoint[], missed: boolean): Tick[] => {
  const ticks: Tick[] = [];
  const last = points.length - 1;
  for (const [i, point] of points.entries()) {
    if (i === last && missed) {
      continue;
    }
    const edge = i === 0 || i === last;
    const middle = i === Math.round(last / 2);
    const quarter = i === Math.round(last / 4) || i === Math.round((3 * last) / 4);
    if (!edge && !middle && !quarter) {
      continue;
    }
    let align: Tick['edge'] = 'middle';
    if (last > 0 && edge) {
      align = i === 0 ? 'start' : 'end';
    }
    ticks.push({
      at: point.t,
      edge: align,
      label: formatDate(point.t, 'UTC'),
      minor: !edge && !middle,
    });
  }
  return ticks;
};

// Only join readings on consecutive days. Draw limits over the days on
// which they were recorded, so a changed limit never reaches into the past.
function Traces({ points, window, high }: { points: DailyPoint[]; window: Window; high: number }) {
  const paths = { alert: '', alertLimit: '', warning: '', warningLimit: '' };
  const x = (t: number) => xPercent(t, window) * 10;
  const y = (value: number) => yPercent(value, [0, high]);
  for (const [i, { row, t, value }] of points.entries()) {
    if (!row) {
      continue;
    }
    const next = points[i + 1];
    const previous = points[i - 1];
    const level = row.level;
    if ((level === 'warning' || level === 'alert') && value !== null && next?.value != null) {
      paths[level] +=
        `M${String(x(t))} ${String(y(value))}L${String(x(next.t))} ${String(y(next.value))}`;
    }
    for (const key of ['alertLimit', 'warningLimit'] as const) {
      const limit = row[key];
      if (limit === null) {
        continue;
      }
      const left = previous ? (x(previous.t) + x(t)) / 2 : 0;
      const right = next ? (x(t) + x(next.t)) / 2 : 1000;
      paths[key] += `M${String(left)} ${String(y(limit))}H${String(right)}`;
    }
  }
  return (
    <svg
      aria-hidden="true"
      className="absolute inset-0 size-full"
      fill="none"
      preserveAspectRatio="none"
      viewBox="0 0 1000 100"
    >
      {(['alert', 'warning'] as const).map((level) => (
        <g key={level} stroke={LEVEL_STROKE[level]}>
          <path
            d={paths[`${level}Limit`]}
            strokeDasharray="4 4"
            vectorEffect="non-scaling-stroke"
          />
          <path d={paths[level]} strokeWidth={2} vectorEffect="non-scaling-stroke" />
        </g>
      ))}
    </svg>
  );
}

function LimitKey({ reading }: { reading: ScaleReading | undefined }) {
  if (reading?.warningLimit == null || reading.alertLimit === null) {
    return null;
  }
  return (
    <p className="mt-1 text-[13px]">
      Limits · {amount(reading.warningLimit, reading.statistic)} warning ·{' '}
      {amount(reading.alertLimit, reading.statistic)} alert
    </p>
  );
}

export function ScaleChart({
  points,
  statistic,
  current,
}: {
  points: DailyPoint[];
  statistic: Statistic;
  current: ScaleReading | undefined;
}) {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || !points.some((p) => p.value !== null)) {
    return (
      <div className="mt-6 text-muted-foreground">
        <p>No readings to plot for this period.</p>
        <LimitKey reading={current} />
      </div>
    );
  }
  const padding = first === last ? DAY_MS / 2 : 0;
  const window = { from: first.t - padding, to: last.t + padding };
  const high =
    Math.ceil(
      Math.max(...points.map((p) => Math.max(p.value ?? 0, p.row?.alertLimit ?? 0))) * 1.08,
    ) || 1;
  const missed = last.value === null && last.row?.quality !== 'inapplicable';
  const ticks = ticksFor(points, missed);
  // When an outlier crowds the scale, move the labels below the plot.
  const limits = current;
  const beside =
    limits?.warningLimit != null &&
    limits.alertLimit !== null &&
    (Math.min(limits.warningLimit, limits.alertLimit - limits.warningLimit) * 168) / high >= 18;
  const partial = points.some(({ row }) => row?.quality === 'lower_bound');
  return (
    <figure className="mt-6 text-xs text-muted-foreground">
      <div className="mr-28">
        <div className="relative">
          {ticks.map((tick) => (
            <div
              key={tick.at}
              className="absolute inset-y-0 border-l border-muted-foreground/20"
              style={{ left: percent(xPercent(tick.at, window)) }}
            />
          ))}
          <ConditionChart
            labelled={false}
            chart={{ domain: [0, high], label: names[statistic], lines: [], points, window }}
          />
          <Traces points={points} window={window} high={high} />
          {points.map(({ t, row, value }, index) => {
            const previous = points[index - 1];
            if (value === null) {
              if (!previous || row?.quality === 'inapplicable') {
                return null;
              }
              return (
                <span
                  key={t}
                  className="absolute inset-y-0 bg-[repeating-linear-gradient(125deg,var(--muted-foreground)_0_1.5px,transparent_1.5px_5px)] opacity-65"
                  style={{
                    left: percent(xPercent(previous.t, window)),
                    width: percent(100 / (points.length - 1)),
                  }}
                />
              );
            }
            if (row?.quality === 'lower_bound') {
              return (
                <span
                  key={t}
                  className="absolute -translate-x-1/2 -translate-y-full font-semibold text-foreground"
                  style={{
                    left: percent(xPercent(t, window)),
                    top: percent(yPercent(value, [0, high])),
                  }}
                >
                  ↑
                </span>
              );
            }
            if (!row || (row.changedFrom === null && points[index + 1]?.value != null)) {
              return null;
            }
            return (
              <span
                key={t}
                className="absolute -translate-x-1/2 -translate-y-1/2"
                style={{
                  left: percent(xPercent(t, window)),
                  top: percent(yPercent(value, [0, high])),
                }}
              >
                {row.changedFrom !== null && row.level !== 'unevaluated' ? (
                  <ConditionGlyph kind={row.level === 'clear' ? 'cleared' : row.level} />
                ) : (
                  <span
                    className="block size-1.5 rounded-full"
                    style={{
                      background:
                        row.level === 'alert' || row.level === 'warning'
                          ? LEVEL_STROKE[row.level]
                          : 'var(--plot)',
                    }}
                  />
                )}
              </span>
            );
          })}
          <div className="absolute inset-x-0 bottom-0 border-b border-muted-foreground/30" />
          <span className="absolute top-full left-full ml-2 -translate-y-1/2 whitespace-nowrap">
            0 {statistic === 'max_requests' ? 'requests' : ''}
          </span>
          {beside ? (
            (['warning', 'alert'] as const).map((level) => {
              const value = limits[`${level}Limit`];
              return value === null ? null : (
                <span
                  key={level}
                  className="absolute left-full ml-2 -translate-y-1/2 whitespace-nowrap"
                  style={{ color: LEVEL_STROKE[level], top: percent(yPercent(value, [0, high])) }}
                >
                  {amount(value, statistic)} {level}
                </span>
              );
            })
          ) : (
            <span className="absolute top-0 left-full ml-2">
              {amount(Math.round(high), statistic)}
            </span>
          )}
          {missed && (
            <span className="absolute top-full left-full mt-2.5 ml-2 whitespace-nowrap text-foreground before:absolute before:bottom-1/2 before:-left-2 before:h-4 before:w-1.5 before:border-b before:border-l before:border-muted-foreground">
              {formatDate(last.t, 'UTC')} · {last.row ? 'Missed' : 'No data'}
            </span>
          )}
        </div>
        <div className="pt-2">
          <TimeAxis bare ticks={ticks} window={window} />
        </div>
      </div>
      {!beside && <LimitKey reading={current} />}
      <figcaption className="mt-3">
        {passSummary(statistic)
          ? 'Each point summarizes one UTC day.'
          : 'Each point is one nightly check (UTC).'}
        {partial && ' Up arrows mark lower bounds.'}
      </figcaption>
    </figure>
  );
}
