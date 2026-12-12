import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SQL } from 'bun';

import { loadPriceOverrides, parsePriceOverrides, syncPrices } from './price-table.ts';
import type { PriceEntry } from './prices.ts';
import { BUNDLED_PRICES } from './prices.ts';
import { refreshSessionInsight } from './stored-insight.ts';
import { migratedDatabase, startTestServer } from './testing/postgres.ts';
import { seedRequests as seed } from './testing/requests.ts';

// A test run on its own would otherwise pay for `initdb` within its timeout.
beforeAll(startTestServer, 60_000);

const MODEL = 'test-model';
const PRICE: PriceEntry = {
  cacheRead: 0.5,
  cacheWrite1h: 10,
  cacheWrite5m: 5,
  contextWindow: 200_000,
  input: 4,
  model: MODEL,
  output: 20,
  validFrom: '2026-01-01',
};

const prepared = async (prices: { bundled?: PriceEntry[]; configured?: PriceEntry[] }) => {
  const db = await migratedDatabase();
  await syncPrices(db.sql, { bundled: [], configured: [], ...prices });
  return db;
};

const failureOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error;
  }
};

const costs = async (sql: SQL) => {
  const rows: { cost_usd: string | null; request_id: string }[] = await sql`
    SELECT request_id, cost_usd FROM insight.requests ORDER BY request_id
  `;
  return Object.fromEntries(
    rows.map((row) => [row.request_id, row.cost_usd === null ? null : Number(row.cost_usd)]),
  );
};

describe('a request is priced at list prices', () => {
  test('handles unsplit cache writes, clamped 1h>total writes, and unpriced token kinds', async () => {
    const { cacheWrite1h: _unpriced, ...withoutLongWrites } = PRICE;
    await using db = await prepared({
      bundled: [PRICE, { ...withoutLongWrites, model: 'no-1h' }],
    });
    await seed(db.sql, [
      { at: '2026-03-01T00:00:00Z', id: 'a-unsplit' },
      { at: '2026-03-01T00:00:00Z', id: 'b-clamped' },
      { at: '2026-03-01T00:00:00Z', cacheWrite1h: 1000, id: 'c-unpriced', model: 'no-1h' },
      { at: '2026-03-01T00:00:00Z', id: 'd-priced', input: 1_000_000, model: 'no-1h' },
    ]);
    await db.sql`
      UPDATE projected_requests
      SET cache_write_tokens = 1000000, cache_write_5m_tokens = NULL, cache_write_1h_tokens = NULL
      WHERE request_id = 'a-unsplit'
    `;
    await db.sql`
      UPDATE projected_requests
      SET cache_write_tokens = 1000000, cache_write_5m_tokens = 0, cache_write_1h_tokens = 3000000
      WHERE request_id = 'b-clamped'
    `;

    expect(await costs(db.sql)).toEqual({
      'a-unsplit': 5,
      'b-clamped': 30,
      'c-unpriced': null,
      'd-priced': 4,
    });
  });

  test('only a trailing eight-digit date is a suffix: versioned model ids keep their own entries', async () => {
    const family = { ...PRICE, input: 1, model: 'claude-opus-4' };
    const version = { ...PRICE, input: 2, model: 'claude-opus-4-6' };
    const minor = { ...PRICE, input: 3, model: 'claude-sonnet-4-5' };
    const base = { ...PRICE, input: 4, model: 'claude-sonnet-4' };
    await using db = await prepared({ bundled: [family, version, minor, base] });
    const at = '2026-03-01T00:00:00Z';
    await seed(db.sql, [
      { at, id: 'a-version', input: 1_000_000, model: 'claude-opus-4-6' },
      { at, id: 'b-version-dated', input: 1_000_000, model: 'claude-opus-4-6-20260101' },
      { at, id: 'c-family-dated', input: 1_000_000, model: 'claude-opus-4-20250514' },
      { at, id: 'd-minor', input: 1_000_000, model: 'claude-sonnet-4-5' },
      { at, id: 'e-base-dated', input: 1_000_000, model: 'claude-sonnet-4-20250514' },
      { at, id: 'f-unknown-version', input: 1_000_000, model: 'claude-opus-4-9' },
    ]);

    expect(await costs(db.sql)).toEqual({
      'a-version': 2,
      'b-version-dated': 2,
      'c-family-dated': 1,
      'd-minor': 3,
      'e-base-dated': 4,
      'f-unknown-version': null,
    });
  });
});

