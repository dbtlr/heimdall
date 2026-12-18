import { Link } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { useState } from 'react';

import { foldRows, formatPercent, LEGEND_SHOWN } from '../lib/agents-breakdown.ts';
import type { BreakdownRow } from '../lib/agents-breakdown.ts';
import { binAmountText } from '../lib/agents-chart.ts';
import { linkableProject } from '../lib/project-activity.ts';
import { formatCost } from '../lib/time.ts';
import { cn } from '../lib/utils.ts';
import { AGENTS_BREAKDOWNS } from '../server/agents-overview-types.ts';
import type { AgentsBreakdown, PeriodTotals } from '../server/agents-overview-types.ts';
import { viewLink, ViewLinkLabel, ViewLinks } from './patterns/view-links.tsx';

export const SWITCH_LABELS: Record<AgentsBreakdown, string> = {
  harness: 'Harness',
  model: 'Model',
  project: 'Project',
  system: 'System',
};

// The links between the four ways to split the cost. Choosing one clears the
// pick, which belongs to the previous key, and replaces the history entry.
export function AgentsBreakdownSwitch({ current }: { current: AgentsBreakdown }) {
  return (
    <ViewLinks label="Break down by">
      {AGENTS_BREAKDOWNS.map((by) => (
        <Link
          {...viewLink(by === current)}
          key={by}
          replace
          resetScroll={false}
          search={(previous) => ({ ...previous, by, page: undefined, pick: undefined })}
          to="."
        >
          <ViewLinkLabel>{SWITCH_LABELS[by]}</ViewLinkLabel>
        </Link>
      ))}
    </ViewLinks>
  );
}

// A row's amount: "No list price" when none of its requests had one, and
// "At least" while some did not.
export const amountText = (totals: PeriodTotals) => {
  if (totals.unpricedRequests > 0 && totals.unpricedRequests >= totals.requests) {
    return 'No list price';
  }
  return `${totals.unpricedRequests > 0 ? 'At least ' : ''}${formatCost(totals.pricedCostUsd)}`;
};

const ROW =
  'flex min-h-11 w-full items-center gap-x-3 border-t border-border/60 px-1 py-1.5 text-left text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

// What a row shows between its name and amount: its share of the period as a
// bar and a percentage, or its cost per bar on the scale every row shares.
export type RowMeasure =
  | { kind: 'share'; most: number }
  | {
      barNames: readonly string[];
      kind: 'trend';
      most: number;
      unpriced: Map<string, number[]>;
      values: Map<string, number[]>;
    };

function Trend({
  barNames,
  color,
  most,
  name,
  unpriced,
  values,
}: {
  barNames: readonly string[];
  color: string;
  most: number;
  name: string;
  unpriced: readonly number[];
  values: readonly number[];
}) {
  const amountAt = (index: number) => binAmountText(values[index] ?? 0, unpriced[index] ?? 0);
  const words = values.map((_, index) => `${barNames[index] ?? ''} ${amountAt(index)}`).join(', ');
  return (
    <span
      aria-label={`${name}: ${words}`}
      className="flex h-8 min-w-0 flex-[4] items-end gap-px"
      role="img"
    >
      {values.map((cost, index) => (
        <span
          className="block min-w-0 flex-1 rounded-t-[2px]"
          // oxlint-disable-next-line react/no-array-index-key -- one bar per bucket, in order.
          key={index}
          style={{
            background: color,
            height: most > 0 && cost > 0 ? `max(1px, ${String((cost / most) * 100)}%)` : 0,
          }}
          title={`${barNames[index] ?? ''}: ${amountAt(index)}`}
        />
      ))}
    </span>
  );
}

