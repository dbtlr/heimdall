// The items of the Prices section's list, as the address names them: the price
// source, one model, and the form that prices another model. A model that no row
// lists yet has its own prefix, which tells the page to read that model too.

export type PriceItem = { kind: 'model'; model: string } | { kind: 'other' } | { kind: 'source' };

const MODEL = 'model~';
const UNLISTED = 'unlisted~';

export const SOURCE_ITEM = 'source';
export const OTHER_ITEM = 'other';
export const modelItem = (model: string) => `${MODEL}${model}`;
export const unlistedItem = (model: string) => `${UNLISTED}${model}`;

const after = (item: string, prefix: string) =>
  item.startsWith(prefix) && item.length > prefix.length ? item.slice(prefix.length) : undefined;

export const priceItemOf = (item: string | undefined): PriceItem | undefined => {
  if (item === SOURCE_ITEM || item === OTHER_ITEM) {
    return { kind: item };
  }
  const model = item === undefined ? undefined : (after(item, MODEL) ?? after(item, UNLISTED));
  return model === undefined ? undefined : { kind: 'model', model };
};

// The model that the page must read beside the ones it lists.
export const unlistedModel = (item: string | undefined) =>
  item === undefined ? undefined : after(item, UNLISTED);

// An anchor for a model's row. An id can hold a character that an address changes.
export const priceAnchor = (item: string) =>
  `price-${item.replaceAll(/[^A-Za-z0-9]/gu, (each) => `_${String(each.codePointAt(0))}`)}`;