describe('a price applies from its date', () => {
  const OLD: PriceEntry = { ...PRICE, input: 4, validFrom: '2026-01-01' };
  const NEW: PriceEntry = { ...PRICE, input: 1, validFrom: '2026-06-01' };

  test('applies from midnight UTC regardless of database timezone, leaving earlier requests unpriced or at old prices', async () => {
    await using db = await prepared({ bundled: [OLD, NEW] });
    await seed(db.sql, [
      { at: '2025-12-31T23:59:59Z', id: 'a-too-early', input: 1_000_000 },
      { at: '2026-05-31T23:59:59Z', id: 'b-before', input: 1_000_000 },
      { at: '2026-06-01T00:00:00Z', id: 'c-on', input: 1_000_000 },
      { at: '2026-05-31T19:59:00-04:00', id: 'd-ny-before', input: 1_000_000 },
      { at: '2026-05-31T20:00:00-04:00', id: 'e-ny-midnight-utc', input: 1_000_000 },
    ]);

    expect(await costs(db.sql)).toEqual({
      'a-too-early': null,
      'b-before': 4,
      'c-on': 1,
      'd-ny-before': 4,
      'e-ny-midnight-utc': 1,
    });
  });
});

const BASE_TIER: PriceEntry = { ...PRICE, input: 4, output: 20 };
const HIGH_TIER: PriceEntry = { ...PRICE, input: 8, output: 40, promptOver: 100_000 };
const TIERED: PriceEntry[] = [BASE_TIER, HIGH_TIER];

describe('a prompt over a threshold reprices the whole request', () => {
  test('reprices input, output, cache reads/writes, and context window once prompt exceeds threshold', async () => {
    await using db = await prepared({
      bundled: [
        { ...BASE_TIER, contextWindow: 200_000 },
        {
          ...HIGH_TIER,
          cacheRead: 1,
          cacheWrite1h: 20,
          cacheWrite5m: 10,
          contextWindow: 1_000_000,
        },
      ],
    });
    await seed(db.sql, [
      { at: '2026-03-01T00:00:00Z', id: 'a-at', input: 100_000, output: 1_000_000 },
      { at: '2026-03-01T00:00:00Z', id: 'b-over', input: 100_001, output: 1_000_000 },
      { at: '2026-03-01T00:00:00Z', cacheRead: 50_000, cacheWrite5m: 50_000, id: 'c-cache-at' },
      { at: '2026-03-01T00:00:00Z', cacheRead: 50_000, cacheWrite1h: 50_001, id: 'd-cache-over' },
      { at: '2026-03-01T00:00:00Z', id: 'e-window', input: 500_000 },
    ]);

    expect(await costs(db.sql)).toEqual({
      'a-at': 20.4,
      'b-over': 40.800_008,
      'c-cache-at': 0.275,
      'd-cache-over': 1.050_02,
      'e-window': 4,
    });
    const [row]: Record<string, string>[] = await db.sql`
      SELECT context_window, context_fill_percent FROM insight.requests WHERE request_id = 'e-window'
    `;
    expect([Number(row?.context_window), Number(row?.context_fill_percent)]).toEqual([
      1_000_000, 50,
    ]);
  });

  test('dated tier changes and configured tier overrides apply independently per tier', async () => {
    const model2 = 'model-both-changed';
    const model3 = 'model-override-tier';
    await using db = await prepared({
      bundled: [
        ...TIERED,
        { ...BASE_TIER, input: 1, validFrom: '2026-06-01' },
        { ...BASE_TIER, model: model2 },
        { ...HIGH_TIER, model: model2 },
        { ...BASE_TIER, input: 1, model: model2, validFrom: '2026-06-01' },
        { ...HIGH_TIER, input: 2, model: model2, validFrom: '2026-06-01' },
        { ...BASE_TIER, model: model3 },
        { ...HIGH_TIER, model: model3 },
      ],
      configured: [{ ...HIGH_TIER, input: 6, model: model3 }],
    });
    await seed(db.sql, [
      { at: '2026-05-31T00:00:00Z', id: 'a-base-before', input: 10_000 },
      { at: '2026-05-31T00:00:00Z', id: 'b-high-before', input: 200_000 },
      { at: '2026-06-01T00:00:00Z', id: 'c-base-after', input: 10_000 },
      { at: '2026-06-01T00:00:00Z', id: 'd-high-unchanged', input: 200_000 },
      { at: '2026-06-01T00:00:00Z', id: 'e-both-high-after', input: 200_000, model: model2 },
      { at: '2026-03-01T00:00:00Z', id: 'f-override-base', input: 10_000, model: model3 },
      { at: '2026-03-01T00:00:00Z', id: 'g-override-high', input: 200_000, model: model3 },
    ]);

    expect(await costs(db.sql)).toEqual({
      'a-base-before': 0.04,
      'b-high-before': 1.6,
      'c-base-after': 0.01,
      'd-high-unchanged': 1.6,
      'e-both-high-after': 0.4,
      'f-override-base': 0.04,
      'g-override-high': 1.2,
    });
  });
});

