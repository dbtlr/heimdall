import { Link } from '@tanstack/react-router';

import { breakdownRows } from '../lib/agents-breakdown.ts';
import { keySeries } from '../lib/agents-chart.ts';
import { formatClock, formatCost, formatDate } from '../lib/time.ts';
import type { AgentsBreakdown, CostView, PeriodOverview } from '../server/agents-overview-types.ts';
import { AgentsBreakdownSwitch, BreakdownList } from './agents-breakdown.tsx';
import { barName, CostPlot } from './agents-chart.tsx';
import { viewLink, ViewLinkLabel, ViewLinks } from './patterns/view-links.tsx';

const VIEW_LABELS: Record<CostView, string> = {
  models: 'Compare models',
  spend: 'Spend over time',
};

// The links between the card's two views. Spend over time keeps the split in
// the address, so returning to it restores that split. A pick survives the
// switch only while it is a model, the one split both views share, so leaving
// Compare models with a pick returns to Spend over time split by model.
function CostViewSwitch({ by, current }: { by: AgentsBreakdown; current: CostView }) {
  const shown = current === 'models' ? 'model' : by;
  return (
    <ViewLinks label="Cost view">
      {(['spend', 'models'] as const).map((view) => (
        <Link
          {...viewLink(view === current)}
          key={view}
          resetScroll={false}
          search={(previous) => {
            // The view already shown keeps the address, filter and page included.
            if (view === current) {
              return previous;
            }
            const pick = shown === 'model' ? previous.pick : undefined;
            return {
              ...previous,
              by: pick === undefined ? previous.by : 'model',
              page: undefined,
              pick,
              view: view === 'spend' ? undefined : view,
            };
          }}
          to="."
        >
          <ViewLinkLabel>{VIEW_LABELS[view]}</ViewLinkLabel>
        </Link>
      ))}
    </ViewLinks>
  );
}

// What the bars span: each local hour since midnight, or each local day with
// the first counted from the period's start and today until now.
const spanNote = (overview: PeriodOverview): string => {
  if (overview.chart.unit === 'hour') {
    return 'Hourly since local midnight · the current hour is partial';
  }
  const from = formatClock(overview.from, overview.timeZone);
  const now = formatClock(overview.now, overview.timeZone);
  return `Daily · first day from ${from} · today until ${now}`;
};

// What Compare models' rows span, for the note under them.
const scaleSpan = (overview: PeriodOverview): string => {
  const first = overview.chart.buckets[0];
  if (overview.chart.unit === 'hour' || first === undefined) {
    return 'midnight to now';
  }
  return `${formatDate(first.start, overview.timeZone)} to today`;
};

/**
 * The period's list-price cost in one card. Spend over time stacks each bar
 * by the chosen split beside that split's rows and shares; Compare models
 * gives each model a row of bars on one common scale. A row's pick narrows
 * the Sessions below and leaves the card's figures as they are.
 */
export function AgentsCost({
  by,
  overview,
  pick,
  view,
}: {
  by: AgentsBreakdown;
  overview: PeriodOverview;
  pick: string | undefined;
  view: CostView;
}) {
  const shown = view === 'models' ? 'model' : by;
  const rows = breakdownRows(overview, shown);
  const usual = overview.chart.unit === 'day' ? overview.usualByNow : undefined;
  const per = overview.chart.unit === 'hour' ? 'hour' : 'day';
  const series = keySeries(overview.chart.cells, overview.chart.buckets.length, 'model');
  const barNames = overview.chart.buckets.map((_, index) => barName(overview, index));
  return (
    <section aria-labelledby="agents-cost-heading" className="card-surface rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <h2 className="text-base font-semibold" id="agents-cost-heading">
          List-price cost
        </h2>
        <CostViewSwitch by={by} current={view} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <p className="text-sm text-muted-foreground">{spanNote(overview)}</p>
        {view === 'spend' && <AgentsBreakdownSwitch current={by} />}
      </div>
      {view === 'spend' ? (
        <div className="mt-3 grid gap-x-6 gap-y-4 lg:grid-cols-[1.45fr_1fr]">
          <div className="min-w-0">
            <CostPlot by={by} overview={overview} pick={pick} />
            {usual !== undefined && (
              <p className="mt-1 pl-8 text-sm text-muted-foreground">
                Dashed line · usual {formatCost(usual)} by now
              </p>
            )}
          </div>
          <BreakdownList
            by={by}
            key={by}
            measure={{ kind: 'share', most: Math.max(0, ...rows.map((row) => row.pricedCostUsd)) }}
            pick={pick}
            rows={rows}
          />
        </div>
      ) : (
        <div className="mt-3">
          <BreakdownList
            by="model"
            key="compare"
            measure={{
              barNames,
              kind: 'trend',
              most: series.most,
              unpriced: series.unpriced,
              values: series.values,
            }}
            pick={pick}
            rows={rows}
          />
          {rows.length > 0 && (
            <p className="mt-1 text-sm text-muted-foreground">
              Every row on one scale: {scaleSpan(overview)}, $0 to {formatCost(series.most)} per{' '}
              {per}.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
