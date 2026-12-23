// Test support: the prices of a Hub as the page reads them.
import { LITELLM_PRICE_LIST, overrideField, OverrideValueSchema } from '@heimdall/schema';
import type { DatedPrice, PricedModel, PricesRead, StoredOverride } from '@heimdall/schema';

import type { HubSettingsPage } from '../server/hub-settings-page.ts';
import { DESK, NOW, pageOf } from './limit-testing.ts';

export const MODEL = 'claude-opus-5-6';

const ACTIVE: PricesRead['version'] = {
  activeSince: '2026-12-22T14:36:00.000Z',
  activeVersion: 3,
  problem: null,
  startupIgnored: false,
  state: 'active',
  storedVersion: 3,
};
export const at = (version: number, over: Partial<PricesRead['version']> = {}) => ({
  version: { ...ACTIVE, activeVersion: version, storedVersion: version, ...over },
});

export const overrideOf = (over: Partial<StoredOverride> = {}): StoredOverride => {
  const { model = MODEL, promptOver = null, validFrom = '2026-12-01' } = over;
  return {
    contextWindow: 1_000_000,
    input: 4.8,
    manager: null,
    model,
    origin: 'set',
    output: 24,
    promptOver,
    setAt: '2026-12-01T09:00:00.000Z',
    setBy: DESK,
    validFrom,
    ...over,
    field: overrideField({ model, promptOver: promptOver ?? undefined, validFrom }),
  };
};

const FETCHED: DatedPrice = {
  contextWindow: 1_000_000,
  from: '2020-01-01',
  input: 5,
  output: 25,
  promptOver: null,
  source: 'fetched',
};

const datedOf = (override: StoredOverride): DatedPrice => ({
  ...OverrideValueSchema.strip().parse(override),
  from: override.validFrom,
  promptOver: override.promptOver,
  source: 'override',
});

const UNPRICED: PricedModel = {
  current: [],
  history: [],
  model: 'local-coder-30b',
  requests: 96,
  unpricedRequests: 96,
};

// A Hub that fetches LiteLLM's list and stores `overrides` of one model, and prices by
// `used`, which are those unless they differ. Another model has no price.
export const pricesOf = (
  overrides: readonly StoredOverride[] = [overrideOf()],
  { used = overrides, ...over }: Partial<PricesRead> & { used?: readonly StoredOverride[] } = {},
): PricesRead => {
  const own = used.map(datedOf);
  return {
    latest: null,
    models: [
      {
        current: own.length === 0 ? [FETCHED] : own,
        history: [...own, FETCHED],
        model: MODEL,
        requests: 1200,
        unpricedRequests: 0,
      },
      UNPRICED,
    ],
    now: NOW,
    omitted: { history: 0, models: 0, overrides: 0 },
    overrides: [...overrides],
    recalculation: { failed: 0, sessions: 9800, waiting: 0 },
    source: {
      active: { kind: 'list', url: LITELLM_PRICE_LIST },
      fetchedModels: 412,
      lastFetchAt: '2026-12-22T09:12:00.000Z',
      origin: 'builtin',
      pass: 'ok',
      stored: null,
    },
    unattributedRequests: 0,
    version: ACTIVE,
    ...over,
  };
};

export const pricesPage = (prices: PricesRead): HubSettingsPage => {
  const page = pageOf([]);
  return {
    ...page,
    prices,
    read: { ...page.read, prices: { ...page.read.prices, version: prices.version } },
  };
};
