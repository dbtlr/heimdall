import { beforeAll, describe, expect, test } from 'bun:test';

import { SQL } from 'bun';

import { applyFetchedPrices, startFetch, updateFetchedPrices } from './fetched-prices.ts';
import { MIGRATION_LOCK } from './migrations.ts';
import { LITELLM_PRICE_LIST } from './price-list.ts';
import type { ListedEntry, ListedModel } from './price-list.ts';
import { syncPrices } from './price-table.ts';
import type { PriceEntry } from './prices.ts';
import { refreshSessionInsight } from './stored-insight.ts';
import { migratedDatabase, startTestServer } from './testing/postgres.ts';
import { seedRequests } from './testing/requests.ts';

beforeAll(startTestServer, 60_000);

const MODEL = 'test-model';
const DAY_MS = 86_400_000;

const days = async (sql: SQL) => {
  const [row]: { today: string }[] =
    await sql`SELECT to_char((now() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS today`;
  const today = row?.today ?? '';
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
  return { today, yesterday };
};

const LISTED: ListedEntry = {
  cacheRead: 0.3,
  cacheWrite5m: 3.75,
  contextWindow: 1_000_000,
  input: 3,
  model: MODEL,
  output: 15,
};
const listed = (...entries: Partial<ListedEntry>[]): ListedModel => ({
  entries: entries.map((entry) => ({ ...LISTED, ...entry })),
  model: entries[0]?.model ?? MODEL,
});

const TABLED: PriceEntry = {
  cacheRead: 0.3,
  cacheWrite5m: 3.75,
  contextWindow: 200_000,
  input: 3,
  model: MODEL,
  output: 15,
  validFrom: '2026-01-01',
};

const prepared = async (prices: { bundled?: PriceEntry[]; configured?: PriceEntry[] } = {}) => {
  const db = await migratedDatabase();
  await syncPrices(db.sql, { bundled: [], configured: [], ...prices });
  await db.sql`DELETE FROM stale_ranges`;
  return db;
};

const appliedNow = async (sql: SQL, models: readonly ListedModel[]) =>
  applyFetchedPrices(sql, models, await startFetch(sql));

const fetchedRows = async (sql: SQL) => {
  const rows: {
    model: string;
    valid_from: string;
    min_prompt_tokens: string;
    input: string;
    output: string;
    cache_read: string | null;
    context_window: string;
  }[] = await sql`
    SELECT model, to_char(valid_from AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS valid_from,
           min_prompt_tokens::text, input_per_mtok::text AS input, output_per_mtok::text AS output,
           cache_read_per_mtok::text AS cache_read, context_window::text
    FROM fetched_model_prices ORDER BY model, valid_from, min_prompt_tokens
  `;
  return rows.map(
    (r) =>
      `${r.model} ${r.valid_from} over ${String(Number(r.min_prompt_tokens) - 1)}: ${String(Number(r.input))}/${String(Number(r.output))}/${r.cache_read === null ? '-' : String(Number(r.cache_read))} window ${r.context_window}`,
  );
};

const staleMarks = async (sql: SQL) => {
  const [row]: { n: number }[] = await sql`SELECT count(*)::int AS n FROM stale_ranges`;
  return row?.n;
};

const costs = async (sql: SQL) => {
  const rows: { cost_usd: string | null; request_id: string }[] = await sql`
    SELECT request_id, cost_usd FROM insight.requests ORDER BY request_id
  `;
  return Object.fromEntries(
    rows.map((row) => [row.request_id, row.cost_usd === null ? null : Number(row.cost_usd)]),
  );
};

describe('a model the table has never priced', () => {
  test('is priced from 2020-01-01 at the list price and window, so earlier requests are priced after refresh', async () => {
    await using db = await prepared();
    await seedRequests(db.sql, [{ at: '2024-05-01T00:00:00Z', id: 'old', input: 100_000 }]);
    await refreshSessionInsight(db.sql);
    const [before]: { cost_usd: string | null }[] =
      await db.sql`SELECT cost_usd FROM insight.session_totals`;
    expect(before?.cost_usd).toBeNull();

    const applied = await appliedNow(db.sql, [listed({}, { input: 6, promptOver: 200_000 })]);

    expect(applied).toEqual({
      added: [{ from: '2020-01-01', model: MODEL, tiers: [0, 200_000] }],
      skipped: [],
    });
    expect(await fetchedRows(db.sql)).toEqual([
      'test-model 2020-01-01 over -1: 3/15/0.3 window 1000000',
      'test-model 2020-01-01 over 200000: 6/15/0.3 window 1000000',
    ]);
    await refreshSessionInsight(db.sql);
    const [after]: { cost_usd: string | null }[] =
      await db.sql`SELECT cost_usd FROM insight.session_totals`;
    expect(Number(after?.cost_usd)).toBe(0.3);
  });
});

