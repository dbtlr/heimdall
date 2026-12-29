import type { ReactNode } from 'react';

import { wholeDollars } from '../lib/home-agents.ts';
import type { HomeVerdict, VerdictLevel } from '../lib/home.ts';
import { amountText, pricingOf } from '../lib/pricing.ts';
import { cn } from '../lib/utils.ts';
import type { PeriodTotals } from '../server/agents-overview-types.ts';
import { PhraseText } from './date-time.tsx';

// The card's left edge: the worst open level's color, the healthy green, or
// the muted ink of unknown evidence while some Service lacks a confirmed up
// check.
const EDGE: Record<VerdictLevel, string> = {
  alert: 'border-l-status-critical',
  healthy: 'border-l-status-good',
  unknown: 'border-l-muted-foreground',
  warning: 'border-l-status-serious',
};

// One figure: its value, over its whole when it has one, with what it counts
// under them.
function Figure({ children, label, of }: { children: ReactNode; label: ReactNode; of?: number }) {
  return (
    <div className="flex flex-col-reverse">
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className="text-[19px] leading-tight font-semibold tabular-nums">
        {children}
        {of !== undefined && (
          <span className="text-[13px] font-normal text-muted-foreground"> / {of}</span>
        )}
      </dd>
    </div>
  );
}

// A cost in whole dollars. A lower bound is rounded down, so it still holds.
function WholeCost({ totals }: { totals: PeriodTotals }) {
  const pricing = pricingOf(totals);
  if (pricing === 'none') {
    return amountText(totals);
  }
  if (pricing === 'exact') {
    return wholeDollars(totals.pricedCostUsd);
  }
  return (
    <>
      <span className="text-[13px] font-normal text-muted-foreground">at least </span>
      {wholeDollars(Math.floor(totals.pricedCostUsd))}
    </>
  );
}

// Home's first card: the verdict sentence, the facts behind it, and the
// figures beside them, two by two on a phone: the fleet's Systems awake and
// Services up, with how many are unknown beside them, and, once agent work is
// read, the Sessions running and today's cost in whole dollars, marked "at
// least" when only some requests have a list price.
export function HomeVerdictCard({
  agents,
  figures,
  verdict,
}: {
  agents?: { running: number; today: PeriodTotals } | undefined;
  figures: {
    awake: number;
    services: number;
    servicesUnknown: number;
    servicesUp: number;
    systems: number;
  };
  verdict: HomeVerdict;
}) {
  return (
    <section
      aria-labelledby="home-verdict"
      className={cn(
        'grid gap-3 card-surface rounded-xl border border-l-[3px] px-4 py-3.5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center lg:gap-8 lg:px-5',
        EDGE[verdict.level],
      )}
    >
      <div className="min-w-0">
        <h2
          className="text-[21px] leading-tight font-semibold tracking-[-0.01em] wrap-anywhere"
          id="home-verdict"
        >
          {verdict.sentence}
        </h2>
        {verdict.support.length > 0 && (
          <p className="mt-1 text-[13.5px] text-muted-foreground wrap-anywhere">
            <PhraseText phrase={verdict.support} />
          </p>
        )}
      </div>
      {(figures.systems > 0 || agents !== undefined) && (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2.5 sm:flex sm:flex-wrap sm:gap-x-8 lg:justify-end">
          {figures.systems > 0 && (
            <>
              <Figure label="Systems awake" of={figures.systems}>
                {figures.awake}
              </Figure>
              <Figure
                label={
                  figures.servicesUnknown === 0 ? (
                    'Services up'
                  ) : (
                    <>
                      Services up ·{' '}
                      <span className="whitespace-nowrap">{figures.servicesUnknown} unknown</span>
                    </>
                  )
                }
                of={figures.services}
              >
                {figures.servicesUp}
              </Figure>
            </>
          )}
          {agents !== undefined && (
            <>
              <Figure label="Sessions running">{agents.running}</Figure>
              <Figure label="agents today">
                <WholeCost totals={agents.today} />
              </Figure>
            </>
          )}
        </dl>
      )}
    </section>
  );
}
