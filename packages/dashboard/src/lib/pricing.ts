// Whether requests have list prices: the one rule for a list-price amount whose requests
// are counted, whichever way a page words or draws it.

import type { PeriodTotals } from '../server/agents-overview-types.ts';
import { formatCost } from './time.ts';

// `exact` has a list price for every request, `at-least` is a lower bound,
// and `none` has requests and no priced one at all.
export type Pricing = 'at-least' | 'exact' | 'none';

export const pricingOf = ({
  requests,
  unpricedRequests,
}: Pick<PeriodTotals, 'requests' | 'unpricedRequests'>): Pricing => {
  if (unpricedRequests === 0) {
    return 'exact';
  }
  return unpricedRequests >= requests ? 'none' : 'at-least';
};

// The amount without its "At least", for a place that marks a lower bound in
// its own way: the priced subtotal, or "No list price" when no request has one.
export const amountText = (totals: PeriodTotals): string =>
  pricingOf(totals) === 'none' ? 'No list price' : formatCost(totals.pricedCostUsd);

export const NO_REQUESTS: PeriodTotals = { pricedCostUsd: 0, requests: 0, unpricedRequests: 0 };

export const addTotals = (left: PeriodTotals, right: PeriodTotals): PeriodTotals => ({
  pricedCostUsd: left.pricedCostUsd + right.pricedCostUsd,
  requests: left.requests + right.requests,
  unpricedRequests: left.unpricedRequests + right.unpricedRequests,
});