describe('a model the table already prices', () => {
  test('applies changed prices from today keeping the table window, replaces same-day entries, and skips unchanged lists', async () => {
    await using db = await prepared({ bundled: [{ ...TABLED, input: 4 }] });
    const { today, yesterday } = await days(db.sql);
    await seedRequests(db.sql, [
      { at: `${yesterday}T23:59:59Z`, id: 'a-yesterday', input: 1_000_000 },
      { at: `${today}T00:00:00Z`, id: 'b-today', input: 1_000_000 },
    ]);
    await db.sql`DELETE FROM stale_ranges`;

    expect(await appliedNow(db.sql, [listed({ contextWindow: 5, input: 4 })])).toEqual({
      added: [],
      skipped: [],
    });
    expect(await staleMarks(db.sql)).toBe(0);

    const applied = await appliedNow(db.sql, [listed({ input: 3 })]);
    expect(applied.added).toEqual([{ from: today, model: MODEL, tiers: [0] }]);
    expect(await costs(db.sql)).toEqual({ 'a-yesterday': 4, 'b-today': 3 });

    await db.sql`DELETE FROM stale_ranges`;
    expect(await appliedNow(db.sql, [listed({ input: 3 })])).toEqual({ added: [], skipped: [] });
    expect(await staleMarks(db.sql)).toBe(0);

    await appliedNow(db.sql, [listed({ input: 2 })]);
    expect(await fetchedRows(db.sql)).toEqual([
      `test-model ${today} over -1: 2/15/0.3 window 200000`,
    ]);
  });

  test('detects cache-write (5m/1h) and absent-vs-present price changes', async () => {
    const { cacheRead: _absent, ...withoutCacheRead } = LISTED;
    await using db = await prepared({
      bundled: [
        { ...TABLED, cacheWrite1h: 6, model: 'm-5m' },
        { ...TABLED, cacheWrite1h: 6, model: 'm-1h' },
        { ...TABLED, model: 'm-absent' },
      ],
    });
    const { today } = await days(db.sql);

    const applied = await appliedNow(db.sql, [
      listed({ cacheWrite1h: 6, cacheWrite5m: 4, model: 'm-5m' }),
      listed({ cacheWrite1h: 7.5, model: 'm-1h' }),
      { entries: [{ ...withoutCacheRead, model: 'm-absent' }], model: 'm-absent' },
    ]);

    expect(applied.added).toEqual([
      { from: today, model: 'm-5m', tiers: [0] },
      { from: today, model: 'm-1h', tiers: [0] },
      { from: today, model: 'm-absent', tiers: [0] },
    ]);
  });

  test('writes new tiers with the base window (even at base price), uses list window if only future bundled exists, and keeps dropped models', async () => {
    await using db = await prepared({
      bundled: [TABLED, { ...TABLED, model: 'future-only', validFrom: '2999-01-01' }],
    });
    const { today } = await days(db.sql);

    await appliedNow(db.sql, [
      listed({}, { promptOver: 100_000 }, { input: 6, promptOver: 272_000 }),
      listed({ model: 'future-only' }),
      listed({ model: 'other-model' }),
    ]);
    await appliedNow(db.sql, [listed({ model: 'other-model' })]);

    expect(await fetchedRows(db.sql)).toEqual([
      `future-only ${today} over -1: 3/15/0.3 window 1000000`,
      'other-model 2020-01-01 over -1: 3/15/0.3 window 1000000',
      `test-model ${today} over 100000: 3/15/0.3 window 200000`,
      `test-model ${today} over 272000: 6/15/0.3 window 200000`,
    ]);
  });
});

describe('the entry a tier is compared with is the one the views price it by', () => {
  test('compares against older configured or fetched entries over newer bundled ones, and against newer fetched entries', async () => {
    await using db = await prepared({
      bundled: [{ ...TABLED, model: 'cfg-model', validFrom: '2026-06-01' }],
      configured: [{ ...TABLED, input: 5, model: 'cfg-model', validFrom: '2026-01-01' }],
    });
    await appliedNow(db.sql, [listed({ model: 'fetch-model' })]);
    await syncPrices(db.sql, {
      bundled: [
        { ...TABLED, model: 'cfg-model', validFrom: '2026-06-01' },
        { ...TABLED, input: 4, model: 'fetch-model', validFrom: '2026-06-01' },
      ],
      configured: [{ ...TABLED, input: 5, model: 'cfg-model', validFrom: '2026-01-01' }],
    });

    expect(
      await appliedNow(db.sql, [
        listed({ input: 2, model: 'cfg-model' }),
        listed({ model: 'fetch-model' }),
      ]),
    ).toEqual({ added: [], skipped: [] });

    await appliedNow(db.sql, [listed({ input: 4, model: 'fetch-model' })]);
    expect(await appliedNow(db.sql, [listed({ input: 4, model: 'fetch-model' })])).toEqual({
      added: [],
      skipped: [],
    });
  });
});

