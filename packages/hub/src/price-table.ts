import { readFile } from 'node:fs/promises';

import {
  overrideField,
  PriceEntrySchema,
  RESERVED_MODEL,
  UNATTRIBUTED_MODEL,
} from '@heimdall/schema';
import type { SQL } from 'bun';
import { z } from 'zod';

import { describeError } from './errors.ts';
import { MIGRATION_LOCK } from './migrations.ts';
import type { PriceEntry } from './prices.ts';

// The bundled and configured part of the price table the `insight` views read
// (migration 16): the bundled prices and the stored overrides, loaded when
// `serve` starts, when it takes up a change, and by `heimdall-hub prices update`
// (price-settings.ts). `model_prices` is derived from them and replaced whole,
// never edited. Fetched prices live
// beside it in `fetched_model_prices`, which only a fetch writes
// (fetched-prices.ts, migration 48), so loading these never touches them.

// `entry` as a price table entry when it follows the rules an overrides entry
// follows, else why not, its issues in one line.
export const checkPriceEntry = (
  entry: unknown,
): { kind: 'fits'; entry: PriceEntry } | { kind: 'unfit'; problem: string } => {
  const parsed = PriceEntrySchema.safeParse(entry);
  return parsed.success
    ? { entry: parsed.data, kind: 'fits' }
    : {
        kind: 'unfit',
        problem: parsed.error.issues
          .map((issue) => `${issue.path.join('.') || 'The entry'}: ${issue.message}`)
          .join(' '),
      };
};

const overrides = z
  .strictObject({ prices: z.array(PriceEntrySchema) })
  .superRefine(({ prices }, context) => {
    const seen = new Set<string>();
    for (const [index, entry] of prices.entries()) {
      const { model: id, promptOver, validFrom } = entry;
      const key = overrideField(entry);
      if (seen.has(key)) {
        context.addIssue({
          code: 'custom',
          message: `More than one entry for ${id} from ${validFrom} over ${String(promptOver ?? 0)} prompt tokens.`,
          path: ['prices', index],
        });
      }
      seen.add(key);
    }
  });

// The entries of a price overrides file: a JSON object whose `prices` list holds
// entries shaped as the bundled table's (prices.ts), dollars per million
// tokens. Throws when the text is not one.
export const parsePriceOverrides = (text: string): PriceEntry[] => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('It is not valid JSON.');
  }
  const parsed = overrides.safeParse(json);
  if (!parsed.success) {
    throw new Error(
      parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'The file'}: ${issue.message}`)
        .join(' '),
    );
  }
  return parsed.data.prices;
};

// The entries of the overrides file at `path`. A failure names the path.
export const loadPriceOverrides = async (path: string): Promise<PriceEntry[]> => {
  try {
    return parsePriceOverrides(await readFile(path, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read the price overrides in ${path}: ${describeError(error)}`, {
      cause: error,
    });
  }
};

type Loaded = { bundled: readonly PriceEntry[]; configured: readonly PriceEntry[] };

// Replaces `model_prices` with `bundled` and `configured` entries, and leaves
// it untouched when it already holds exactly those. Both stay in it: within a
// prompt tier the views choose a configured entry over a bundled one of any
// date. It never touches the fetched entries. `tx` holds the lock migrations
// take, so Hubs that start together load it one at a time. An entry for the
// reserved `unknown` model, bundled or configured, refuses the load before it
// touches the table.
export const writePrices = async (tx: SQL, { bundled, configured }: Loaded): Promise<void> => {
  if ([...bundled, ...configured].some((entry) => entry.model === UNATTRIBUTED_MODEL)) {
    throw new Error(RESERVED_MODEL);
  }
  const rows = [
    ...bundled.map((entry) => ({ entry, source: 'bundled' })),
    ...configured.map((entry) => ({ entry, source: 'configured' })),
  ].map(({ entry: p, source }) => ({
    cache_read_per_mtok: p.cacheRead ?? null,
    cache_write_1h_per_mtok: p.cacheWrite1h ?? null,
    cache_write_5m_per_mtok: p.cacheWrite5m ?? null,
    context_window: p.contextWindow,
    input_per_mtok: p.input,
    min_prompt_tokens: (p.promptOver ?? -1) + 1,
    model: p.model,
    output_per_mtok: p.output,
    source,
    valid_from: `${p.validFrom}T00:00:00Z`,
  }));
  const loaded = JSON.stringify(rows);
  // Writing the same prices again would mark every Session's totals stale.
  const [changed]: { changed: boolean }[] = await tx`
      WITH loaded AS (
        SELECT * FROM jsonb_populate_recordset(NULL::model_prices, ${loaded}::text::jsonb)
      )
      SELECT EXISTS (TABLE loaded EXCEPT TABLE model_prices)
          OR EXISTS (TABLE model_prices EXCEPT TABLE loaded) AS changed
    `;
  if (changed?.changed === true) {
    await tx`DELETE FROM model_prices`;
    await tx`
        INSERT INTO model_prices
        SELECT * FROM jsonb_populate_recordset(NULL::model_prices, ${loaded}::text::jsonb)
      `;
  }
};

// The same in a transaction of its own.
export const syncPrices = (sql: SQL, loaded: Loaded): Promise<void> =>
  sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${MIGRATION_LOCK}))`;
    await writePrices(tx, loaded);
  });