describe('a configured price overrides the bundled one', () => {
  test('applies from its date, beats later bundled entries, prices custom models, and stops applying when removed', async () => {
    await using db = await prepared({
      bundled: [PRICE, { ...PRICE, input: 2, validFrom: '2026-09-01' }],
      configured: [
        { ...PRICE, input: 3, validFrom: '2026-06-01' },
        { ...PRICE, model: 'custom-model' },
      ],
    });
    await seed(db.sql, [
      { at: '2026-05-31T00:00:00Z', id: 'a-before', input: 1_000_000 },
      { at: '2026-07-01T00:00:00Z', id: 'b-between', input: 1_000_000 },
      { at: '2026-10-01T00:00:00Z', id: 'c-after-bundled', input: 1_000_000 },
      { at: '2026-03-01T00:00:00Z', id: 'd-custom', input: 1_000_000, model: 'custom-model' },
    ]);

    expect(await costs(db.sql)).toEqual({
      'a-before': 4,
      'b-between': 3,
      'c-after-bundled': 3,
      'd-custom': 4,
    });

    await syncPrices(db.sql, { bundled: [PRICE], configured: [] });
    expect(await costs(db.sql)).toEqual({
      'a-before': 4,
      'b-between': 4,
      'c-after-bundled': 4,
      'd-custom': null,
    });
  });
});

const storeFetched = async (sql: SQL, entries: PriceEntry[]) => {
  for (const entry of entries) {
    // oxlint-disable-next-line no-await-in-loop -- a few rows, in order.
    await sql`
      INSERT INTO fetched_model_prices (
        model, valid_from, input_per_mtok, output_per_mtok, cache_read_per_mtok,
        cache_write_5m_per_mtok, cache_write_1h_per_mtok, context_window, min_prompt_tokens
      )
      VALUES (
        ${entry.model}, ${`${entry.validFrom}T00:00:00Z`}, ${entry.input}, ${entry.output},
        ${entry.cacheRead ?? null}, ${entry.cacheWrite5m ?? null}, ${entry.cacheWrite1h ?? null},
        ${entry.contextWindow}, ${(entry.promptOver ?? -1) + 1}
      )
    `;
  }
};