describe('a tier the list no longer gives stops applying from the fetch day', () => {
  test('drops a removed tier to base price from today and reprices a moved threshold', async () => {
    await using db = await prepared({
      bundled: [
        TABLED,
        { ...TABLED, input: 6, promptOver: 100_000 },
        { ...TABLED, model: 'moved' },
        { ...TABLED, input: 6, model: 'moved', promptOver: 100_000 },
      ],
    });
    const { today, yesterday } = await days(db.sql);
    await seedRequests(db.sql, [
      { at: `${yesterday}T12:00:00Z`, id: 'a-yesterday', input: 200_000 },
      { at: `${today}T00:00:00Z`, id: 'b-today', input: 200_000 },
      { at: `${today}T00:00:00Z`, id: 'c-between', input: 150_000, model: 'moved' },
      { at: `${today}T00:00:00Z`, id: 'd-over', input: 250_000, model: 'moved' },
    ]);

    const applied = await appliedNow(db.sql, [
      listed({}),
      listed({ model: 'moved' }, { input: 10, model: 'moved', promptOver: 200_000 }),
    ]);

    expect(applied.added).toContainEqual({ from: today, model: MODEL, tiers: [100_000] });
    expect(await costs(db.sql)).toEqual({
      'a-yesterday': 1.2,
      'b-today': 0.6,
      'c-between': 0.45,
      'd-over': 2.5,
    });
  });
});

describe('a configured entry belongs to the operator', () => {
  test('leaves a configured tier untouched while updating other tiers, and keeps configured precedence in views', async () => {
    await using db = await prepared({
      bundled: [TABLED, { ...TABLED, input: 6, promptOver: 100_000 }],
      configured: [{ ...TABLED, input: 5, validFrom: '2026-01-01' }],
    });
    const { today } = await days(db.sql);
    await seedRequests(db.sql, [
      { at: `${today}T00:00:00Z`, id: 'a-base', input: 10_000 },
      { at: `${today}T00:00:00Z`, id: 'b-high', input: 200_000 },
    ]);

    const applied = await appliedNow(db.sql, [
      listed({ input: 2 }, { input: 7, promptOver: 100_000 }),
    ]);

    expect(applied.added).toEqual([{ from: today, model: MODEL, tiers: [100_000] }]);
    expect(await fetchedRows(db.sql)).toEqual([
      `test-model ${today} over 100000: 7/15/0.3 window 200000`,
    ]);
    expect(await costs(db.sql)).toEqual({ 'a-base': 0.05, 'b-high': 1.4 });
  });
});

describe('a price that looks like a unit error', () => {
  test('enforces the 100x / 1/100x ratio boundary while applying unaffected models', async () => {
    await using db = await prepared({
      bundled: [
        { ...TABLED, input: 3, model: 'm-high' },
        { ...TABLED, input: 3, model: 'm-low' },
        { ...TABLED, input: 3, model: 'm-just-over' },
        { ...TABLED, input: 3, model: 'm-exact' },
        { ...TABLED, input: 0.57, model: 'm-round' },
      ],
    });

    const applied = await appliedNow(db.sql, [
      listed({ input: 3 * 101, model: 'm-high' }),
      listed({ input: 3 / 101, model: 'm-low' }),
      listed({ input: 300.000_001, model: 'm-just-over' }),
      listed({ input: 300, model: 'm-exact' }),
      listed({ input: 57, model: 'm-round' }),
      listed({ model: 'other' }),
    ]);

    expect(applied.added.map((a) => a.model)).toEqual(['m-exact', 'm-round', 'other']);
    expect(applied.skipped.map((s) => [s.model, s.kind])).toEqual([
      ['m-high', 'suspect'],
      ['m-low', 'suspect'],
      ['m-just-over', 'suspect'],
    ]);
  });

  test('judges new tiers against the lower tier in force, exempts configured tiers only at their exact threshold, and skips comparing zero/absent prices', async () => {
    const { cacheRead: _absent, ...withoutCacheRead } = TABLED;
    await using db = await prepared({
      bundled: [
        { ...TABLED, model: 'm-lower-tier' },
        { ...TABLED, model: 'm-cfg-base' },
        { ...TABLED, input: 6, model: 'm-cfg-base', promptOver: 100_000 },
        { ...TABLED, model: 'm-cfg-new-tier' },
        { ...withoutCacheRead, model: 'm-zero', output: 0 },
      ],
      configured: [
        { ...TABLED, input: 900, model: 'm-cfg-base' },
        { ...TABLED, input: 3, model: 'm-cfg-new-tier' },
      ],
    });
    const { today } = await days(db.sql);

    const applied = await appliedNow(db.sql, [
      listed(
        { model: 'm-lower-tier' },
        { input: 3000, model: 'm-lower-tier', promptOver: 100_000 },
      ),
      listed({ model: 'm-cfg-base' }, { input: 7, model: 'm-cfg-base', promptOver: 100_000 }),
      listed(
        { input: 3, model: 'm-cfg-new-tier' },
        { input: 600, model: 'm-cfg-new-tier', promptOver: 100_000 },
      ),
      listed({ cacheRead: 300, model: 'm-zero', output: 3000 }),
    ]);

    expect(applied.added).toEqual([
      { from: today, model: 'm-cfg-base', tiers: [100_000] },
      { from: today, model: 'm-zero', tiers: [0] },
    ]);
    expect(applied.skipped.map((s) => [s.model, s.kind])).toEqual([
      ['m-lower-tier', 'suspect'],
      ['m-cfg-new-tier', 'suspect'],
    ]);
  });
});

