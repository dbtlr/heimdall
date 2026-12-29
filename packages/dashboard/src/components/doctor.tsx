import { dailyReadings, names, passSummary, readingText, stamp } from '../lib/doctor.ts';
import type { DailyPoint } from '../lib/doctor.ts';
import { formatDate, formatDateYear } from '../lib/time.ts';
import type { ScaleLevel, ScaleRead, ScaleReading, Statistic } from '../server/scale-types.ts';
import { StatusLabel, statusInk } from './patterns/status-label.tsx';
import { ScaleChart } from './scale-chart.tsx';
import { Card } from './ui/card.tsx';

const levels = {
  alert: 'Alert',
  clear: 'Clear',
  unevaluated: 'Unevaluated',
  unknown: 'Unknown',
  warning: 'Warning',
};
const muted = 'text-[13px] text-muted-foreground';

function Level({ level, change = false }: { level: ScaleLevel; change?: boolean }) {
  if (level === 'unevaluated') {
    return <span className={muted}>Unevaluated</span>;
  }
  const mark = level === 'clear' ? 'cleared' : level;
  return (
    <StatusLabel className={`font-semibold ${statusInk(mark)}`} mark={mark}>
      {change && level === 'clear' ? 'Cleared' : levels[level]}
    </StatusLabel>
  );
}

function Changes({ changes }: { changes: ScaleReading[] }) {
  return (
    <section className="min-w-0 lg:border-l lg:pl-5">
      <h2 className="mb-2 text-base font-semibold">Level changes</h2>
      {changes.length === 0 && <p className={muted}>No level changes recorded in this period.</p>}
      <ul className="max-h-64 overflow-auto">
        {changes.map((row) => (
          <li className="border-t py-3" key={row.day}>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <Level level={row.level} change />
              <strong className="font-semibold tabular-nums">
                {readingText(row)} {row.unit}
              </strong>
            </div>
            <p className={muted}>
              {stamp(row.observedAt)} · From {row.changedFrom}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function DailyTable({ points, statistic }: { points: DailyPoint[]; statistic: Statistic }) {
  return (
    <div className="mt-3 max-h-96 overflow-auto border-t">
      <table className="w-full text-left text-[13px] tabular-nums">
        <caption className="py-2 text-left text-muted-foreground">
          {names[statistic]} · {passSummary(statistic) ? 'UTC day summarized' : 'UTC check date'}
        </caption>
        <thead>
          <tr>
            <th>Date</th>
            <th className="text-right">Reading</th>
            <th className="pl-3">Level</th>
          </tr>
        </thead>
        <tbody>
          {points.toReversed().map(({ t, row }) => (
            <tr key={t} className="border-t">
              <td className="py-2">
                {formatDateYear(t, 'UTC')}
                {row && (
                  <div className="text-xs text-muted-foreground">
                    Checked {stamp(row.observedAt)}
                  </div>
                )}
              </td>
              <td className="text-right">{row ? readingText(row) : 'No sample'}</td>
              <td className="pl-3">
                {row && (
                  <>
                    <Level level={row.level} />
                    {row.warningLimit !== null && (
                      <div className="text-xs text-muted-foreground">
                        Warning {row.warningLimit.toLocaleString('en-US')} · Alert{' '}
                        {row.alertLimit?.toLocaleString('en-US')}
                      </div>
                    )}
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Measurement({ data, statistic }: { data: ScaleRead; statistic: Statistic }) {
  const current = data.latest.find((row) => row.statistic === statistic);
  const points = dailyReadings(data, statistic);
  const latest = points.at(-1);
  const level = current?.level ?? 'unknown';
  const held = level === 'alert' || level === 'warning';
  const missed = latest?.row === undefined || latest.row.quality === 'unknown';
  const shown = missed && current?.levelObservedAt != null ? data.confirmed : current;
  const missingDay = latest?.row === undefined && current !== undefined;
  const evaluated =
    data.history.some((row) => row.level !== 'unevaluated') || current?.warningLimit != null;
  const pass = passSummary(statistic);
  return (
    <Card className="gap-0 p-3.5 text-sm xl:p-5">
      <div
        className={
          evaluated
            ? 'grid min-w-0 gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(270px,1fr)]'
            : 'min-w-0'
        }
      >
        <section className="min-w-0">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2
                className="rounded-sm text-base font-semibold focus-visible:outline-2 focus-visible:outline-offset-4"
                tabIndex={-1}
              >
                {names[statistic]}
              </h2>
              {pass && current && (
                <p className={muted}>For {formatDateYear(current.day, 'UTC')} UTC</p>
              )}
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <Level level={level} />
                {current?.levelSince != null && (
                  <span className={muted}>since {stamp(current.levelSince)}</span>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-baseline gap-x-2 sm:block sm:text-right">
              <p className="text-[22px] leading-tight font-semibold tabular-nums sm:text-2xl">
                {readingText(shown)}
              </p>
              {current?.levelObservedAt != null && (
                <p className={muted}>
                  {shown && shown.observedAt === current.levelObservedAt
                    ? 'Confirmed'
                    : 'Level last observed'}{' '}
                  {stamp(current.levelObservedAt)}
                </p>
              )}
              {current && current.levelObservedAt === null && (
                <p className={muted}>Checked {stamp(current.observedAt)}</p>
              )}
            </div>
          </div>
          {missed && latest && (
            <p className="mt-3 border-l-2 border-plot bg-secondary px-3 py-2.5 text-[13px]">
              {pass ? 'No reading for' : 'No measurement recorded for the'}{' '}
              {formatDate(latest.t, 'UTC')} {pass ? 'UTC.' : 'UTC check.'}
              {held && ` The ${level} stays open.`}
              {missingDay && ' Showing the last available check.'}
            </p>
          )}
          <ScaleChart current={current} points={points} statistic={statistic} />
        </section>
        {evaluated && (
          <Changes changes={data.history.filter((row) => row.changedFrom !== null).toReversed()} />
        )}
      </div>
      <details className="group mt-2 lg:ml-auto lg:w-[max(270px,33%)] lg:open:w-full">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between font-semibold text-link">
          <span className="group-open:hidden">View all daily readings</span>
          <span className="hidden group-open:inline">Hide daily readings</span>
          <span aria-hidden="true" className="text-lg group-open:rotate-90">
            ›
          </span>
        </summary>
        <DailyTable points={points} statistic={statistic} />
      </details>
    </Card>
  );
}
