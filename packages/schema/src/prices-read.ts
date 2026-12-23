import { z } from 'zod';

import { FleetHealthReadSchema } from './fleet-health-read.ts';
import {
  PassStateSchema,
  PriceSourceValueSchema,
  SettingSourceReadSchema,
  SettingsVersionSchema,
  StoredSettingSchema,
} from './hub-settings-read.ts';
import { DatedPriceSchema, OverrideValueSchema } from './prices.ts';

// The answer of the dashboard's prices read, which the Prices section of Hub
// settings and the `model_prices` MCP tool share. The address of a price list
// never has its query, which can hold a key.

const COUNT = z.int().nonnegative();
const TIME = FleetHealthReadSchema.shape.now;

// The most an agent's answer lists; `omitted` counts the rest.
export const PRICES_MAX_MODELS = 50;
export const PRICES_MAX_OVERRIDES = 200;
export const PRICES_MAX_HISTORY = 200;

export const PricesQuerySchema = z.strictObject({
  model: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe(
      'One model by its exact id, without a -YYYYMMDD suffix, to read every dated price it has.',
    ),
});
export type PricesQuery = z.infer<typeof PricesQuerySchema>;

export const StoredPriceSourceSchema = StoredSettingSchema.extend({
  value: PriceSourceValueSchema,
});
export type StoredPriceSource = z.infer<typeof StoredPriceSourceSchema>;

// One dated override of the newest stored version. `field` is its name as a
// setting, which a release takes.
export const StoredOverrideSchema = StoredSettingSchema.extend({
  ...OverrideValueSchema.shape,
  field: z.string(),
  model: z.string(),
  promptOver: z.int().positive().nullable(),
  validFrom: z.string(),
});
export type StoredOverride = z.infer<typeof StoredOverrideSchema>;

// How far the stored Session totals have followed the latest price change. The
// ones `waiting` still have costs at earlier prices, and the ones that `failed` stay
// so until their next change.
export const RecalculationSchema = z.strictObject({
  failed: COUNT,
  sessions: COUNT,
  waiting: COUNT,
});
export type Recalculation = z.infer<typeof RecalculationSchema>;

export const PricedModelSchema = z.strictObject({
  // The price that a request takes today in each prompt tier. None is unpriced.
  current: z.array(DatedPriceSchema),
  // Every dated price the running Hub has for it, or null where the answer is not
  // for this one model.
  history: z.array(DatedPriceSchema).nullable(),
  model: z.string(),
  requests: COUNT,
  // The requests in stored Session totals that no price covers.
  unpricedRequests: COUNT,
});
export type PricedModel = z.infer<typeof PricedModelSchema>;

const Names = z.array(z.string());
export const PricesReadSchema = z.strictObject({
  // The change that stored a price setting last, or null when none did since the
  // import. `removed` are the ones it took away.
  latest: z
    .strictObject({
      at: TIME,
      fields: Names,
      removed: Names,
      setBy: StoredSettingSchema.shape.setBy,
    })
    .nullable(),
  // The models that Sessions used, most requests first, and then the ones with an
  // override only.
  models: z.array(PricedModelSchema),
  now: TIME,
  omitted: z.strictObject({ history: COUNT, models: COUNT, overrides: COUNT }),
  overrides: z.array(StoredOverrideSchema),
  recalculation: RecalculationSchema,
  source: z.strictObject({
    // What the running Hub fetches from.
    active: PriceSourceValueSchema.nullable(),
    fetchedModels: COUNT,
    // When a fetched list was last applied.
    lastFetchAt: TIME.nullable(),
    origin: SettingSourceReadSchema,
    pass: PassStateSchema,
    // Null while the built-in list is in use.
    stored: StoredPriceSourceSchema.nullable(),
  }),
  // Requests that name no model, which nothing can price.
  unattributedRequests: COUNT,
  version: SettingsVersionSchema,
});
export type PricesRead = z.infer<typeof PricesReadSchema>;