describe('within a prompt tier, the source decides before the date', () => {
  test('prefers configured over fetched over bundled within a tier, latest date within a source, and highest tier before source', async () => {
    await using db = await prepared({
      bundled: [PRICE, { ...PRICE, input: 2, validFrom: '2026-09-01' }],
      configured: [
        { ...PRICE, input: 5, model: 'cfg-vs-fetch', validFrom: '2026-03-01' },
        { ...BASE_TIER, input: 1, model: 'tier-first' },
      ],
    });
    await storeFetched(db.sql, [
      { ...PRICE, input: 3, validFrom: '2026-06-01' },
      { ...PRICE, input: 3, model: 'cfg-vs-fetch', validFrom: '2026-01-01' },
      { ...PRICE, input: 2, model: 'cfg-vs-fetch', validFrom: '2026-06-01' },
      { ...PRICE, input: 3, model: 'fetch-only', validFrom: '2026-01-01' },
      { ...PRICE, input: 2, model: 'fetch-only', validFrom: '2026-06-01' },
      { ...BASE_TIER, model: 'tier-first' },
      { ...HIGH_TIER, model: 'tier-first' },
    ]);
    await seed(db.sql, [
      { at: '2026-05-01T00:00:00Z', id: 'a-before-fetched', input: 1_000_000 },
      { at: '2026-10-01T00:00:00Z', id: 'b-fetched-over-bundled', input: 1_000_000 },
      { at: '2026-02-01T00:00:00Z', id: 'c-before-cfg', input: 1_000_000, model: 'cfg-vs-fetch' },
      {
        at: '2026-07-01T00:00:00Z',
        id: 'd-cfg-over-fetch',
        input: 1_000_000,
        model: 'cfg-vs-fetch',
      },
      { at: '2026-02-01T00:00:00Z', id: 'e-fetch-early', input: 1_000_000, model: 'fetch-only' },
      { at: '2026-07-01T00:00:00Z', id: 'f-fetch-late', input: 1_000_000, model: 'fetch-only' },
      { at: '2026-03-01T00:00:00Z', id: 'g-tier-base', input: 10_000, model: 'tier-first' },
      { at: '2026-03-01T00:00:00Z', id: 'h-tier-high', input: 200_000, model: 'tier-first' },
    ]);

    expect(await costs(db.sql)).toEqual({
      'a-before-fetched': 4,
      'b-fetched-over-bundled': 3,
      'c-before-cfg': 3,
      'd-cfg-over-fetch': 5,
      'e-fetch-early': 3,
      'f-fetch-late': 2,
      'g-tier-base': 0.01,
      'h-tier-high': 1.6,
    });
  });
});