// One key of the breakdown: its color, name, measure, and amount. Choosing it
// picks the key, which filters the Sessions only; choosing the picked key
// clears it. A long name wraps rather than hiding behind a tooltip.
function BreakdownKey({
  measure,
  picked,
  row,
}: {
  measure: RowMeasure;
  picked: boolean;
  row: BreakdownRow;
}) {
  return (
    <li>
      <Link
        aria-current={picked ? 'true' : undefined}
        className={cn(ROW, picked && 'bg-select/15 font-semibold text-select')}
        resetScroll={false}
        search={(previous) => ({
          ...previous,
          page: undefined,
          pick: picked ? undefined : row.key,
        })}
        to="."
      >
        <span
          className={cn(
            'flex min-w-0 items-center gap-2',
            measure.kind === 'share' ? 'flex-1' : 'w-32 shrink-0 sm:w-48',
          )}
        >
          <span
            aria-hidden="true"
            className="size-2.5 shrink-0 rounded-[3px]"
            style={{ background: row.color }}
          />
          <span className="min-w-0 wrap-anywhere">{row.name}</span>
          {picked && <X aria-hidden="true" className="size-3.5 shrink-0" />}
        </span>
        {measure.kind === 'share' ? (
          <>
            <span
              aria-hidden="true"
              className="hidden h-1.5 w-20 shrink-0 overflow-hidden rounded-[3px] bg-secondary sm:block"
            >
              <span
                className="block h-full"
                style={{
                  background: row.color,
                  width: `${String(measure.most > 0 ? (row.pricedCostUsd / measure.most) * 100 : 0)}%`,
                }}
              />
            </span>
            <span className="w-10 shrink-0 text-right text-muted-foreground tabular-nums">
              {formatPercent(row.percent)}
            </span>
          </>
        ) : (
          <>
            <Trend
              barNames={measure.barNames}
              color={row.color}
              most={measure.most}
              name={row.name}
              unpriced={measure.unpriced.get(row.key) ?? []}
              values={measure.values.get(row.key) ?? []}
            />
            <span className="hidden w-24 shrink-0 text-right text-muted-foreground tabular-nums md:block">
              {row.requests} {row.requests === 1 ? 'request' : 'requests'}
            </span>
          </>
        )}
        <b
          className={cn(
            'w-24 shrink-0 text-right font-semibold tabular-nums',
            row.pricing === 'none' && 'font-normal text-muted-foreground',
          )}
        >
          {amountText(row)}
        </b>
      </Link>
    </li>
  );
}

const DIMENSION_WORDS: Record<AgentsBreakdown, string> = {
  harness: 'Harness',
  model: 'model',
  project: 'project',
  system: 'System',
};

// The breakdown as a list, highest cost first: the first five keys and the
// rest folded into one row that names how many there are and what they cost,
// so the rows add up to the period's total. A picked key past the fifth keeps
// the list open. The state belongs to one split, so the caller keys the list by it.
export function BreakdownList({
  by,
  measure,
  pick,
  rows,
}: {
  by: AgentsBreakdown;
  measure: RowMeasure;
  pick: string | undefined;
  rows: readonly BreakdownRow[];
}) {
  const [expanded, setExpanded] = useState(false);
  const { omitted, shown } = foldRows(rows, { expanded, pick });
  const foldable =
    rows.length > LEGEND_SHOWN && rows.findIndex((row) => row.key === pick) < LEGEND_SHOWN;
  return (
    <div className="min-w-0">
      {rows.length === 0 ? (
        <p className="border-t border-border/60 py-3 text-sm text-muted-foreground">
          No requests in this period.
        </p>
      ) : (
        <ul aria-label={`Cost by ${DIMENSION_WORDS[by]}`} className="border-b border-border/60">
          {shown.map((row) => (
            <BreakdownKey key={row.key} measure={measure} picked={row.key === pick} row={row} />
          ))}
          {foldable && (
            <li>
              <button
                aria-expanded={expanded}
                className={cn(ROW, 'text-link')}
                onClick={() => {
                  setExpanded(!expanded);
                }}
                type="button"
              >
                <span className="flex-1">
                  {omitted === undefined ? 'Show fewer' : `${String(omitted.count)} more`}
                </span>
                {omitted !== undefined && (
                  <b className="w-24 shrink-0 text-right font-semibold text-foreground tabular-nums">
                    {amountText(omitted)}
                  </b>
                )}
              </button>
            </li>
          )}
        </ul>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
        <span>Choose a {DIMENSION_WORDS[by]} to filter Sessions.</span>
        {by === 'project' && linkableProject(pick) && (
          <Link
            className="flex min-h-11 items-center text-link"
            params={{ name: pick }}
            to="/projects/$name"
          >
            Open {pick} ›
          </Link>
        )}
      </div>
      {rows.some((row) => row.pricing !== 'exact') && (
        <p className="mt-1 text-sm text-muted-foreground">
          Unpriced requests may change these shares and this order.
        </p>
      )}
    </div>
  );
}
