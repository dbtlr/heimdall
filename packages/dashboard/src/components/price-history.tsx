import type { DatedPrice } from '@heimdall/schema';
import type { ReactNode } from 'react';

import { priceHistory } from '../lib/price-history.ts';
import type { DraftPrice, Lane, Segment, Tier } from '../lib/price-history.ts';
import { longDay, tierText } from '../lib/price-words.ts';
import { xPercent } from '../lib/time.ts';
import type { Window } from '../lib/time.ts';
import { cn } from '../lib/utils.ts';
import { TimeAxis } from './time-axis.tsx';

// A model's prices over UTC days: for each prompt tier, a lane for each source that
// can price it. A bar says what it does by its edge as well as its fill: a solid
// foot while its price is in use, an outline while a source above it wins, and a
// dashed outline for a draft.

const LANES: Record<Lane['key'], string> = {
  bundled: 'Bundled',
  draft: 'Draft',
  fetched: 'Fetched',
  override: 'Override',
};
const BARS: Record<Segment['state'], string> = {
  draft: 'border-2 border-dashed border-foreground rounded-sm bg-card',
  inUse:
    'border-b-[3px] border-plot bg-[color-mix(in_srgb,var(--plot)_30%,var(--card))] font-semibold',
  outranked: 'border-2 border-plot rounded-sm bg-card text-muted-foreground',
};
const STATES: Record<Segment['state'], string> = {
  draft: 'not applied',
  inUse: 'in use',
  outranked: 'outranked',
};

const COLUMNS = 'grid grid-cols-[4.25rem_minmax(0,1fr)] sm:grid-cols-[6.75rem_minmax(0,1fr)]';

const dayOf = (at: number) => longDay(new Date(at).toISOString().slice(0, 10));

const spoken = ({ from, state, text, to }: Segment, window: Window) =>
  `${text}, ${STATES[state]}, from ${dayOf(from)}${to >= window.to ? '' : ` to ${dayOf(to)}`}.`;

function Bar({ segment, window }: { segment: Segment; window: Window }) {
  const { place, short, state, text } = segment;
  const [left, right] = [xPercent(segment.from, window), xPercent(segment.to, window)];
  const isEarly = right < 45;
  // The gap shows where one price gives way to the next of the same state.
  const gap = segment.to < window.to ? 2 : 0;
  return (
    <>
      {place === 'above' && (
        <span
          className={cn(
            'absolute top-0 flex h-5 whitespace-nowrap after:absolute after:bottom-0 after:h-1.5 after:w-px after:bg-foreground',
            state !== 'outranked' && 'font-semibold',
            isEarly ? 'after:left-1.5' : 'after:right-1.5',
          )}
          data-above
          style={isEarly ? { left: `${String(left)}%` } : { right: `${String(100 - right)}%` }}
        >
          {state === 'draft' && 'Draft: '}
          {text}
        </span>
      )}
      <span
        className={cn(
          'absolute bottom-0 flex h-6.5 min-w-1.5 items-center overflow-hidden',
          BARS[state],
        )}
        data-bar={state}
        style={{
          left: `${String(left)}%`,
          width: `calc(${String(right - left)}% - ${String(gap)}px)`,
        }}
      >
        {place === 'inside' && (
          <span className="@container min-w-0 flex-1 whitespace-nowrap">
            <span className="hidden pl-1.5 @min-[6.75rem]:inline">{text}</span>
            <span className="hidden pl-1.5 @min-[4.25rem]:inline @min-[6.75rem]:hidden">
              {short}
            </span>
          </span>
        )}
      </span>
    </>
  );
}

// How much of a lane comes before its first price. Each price then lasts until the next.
const emptyPercent = (segments: readonly Segment[], window: Window) =>
  xPercent(Math.min(...segments.map(({ from }) => from)), window);

function LaneRow({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className={cn(COLUMNS, 'items-end')} role="listitem">
      <span className="flex h-6.5 items-center text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

// What a tier's requests take instead, where the tier has no price of its own yet.
const insteadText = ({ inForce, promptOver }: Tier) => {
  if (inForce === promptOver) {
    return '';
  }
  if (inForce === undefined) {
    return ' No source prices it today.';
  }
  return inForce === null
    ? ' All-prompt prices apply.'
    : ` Prices for ${tierText(inForce).toLowerCase()} apply.`;
};

function TierLanes({ tier, window }: { tier: Tier; window: Window }) {
  const { lanes, promptOver } = tier;
  return (
    <div className="mt-3 text-xs">
      <h4 className="font-semibold">{tierText(promptOver)}</h4>
      <div className="mt-1 space-y-1" role="list">
        {lanes.map(({ key, segments }) => (
          <LaneRow key={key} label={LANES[key]}>
            {segments.length === 0 ? (
              <span className="flex min-h-6.5 items-center pl-1.5 text-muted-foreground">
                No fetched price at this tier.{insteadText(tier)}
              </span>
            ) : (
              <div
                className={cn(
                  'relative h-6.5',
                  segments.some(({ place }) => place === 'above') && 'h-[2.875rem]',
                )}
              >
                <span aria-hidden="true" className="contents">
                  <span
                    className="absolute bottom-3 left-0 h-px bg-border"
                    style={{ width: `${String(emptyPercent(segments, window))}%` }}
                  />
                  {segments.map((segment) => (
                    <Bar
                      key={`${segment.state} ${String(segment.from)}`}
                      segment={segment}
                      window={window}
                    />
                  ))}
                </span>
                <span className="sr-only">
                  {segments.map((segment) => spoken(segment, window)).join(' ')}
                </span>
              </div>
            )}
          </LaneRow>
        ))}
      </div>
    </div>
  );
}

const Key = ({ children, state }: { children: ReactNode; state: Segment['state'] }) => (
  <span className="flex items-center gap-1.5">
    <span aria-hidden="true" className={cn('h-2.5 w-3', BARS[state])} />
    {children}
  </span>
);

export function PriceHistoryChart({
  draft,
  now,
  prices,
}: {
  draft: DraftPrice | undefined;
  now: number;
  // Null for a model that the page has not read.
  prices: readonly DatedPrice[] | null;
}) {
  if (prices === null) {
    return (
      <p className="text-muted-foreground">This page has not read the prices of this model.</p>
    );
  }
  const { earlier, ticks, tiers, window } = priceHistory(prices, { draft, now });
  if (tiers.length === 0) {
    return (
      <p>
        No source prices this model, so every request of it is unpriced. An override prices it from
        the day you choose.
      </p>
    );
  }
  return (
    <section aria-label="Price per million tokens, by UTC day">
      <h3 className="text-[13px] font-semibold">Price per million tokens, by UTC day</h3>
      {tiers.map((tier) => (
        <TierLanes key={String(tier.promptOver)} tier={tier} window={window} />
      ))}
      <div aria-hidden="true" className={cn(COLUMNS, 'mt-1')}>
        <span />
        <TimeAxis bare marked ticks={ticks} window={window} />
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <Key state="inUse">In use</Key>
        <Key state="outranked">Outranked</Key>
        {draft !== undefined && <Key state="draft">Draft</Key>}
      </div>
      {earlier > 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          {String(earlier)} earlier {earlier === 1 ? 'price' : 'prices'} ended before the days
          drawn.
        </p>
      )}
    </section>
  );
}
