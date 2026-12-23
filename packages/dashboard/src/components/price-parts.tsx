import type { PricesRead, Recalculation } from '@heimdall/schema';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import type { ChainOrigin } from '../lib/hub-settings.ts';
import { capitalized, setterName } from '../lib/limit-words.ts';
import { priceAnchor } from '../lib/price-items.ts';
import { isLiteLlm, isStoredSourceInUse, latestText, originOf } from '../lib/price-words.ts';
import { DateTime } from './date-time.tsx';
import { Literal } from './delivery-parts.tsx';
import { OutcomeLine } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { pendingOutcome, refusedOutcome } from './patterns/setting-outcome.tsx';
import { SourceLabel } from './patterns/source-label.tsx';
import { StatusLabel } from './patterns/status-label.tsx';

export const CHANGE_PRICES = 'change_prices';

const NUMBER = new Intl.NumberFormat('en-US');
export const count = (n: number, one: string, many = `${one}s`) =>
  `${NUMBER.format(n)} ${n === 1 ? one : many}`;

export const SourceText = ({ value }: { value: PricesRead['source']['active'] }) => {
  if (value === null) {
    return 'Unknown';
  }
  if (value.kind === 'off') {
    return 'Off, no list is fetched';
  }
  return isLiteLlm(value) ? 'LiteLLM’s public list' : <Literal>{value.url}</Literal>;
};

// Where the source in use came from. Who stored one is said only of that one.
export const SourceOrigin = ({ read }: { read: PricesRead }) => {
  const { origin, stored } = read.source;
  return stored !== null && origin === 'stored' && isStoredSourceInUse(read) ? (
    <SourceLabel {...originOf(stored)} />
  ) : (
    <SourceLabel source={origin} />
  );
};

// The mark of a setting whose stored value the running Hub has yet to take up.
export const Pending = () => (
  <OutcomeLine outcome={{ kind: 'working', text: 'A change is pending' }} />
);
export const isAwaited = ({ version: { problem, state } }: PricesRead) =>
  state === 'pending' && problem === null;

// One origin for each way the settings of a line came to be.
export const distinctOrigins = (origins: readonly ChainOrigin[]): ChainOrigin[] => [
  ...new Map(
    origins.map((each) => [
      each.manager === undefined
        ? `${each.source} ${each.by ?? ''} ${new Date(each.at ?? 0).toDateString()}`
        : `managed ${each.manager}`,
      each,
    ]),
  ).values(),
];

// How far the stored Session totals have followed the latest price. It says nothing
// of whether the price is active.
export function RecalculationLine({ failed, sessions, waiting }: Recalculation) {
  return (
    <div className="space-y-1">
      {waiting > 0 && (
        <>
          <OutcomeLine
            outcome={{
              detail: `${NUMBER.format(sessions - waiting)} of ${count(sessions, 'Session')}. Costs elsewhere can still use the earlier prices until this finishes.`,
              kind: 'working',
              text: <b className="font-semibold">Session totals recalculating</b>,
            }}
          />
          <progress
            aria-label="Session totals recalculated"
            className="block h-1.5 w-full appearance-none overflow-hidden rounded-full border-0 bg-secondary [&::-moz-progress-bar]:bg-plot [&::-webkit-progress-bar]:bg-secondary [&::-webkit-progress-value]:bg-plot"
            max={sessions}
            value={sessions - waiting}
          />
        </>
      )}
      {failed > 0 && (
        <p>
          <StatusLabel mark="warning">
            {count(failed, 'Session')} could not be recalculated, and still{' '}
            {failed === 1 ? 'has a cost' : 'have costs'} at earlier prices. The Hub’s log says why.
          </StatusLabel>
        </p>
      )}
    </div>
  );
}

export const isRecalculating = ({ failed, waiting }: Recalculation) => failed + waiting > 0;

export const pendingPrices = (
  { latest, version: { problem, state, storedVersion } }: PricesRead,
  now: number,
): Outcome | undefined =>
  state === 'pending'
    ? pendingOutcome({
        inUse: 'the Hub prices requests by the active prices',
        now,
        problem: problem?.version === storedVersion ? problem?.reason : undefined,
        since: latest === null ? undefined : Date.parse(latest.at),
      })
    : undefined;

// Why a change was refused for a newer version. A lock or a release makes one too and
// leaves no time or name, so the newest change is named only when the page did not
// show it yet, at `shownAt`, as the draft went out.
export const stalePrices = (
  latest: PricesRead['latest'],
  { now, shownAt }: { now: number; shownAt: string | undefined },
): Outcome =>
  refusedOutcome(
    latest === null || latest.at === shownAt ? (
      'Prices changed after this page read them.'
    ) : (
      <>
        {capitalized(setterName(latest.setBy) ?? 'somebody else')} changed prices at{' '}
        <DateTime at={Date.parse(latest.at)} format="when" now={now} />, after this page read them:{' '}
        {latestText(latest)}.
      </>
    ),
  );

// What leads the section while a price change is under way: what is stored and not in
// use, or what is active, and apart from that how far the totals have followed it.
export function PriceProgress({ now, read }: { now: number; read: PricesRead }) {
  const { latest, recalculation, version } = read;
  const pending = pendingPrices(read, now);
  const isFollowing = isRecalculating(recalculation);
  if (pending === undefined && !isFollowing) {
    return null;
  }
  const by = setterName(latest?.setBy ?? null);
  return (
    <div className="space-y-2 border-t px-4 py-3 text-[13px]">
      {pending !== undefined && <OutcomeLine outcome={pending} />}
      {pending === undefined && version.state === 'active' && latest !== null && (
        <div>
          <b className="font-semibold">
            <StatusLabel mark="up">Active</StatusLabel>
          </b>
          <p>
            {latestText(latest)}, since{' '}
            <DateTime at={Date.parse(latest.at)} format="when" now={now} />
            {by !== undefined && ` by ${by}`}
          </p>
        </div>
      )}
      {isFollowing && <RecalculationLine {...recalculation} />}
    </div>
  );
}

// The way back to the list from an item's page, which returns to the item's row.
export const backToPrices = (item: string) => {
  const link = (children: ReactNode, className: string) => (
    <Link
      className={className}
      hash={priceAnchor(item)}
      params={{ section: 'prices' }}
      search={{}}
      to="/hub/settings/$section"
    >
      {children}
    </Link>
  );
  return {
    back: link('‹ Prices', 'flex min-h-11 w-fit items-center text-sm text-link'),
    backAfter: link('‹ Back to Prices', 'inline-flex min-h-11 items-center text-sm text-link'),
  };
};