describe('an unpriced request is never free', () => {
  test('splits cost by token kind, computes context fill, and leaves unknown models null across all cost and window fields', async () => {
    await using db = await prepared({ bundled: [PRICE] });
    await seed(db.sql, [
      {
        at: '2026-03-01T00:00:00Z',
        cacheRead: 2_000_000,
        cacheWrite1h: 100_000,
        cacheWrite5m: 1_000_000,
        id: 'a-parts',
        input: 1_000_000,
        output: 500_000,
      },
      {
        at: '2026-03-01T00:00:00Z',
        cacheRead: 30_000,
        cacheWrite5m: 10_000,
        id: 'b-fill',
        input: 10_000,
      },
      { at: '2026-03-01T00:00:00Z', id: 'c-unknown', input: 1000, model: 'mystery-model' },
      { at: '2026-03-01T00:00:00Z', id: 'd-empty', model: '<synthetic>' },
    ]);

    const rows: Record<string, string | null>[] = await db.sql`
      SELECT request_id, cost_usd, input_cost_usd, output_cost_usd, cache_read_cost_usd,
             cache_write_cost_usd, context_tokens, context_window, context_fill_percent
      FROM insight.requests ORDER BY request_id
    `;
    const [partsRow, fillRow, unknownRow, emptyRow] = rows;
    const parts = [
      partsRow?.input_cost_usd,
      partsRow?.output_cost_usd,
      partsRow?.cache_read_cost_usd,
      partsRow?.cache_write_cost_usd,
    ].map(Number);
    expect(parts).toEqual([4, 10, 1, 6]);
    expect(parts.reduce((sum, part) => sum + part, 0)).toBe(Number(partsRow?.cost_usd));

    expect([
      Number(fillRow?.context_tokens),
      Number(fillRow?.context_window),
      Number(fillRow?.context_fill_percent),
    ]).toEqual([50_000, 200_000, 25]);

    for (const row of [unknownRow, emptyRow]) {
      expect([
        row?.cost_usd,
        row?.input_cost_usd,
        row?.output_cost_usd,
        row?.cache_read_cost_usd,
        row?.cache_write_cost_usd,
        row?.context_window,
        row?.context_fill_percent,
      ]).toEqual(Array(7).fill(null));
    }
  });

  test('session totals report exact sum when all priced, 0 when empty, and null cost with priced_cost_usd when any request is unpriced', async () => {
    await using db = await prepared({ bundled: [PRICE] });
    await seed(
      db.sql,
      [
        { at: '2026-03-01T00:00:00Z', id: 'p1', input: 1_000_000 },
        { at: '2026-03-01T00:00:00Z', id: 'p2', output: 1_000_000 },
      ],
      { session: 'a-priced' },
    );
    await seed(db.sql, [], { session: 'b-empty' });
    await seed(
      db.sql,
      [
        { at: '2026-03-01T00:00:00Z', id: 'm1', input: 1_000_000 },
        { at: '2026-03-01T00:00:00Z', id: 'm2', input: 1000, model: 'mystery-model' },
      ],
      { session: 'c-mixed' },
    );

    await refreshSessionInsight(db.sql);
    const totals: Record<string, string | null>[] = await db.sql`
      SELECT session_id, cost_usd, priced_cost_usd, unpriced_requests
      FROM insight.session_totals ORDER BY session_id
    `;

    expect(
      totals.map((r) => [
        r.session_id,
        r.cost_usd === null ? null : Number(r.cost_usd),
        r.priced_cost_usd === null ? null : Number(r.priced_cost_usd),
        Number(r.unpriced_requests),
      ]),
    ).toEqual([
      ['a-priced', 24, 24, 0],
      ['b-empty', 0, null, 0],
      ['c-mixed', null, 4, 1],
    ]);
  });

  test('main conversation totals exclude subagent unpriced requests and report null when a main request is unpriced', async () => {
    await using db = await prepared({ bundled: [PRICE] });
    await seed(
      db.sql,
      [
        { at: '2026-03-01T00:00:00Z', id: 's1-main', input: 1_000_000 },
        { at: '2026-03-01T00:00:00Z', id: 's1-sub', model: 'mystery-model' },
      ],
      { session: 'a-sub-unpriced' },
    );
    await seed(
      db.sql,
      [
        { at: '2026-03-01T00:00:00Z', id: 's2-main-priced', input: 1_000_000 },
        { at: '2026-03-01T00:00:00Z', id: 's2-main-unpriced', model: 'mystery-model' },
        { at: '2026-03-01T00:00:00Z', id: 's2-sub', input: 1_000_000 },
      ],
      { session: 'b-main-unpriced' },
    );
    await db.sql`UPDATE projected_requests SET agent_id = 'a1' WHERE request_id IN ('s1-sub', 's2-sub')`;

    const mainRows: Record<string, string | null>[] = await db.sql`
      SELECT session_id, cost_usd, priced_cost_usd, unpriced_requests
      FROM insight.main_conversation_totals ORDER BY session_id
    `;
    await refreshSessionInsight(db.sql);
    const wholeRows: Record<string, string | null>[] = await db.sql`
      SELECT session_id, cost_usd, unpriced_requests
      FROM insight.session_totals WHERE session_id = 'a-sub-unpriced'
    `;

    expect(
      mainRows.map((r) => [
        r.session_id,
        r.cost_usd === null ? null : Number(r.cost_usd),
        r.priced_cost_usd === null ? null : Number(r.priced_cost_usd),
        Number(r.unpriced_requests),
      ]),
    ).toEqual([
      ['a-sub-unpriced', 4, 4, 0],
      ['b-main-unpriced', null, 4, 1],
    ]);
    expect([wholeRows[0]?.cost_usd, Number(wholeRows[0]?.unpriced_requests)]).toEqual([null, 1]);
  });
});

