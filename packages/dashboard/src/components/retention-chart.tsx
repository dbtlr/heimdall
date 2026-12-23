import type { RetentionField } from '@heimdall/schema';
import type { ReactNode } from 'react';

import { barsText, mostText } from '../lib/retention-draft.ts';
import type { ReachPart, ReachView } from '../lib/retention-draft.ts';
import { formatDate, formatDateYear } from '../lib/time.ts';
import { cn } from '../lib/utils.ts';
import { DateTime, InZone } from './date-time.tsx';

// Whether what the chart shows of a window is a draft, is applied and waits for the
// prune, or is simply so.
type Standing = 'applied' | 'draft' | 'rest';

// A dashed edge means "not applied" and nothing else, so what an applied window will
// delete has a solid one.
const edgeOf = (kind: ReachPart['kind'], standing: Standing, isFine: boolean) => {
  if (kind === 'kept') {
    return '';
  }
  const line = standing === 'draft' ? 'border-dashed' : 'border-solid';
  if (kind === 'empty') {
    return cn('border border-b-0 border-dim', line);
  }
  return cn(
    'border border-b-0 missing-hatch',
    line,
    standing === 'draft' ? 'border-foreground' : 'border-dim',
    // Side by side, narrow bars would draw every edge twice.
    isFine && 'border-x-dim',
  );
};

function Key({
  children,
  kind,
  standing,
}: {
  children: ReactNode;
  kind: ReachPart['kind'];
  standing: Standing;
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className={cn(
          'h-3 w-3.5 flex-none rounded-[2px]',
          kind === 'kept' ? 'bg-plot' : cn(edgeOf(kind, standing, false), 'border-b'),
        )}
      />
      {children}
    </span>
  );
}

// A bar past this many narrows its gaps and loses its round corners.
const FINE = 30;
const CROWDED = 60;

// The history a window keeps, one bar for each day or week that is held: what the
// window would delete is hatched up to its cutoff, and what it has yet to fill is empty.
// The sentences beside it say the same in words.
export function RetentionChart({
  cutoff,
  field,
  now,
  standing,
  view,
}: {
  // When the window ends, for the line where something goes.
  cutoff: number;
  field: RetentionField;
  now: number;
  standing: Standing;
  view: ReachView;
}) {
  const { barDays, cut, from, isLong, most, parts } = view;
  const isFine = parts.length > FINE;
  const has = (kind: ReachPart['kind']) => parts.some((part) => part.kind === kind);
  const title = barsText(field, barDays);
  return (
    <figure>
      <figcaption className="mb-2.5 flex flex-wrap justify-between gap-x-3">
        <b className="font-semibold">{title}</b>
        <span className="text-muted-foreground">{mostText(view)}</span>
      </figcaption>
      <div className="relative pt-6">
        {cut !== undefined && (
          <div
            className={cn(
              'absolute top-0 bottom-0 -ml-px border-l-2 border-foreground',
              standing === 'draft' ? 'border-dashed' : 'border-solid',
            )}
            style={{ left: `${String(100 * cut)}%` }}
          >
            <span
              className={cn(
                'absolute -top-px text-xs font-semibold whitespace-nowrap',
                cut > 0.62 ? 'right-2' : 'left-1.5',
              )}
            >
              <DateTime at={cutoff} format="date" now={now} />{' '}
              <DateTime at={cutoff} format="clock" />
            </span>
          </div>
        )}
        <div
          aria-hidden="true"
          className={cn(
            'flex h-22 items-end border-b border-dim',
            isFine ? 'gap-px' : 'gap-[3px]',
            isFine && parts.length <= CROWDED && 'max-sm:gap-0.5',
          )}
        >
          {parts.map(({ kind, rows, size }, index) => (
            // The edges stand inside, so they take no width from the axis.
            <span
              className="flex h-full min-w-0 items-end"
              // oxlint-disable-next-line react/no-array-index-key -- places on an axis.
              key={index}
              style={{ flex: `${String(size)} 1 0` }}
            >
              <span
                className={cn(
                  'w-full min-w-0',
                  !isFine && 'rounded-t-[2px]',
                  kind === 'kept' && 'bg-plot',
                  edgeOf(kind, standing, isFine),
                  // The cutoff is this edge.
                  kind === 'goes' && parts[index + 1]?.kind !== 'goes' && 'border-r-0',
                )}
                style={{
                  height:
                    kind === 'empty' ? '92%' : `${String(most === 0 ? 0 : (100 * rows) / most)}%`,
                }}
              />
            </span>
          ))}
        </div>
      </div>
      <div className="mt-1 flex justify-between text-xs text-muted-foreground">
        <InZone>
          {(timeZone) => (
            <time dateTime={new Date(from).toISOString()}>
              {(isLong ? formatDateYear : formatDate)(from, timeZone)}
            </time>
          )}
        </InZone>
        <span className="ml-auto">now</span>
      </div>
      {(has('goes') || has('empty')) && (
        <p className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
          {has('goes') && (
            <Key kind="goes" standing={standing}>
              {standing === 'draft' ? 'Would be deleted' : 'Goes at the next prune'}
            </Key>
          )}
          {has('empty') && (
            <Key kind="empty" standing={standing}>
              No {field === 'rawVitalsDays' ? 'readings' : 'averages'} kept
            </Key>
          )}
          {has('kept') && (
            <Key kind="kept" standing={standing}>
              {has('goes') ? 'Stays' : 'Kept now'}
            </Key>
          )}
        </p>
      )}
    </figure>
  );
}