describe('a price over $10,000 per million tokens is implausible', () => {
  test('accepts exactly $10,000, rejects higher prices for new and existing models in any tier, and accepts later corrections', async () => {
    await using db = await prepared({
      bundled: [{ ...TABLED, cacheWrite5m: 200, model: 'existing-tier' }],
    });

    const applied = await appliedNow(db.sql, [
      listed({ input: 2_000_000, model: 'new-over' }),
      listed({ model: 'exact-ceiling', output: 10_000 }),
      listed(
        { cacheWrite5m: 200, model: 'existing-tier' },
        { cacheWrite5m: 10_001, model: 'existing-tier', promptOver: 100_000 },
      ),
    ]);

    expect(applied.added.map((a) => a.model)).toEqual(['exact-ceiling']);
    expect(applied.skipped).toEqual([
      {
        kind: 'suspect',
        model: 'new-over',
        reason:
          'Its input price, 2000000 a million tokens, is over the ceiling of 10000 a million tokens, as a unit error would be.',
      },
      {
        kind: 'suspect',
        model: 'existing-tier',
        reason:
          'Its cacheWrite5m price over 100,000 prompt tokens, 10001 a million tokens, is over the ceiling of 10000 a million tokens, as a unit error would be.',
      },
    ]);
    expect((await appliedNow(db.sql, [listed({ input: 2, model: 'new-over' })])).added).toEqual([
      { from: '2020-01-01', model: 'new-over', tiers: [0] },
    ]);
  });
});

test('waits for MIGRATION_LOCK and keeps fetched entries intact when bundled/configured prices re-sync', async () => {
  await using db = await prepared({ bundled: [{ ...TABLED, input: 4 }] });
  const holder = await db.sql.reserve();
  try {
    await holder`BEGIN`;
    await holder`SELECT pg_advisory_xact_lock(hashtext(${MIGRATION_LOCK}))`;
    let done = false;
    const applying = (async () => {
      await appliedNow(db.sql, [listed({}), listed({ model: 'new-model' })]);
      done = true;
    })();
    await Bun.sleep(150);
    expect(done).toBe(false);
    await holder`COMMIT`;
    await applying;
  } finally {
    await holder.release();
  }

  const fetched = await fetchedRows(db.sql);
  expect(fetched).toHaveLength(2);
  await syncPrices(db.sql, { bundled: [], configured: [{ ...TABLED, input: 9 }] });
  expect(await fetchedRows(db.sql)).toEqual(fetched);
});

const servedList = (input: number) =>
  Response.json({
    [MODEL]: {
      cache_read_input_token_cost: 0.3e-6,
      input_cost_per_token: input / 1e6,
      litellm_provider: 'anthropic',
      max_input_tokens: 200_000,
      mode: 'chat',
      output_cost_per_token: 15e-6,
    },
  });

test('of two overlapping fetches, the one that started later keeps its list when the other answers last', async () => {
  await using db = await prepared({ bundled: [TABLED] });
  const source = new URL(LITELLM_PRICE_LIST);
  await updateFetchedPrices({ fetch: async () => servedList(5), source, sql: db.sql });
  await using earlierSql = new SQL({ max: 1, url: db.url.href });
  await using laterSql = new SQL({ max: 1, url: db.url.href });
  const asked = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();

  const earlier = updateFetchedPrices({
    fetch: async () => {
      asked.resolve();
      await gate.promise;
      return servedList(2);
    },
    source,
    sql: earlierSql,
  });
  await asked.promise;
  await updateFetchedPrices({ fetch: async () => servedList(4), source, sql: laterSql });
  gate.resolve();

  expect(await earlier).toEqual({ added: [], skipped: [] });
  expect(await fetchedRows(db.sql)).toEqual([
    `${MODEL} ${(await days(db.sql)).today} over -1: 4/15/0.3 window 200000`,
  ]);
});