test('no projected table stores a cost or a price', async () => {
  await using db = await migratedDatabase();

  const columns: { column_name: string; table_name: string }[] = await db.sql`
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name LIKE 'projected\\_%'
      AND (column_name ILIKE '%cost%' OR column_name ILIKE '%price%' OR column_name ILIKE '%usd%')
  `;

  expect(columns).toEqual([]);
});

describe('the bundled table', () => {
  test('satisfies structural invariants: unique keys, valid dates, positive windows, non-negative prices, no date suffixes, and base entries for all tiers', () => {
    const keys = BUNDLED_PRICES.map(
      (entry) => `${entry.model}@${entry.validFrom}@${String(entry.promptOver ?? 0)}`,
    );
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of BUNDLED_PRICES) {
      expect(entry.model).not.toMatch(/-\d{8}$/u);
      expect(entry.validFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
      expect(Number.isNaN(Date.parse(entry.validFrom))).toBe(false);
      expect(entry.contextWindow).toBeGreaterThan(0);
      for (const price of [
        entry.input,
        entry.output,
        entry.cacheRead,
        entry.cacheWrite5m,
        entry.cacheWrite1h,
      ]) {
        expect(price === undefined || price >= 0).toBe(true);
      }
    }
    for (const tier of BUNDLED_PRICES.filter((entry) => entry.promptOver !== undefined)) {
      expect(
        BUNDLED_PRICES.some(
          (entry) =>
            entry.model === tier.model &&
            entry.validFrom === tier.validFrom &&
            entry.promptOver === undefined,
        ),
      ).toBe(true);
    }
  });

  test('matches expected tiered and cache-read pricing for Haiku 5.5, gpt-6.1-sol, and Sonnet 5.5', () => {
    const haiku = BUNDLED_PRICES.filter((entry) => entry.model === 'claude-haiku-5-5');
    expect(haiku.map(({ promptOver, ...prices }) => [promptOver, prices])).toEqual([
      [
        undefined,
        {
          cacheRead: 0.01,
          cacheWrite1h: 0.2,
          cacheWrite5m: 0.125,
          contextWindow: 1_000_000,
          input: 0.1,
          model: 'claude-haiku-5-5',
          output: 0.5,
          validFrom: '2026-10-07',
        },
      ],
      [
        100_000,
        {
          cacheRead: 0.05,
          cacheWrite1h: 1,
          cacheWrite5m: 0.625,
          contextWindow: 1_000_000,
          input: 0.5,
          model: 'claude-haiku-5-5',
          output: 2.5,
          validFrom: '2026-10-07',
        },
      ],
    ]);

    const [base, high] = BUNDLED_PRICES.filter((entry) => entry.model === 'gpt-6.1-sol');
    expect([base?.input, base?.cacheRead, base?.cacheWrite5m, base?.output]).toEqual([
      2, 0.1, 2.5, 10,
    ]);
    expect(high?.promptOver).toBe(272_000);
    expect([high?.input, high?.cacheRead, high?.cacheWrite5m, high?.output]).toEqual([
      4, 0.2, 5, 15,
    ]);
    expect(base?.contextWindow).toBe(1_050_000);

    const sonnet = BUNDLED_PRICES.find((entry) => entry.model === 'claude-sonnet-5-5');
    expect((sonnet?.cacheRead ?? 0) / (sonnet?.input ?? 1)).toBeCloseTo(0.05, 6);
  });

  test('concurrent loads all succeed and leave one full table', async () => {
    await using db = await migratedDatabase();

    await Promise.all(
      Array.from({ length: 3 }, () =>
        syncPrices(db.sql, { bundled: BUNDLED_PRICES, configured: [{ ...PRICE }] }),
      ),
    );

    const [row]: { n: number }[] = await db.sql`SELECT count(*)::int AS n FROM model_prices`;
    expect(row?.n).toBe(BUNDLED_PRICES.length + 1);
  });

  test('refuses an entry for the reserved model unknown, bundled or configured, and keeps the table', async () => {
    await using db = await prepared({ bundled: [PRICE] });
    const reserved = { ...PRICE, model: 'unknown' };

    for (const prices of [
      { bundled: [reserved], configured: [] },
      { bundled: [PRICE], configured: [reserved] },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each load is refused in turn.
      const refused = await failureOf(syncPrices(db.sql, prices));
      expect((refused as Error).message).toContain('The model unknown is reserved');
    }
    const rows: { model: string }[] = await db.sql`SELECT model FROM model_prices`;
    expect(rows).toEqual([{ model: MODEL }]);
  });
});

describe('a price overrides file', () => {
  const FILE = JSON.stringify({
    prices: [
      {
        cacheRead: 0.1,
        contextWindow: 128_000,
        input: 1,
        model: 'my-model',
        output: 2,
        validFrom: '2026-07-01',
      },
    ],
  });

  test('parses valid entries and prompt tiers, and loads from disk naming the path on failure', async () => {
    expect(parsePriceOverrides(FILE)).toEqual([
      {
        cacheRead: 0.1,
        contextWindow: 128_000,
        input: 1,
        model: 'my-model',
        output: 2,
        validFrom: '2026-07-01',
      },
    ]);

    const tiers = JSON.stringify({
      prices: [
        { contextWindow: 1, input: 1, model: 'm', output: 1, validFrom: '2026-01-01' },
        {
          contextWindow: 1,
          input: 2,
          model: 'm',
          output: 2,
          promptOver: 100_000,
          validFrom: '2026-01-01',
        },
      ],
    });
    expect(parsePriceOverrides(tiers).map((entry) => entry.promptOver)).toEqual([
      undefined,
      100_000,
    ]);

    const dir = await mkdtemp(join(tmpdir(), 'heimdall-prices-'));
    try {
      const path = join(dir, 'prices.json');
      await writeFile(path, FILE);
      expect(await loadPriceOverrides(path)).toHaveLength(1);
      const missing = await failureOf(loadPriceOverrides(join(dir, 'missing.json')));
      expect((missing as Error).message).toContain('missing.json');
      await writeFile(path, '{}');
      const invalid = await failureOf(loadPriceOverrides(path));
      expect((invalid as Error).message).toContain('prices.json');
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  test('rejects invalid override payloads and refuses the reserved model unknown', () => {
    for (const text of [
      'not json',
      '{"prices":[{"model":"m","validFrom":"2026-01-01","input":1,"output":1,"contextWindow":1,"promptOver":0}]}',
      '{}',
      '{"prices":[{"model":"m","validFrom":"2026-13-45","input":1,"output":1,"contextWindow":1}]}',
      '{"prices":[{"model":"m","validFrom":"2026-01-01","input":-1,"output":1,"contextWindow":1}]}',
      '{"prices":[{"model":"m","validFrom":"2026-01-01","input":1,"output":1,"contextWindow":1,"cheap":true}]}',
      '{"prices":[{"model":"m-20260101","validFrom":"2026-01-01","input":1,"output":1,"contextWindow":1}]}',
      '{"prices":[{"model":"m","validFrom":"2026-01-01","input":1,"output":1,"contextWindow":1},{"model":"m","validFrom":"2026-01-01","input":2,"output":1,"contextWindow":1}]}',
    ]) {
      expect(() => parsePriceOverrides(text)).toThrow();
    }

    expect(() =>
      parsePriceOverrides(
        '{"prices":[{"model":"unknown","validFrom":"2026-01-01","input":1,"output":1,"contextWindow":1}]}',
      ),
    ).toThrow('prices.0.model: The model unknown is reserved');
  });
});
