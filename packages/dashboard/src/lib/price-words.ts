import {
  LITELLM_PRICE_LIST,
  overrideReach,
  PRICE_KINDS,
  readOverrideField,
} from '@heimdall/schema';
import type { DatedPrice, PricesRead, StoredOverride } from '@heimdall/schema';

import type { ChainOrigin } from './hub-settings.ts';
import { setterName } from './limit-words.ts';
import { listNames } from './phrase.ts';

// The words of prices.

const DOLLARS = new Intl.NumberFormat('en-US', {
  currency: 'USD',
  maximumFractionDigits: 6,
  minimumFractionDigits: 2,
  style: 'currency',
});

// "$4.80", with as many decimals as a fraction of a cent needs.
export const priceText = (dollars: number) => DOLLARS.format(dollars);
// The same without the cents of a whole number, for a bar on a chart.
const barText = (dollars: number) => priceText(dollars).replace(/\.00$/u, '');

type InOut = { input: number; output: number };
export const inOut = ({ input, output }: InOut) =>
  `${priceText(input)} in, ${priceText(output)} out`;
export const barLabel = ({ input, output }: InOut) =>
  `${barText(input)} in, ${barText(output)} out`;
export const shortBarLabel = ({ input, output }: InOut) => `${barText(input)}, ${barText(output)}`;

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const DAY_YEAR = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
  year: 'numeric',
});
export const dayStart = (day: string) => Date.parse(`${day}T00:00:00Z`);
export const shortDay = (day: string) => {
  const at = dayStart(day);
  return Number.isNaN(at) ? day : DAY.format(at);
};
export const longDay = (day: string) => DAY_YEAR.format(dayStart(day));

export const tierText = (promptOver: number | null) =>
  promptOver === null ? 'All prompts' : `Prompts over ${promptOver.toLocaleString('en-US')} tokens`;
// "from 15 Nov 2026 for prompts over 272,000 tokens"
export const reachOf = ({
  promptOver,
  validFrom,
}: Pick<StoredOverride, 'promptOver' | 'validFrom'>) =>
  overrideReach({ promptOver: promptOver ?? undefined, validFrom });

export const isLiteLlm = (value: PricesRead['source']['active']) =>
  value?.kind === 'list' && value.url === LITELLM_PRICE_LIST;

// Whether the source the Hub fetches from is the one that is stored, so that what is
// said of who stored it is true of the one in use.
export const isSourceInUse = ({
  active,
  stored,
}: Pick<PricesRead['source'], 'active' | 'stored'>): boolean => {
  if (active === null || stored === null) {
    return false;
  }
  const { value } = stored;
  return active.kind === 'list'
    ? value.kind === 'list' && value.url === active.url
    : value.kind === active.kind;
};

// Whether an address is shown without the query it has, so that two can read alike.
export const isQueryHidden = (value: PricesRead['source']['active']) =>
  value?.kind === 'list' && value.url.includes('…');

// Whether the source in use is the stored one, on a page that also has the versions.
// While a change is pending, an address whose query is hidden can read like the one in
// use and be another, so it counts only if it was set before the Hub took up what it
// uses.
export const isStoredSourceInUse = ({
  source,
  version: { activeSince, state },
}: Pick<PricesRead, 'source' | 'version'>): boolean => {
  if (source.stored === null || !isSourceInUse(source)) {
    return false;
  }
  return (
    state !== 'pending' ||
    !isQueryHidden(source.active) ||
    (activeSince !== null && Date.parse(source.stored.setAt) <= Date.parse(activeSince))
  );
};

// Whether the Hub prices by an override as it is stored. `prices` are the ones it has
// for the model.
export const isOverrideInUse = (override: StoredOverride, prices: readonly DatedPrice[]): boolean =>
  prices.some(
    (price) =>
      price.source === 'override' &&
      price.from === override.validFrom &&
      price.promptOver === override.promptOver &&
      price.contextWindow === override.contextWindow &&
      PRICE_KINDS.every((kind) => price[kind] === override[kind]),
  );

export const originOf = (
  stored: Pick<StoredOverride, 'manager' | 'origin' | 'setAt' | 'setBy'>,
): ChainOrigin => {
  const by = setterName(stored.setBy);
  return {
    at: Date.parse(stored.setAt),
    ...(by !== undefined && { by }),
    ...(stored.manager !== null && { manager: stored.manager }),
    source: stored.origin,
  };
};

// Newest day first, and within a day every prompt before a tier: the order of every
// list of overrides.
export const byNewest = (a: StoredOverride, b: StoredOverride) =>
  b.validFrom.localeCompare(a.validFrom) || (a.promptOver ?? 0) - (b.promptOver ?? 0);

// A price setting as a sentence names it. `called` is what an override goes by where
// nothing else says that it is one of prices.
export const priceSettingText = (field: string, called = 'override') => {
  const override = readOverrideField(field);
  return override === undefined
    ? 'the price source'
    : `the ${override.model} ${called} ${overrideReach(override)}`;
};

// What the newest change stored: "Both gpt-6.2-sol overrides", or each by name.
export const latestText = ({
  fields,
  removed,
}: Pick<NonNullable<PricesRead['latest']>, 'fields' | 'removed'>): string => {
  const all = [...fields, ...removed];
  const models = new Set(all.map((field) => readOverrideField(field)?.model));
  const [model] = models;
  let text: string;
  if (all.length > 2 || (all.length === 2 && models.size === 1 && removed.length === 0)) {
    const called =
      models.size === 1 && model !== undefined ? `${model} overrides` : 'price settings';
    text = all.length === 2 ? `Both ${called}` : `${String(all.length)} ${called}`;
  } else {
    text = listNames([
      ...fields.map((field) => priceSettingText(field)),
      ...removed.map((field) => `${priceSettingText(field)}, removed`),
    ]);
  }
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
};
