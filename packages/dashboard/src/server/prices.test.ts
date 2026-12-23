import { expect, test } from 'bun:test';

import {
  changeSettings,
  NOW,
  priceEdits,
  PRICES_AREA,
  refreshSessionInsight,
  startHub,
  testPrices,
  timeline,
} from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import { LITELLM_PRICE_LIST, PRICES_MAX_MODELS, PricesReadSchema } from '@heimdall/schema';

import { MINUTE, started, STARTED } from './hub-settings-testing.ts';
import { readHubSettings } from './hub-settings.ts';
import { readPrices } from './prices.ts';

const DAY = 86_400;

const read = async (h: Hub, model?: string) =>
  PricesReadSchema.parse(
    await readPrices(h.db.sql, { now: NOW, query: model === undefined ? {} : { model } }),
  );

const change = (h: Hub, input: Parameters<typeof priceEdits>[0], now = NOW) =>
  h.db.sql.begin((tx) =>
    changeSettings(tx, PRICES_AREA, {
      ...priceEdits(input),
      actor: { id: '5', kind: 'client', name: 'agent' },
      now,
      operation: 'change_prices',
      section: undefined,
    }),
  );

const OWN = {
  contextWindow: 400_000,
  input: 2,
  model: 'gpt-5',
  output: 9,
  validFrom: '2026-10-01',
};

// Two requests of a priced model and one that nothing prices.
const seeded = async (h: Hub) => {
  await timeline(NOW).addSession(h.db.sql, {
    id: 's-1',
    requests: [
      { at: -2 * DAY, model: 'gpt-5-20250807' },
      { at: -DAY, model: 'gpt-5' },
      { at: -DAY, model: 'local-coder-30b' },
    ],
    system: 'laptop-1',
  });
};

test('each model in use reads its price today with where it came from, and one no source prices reads none', async () => {
  await using h = await startHub();
  await started(h);
  await seeded(h);

  const prices = await read(h);

  expect(prices.models).toMatchObject([
    {
      current: [{ input: 1.25, promptOver: null, source: 'bundled' }],
      history: null,
      model: 'gpt-5',
      requests: 2,
      unpricedRequests: 0,
    },
    { current: [], model: 'local-coder-30b', requests: 1, unpricedRequests: 1 },
  ]);
  expect(prices.source).toMatchObject({
    active: { kind: 'off' },
    stored: { origin: 'imported', value: { kind: 'off' } },
  });
  expect(prices).toMatchObject({ latest: null, overrides: [] });
});

test('a stored override is pending beside the price in use, then active while the totals still recalculate', async () => {
  await using h = await startHub();
  await started(h);
  const running = testPrices(h.db.sql, { startedAt: STARTED });
  await running.start();
  await seeded(h);
  expect((await read(h)).recalculation).toEqual({ failed: 0, sessions: 1, waiting: 0 });

  await change(h, { add: [OWN, { ...OWN, input: 4, promptOver: 200_000 }] });
  const pending = await read(h, 'gpt-5');
  expect(pending.version).toMatchObject({ activeVersion: 1, state: 'pending', storedVersion: 2 });
  expect(pending.models[0]?.current).toMatchObject([{ source: 'bundled' }]);
  expect(pending.overrides).toMatchObject([
    {
      field: 'override.gpt-5@2026-10-01',
      origin: 'set',
      promptOver: null,
      setBy: { name: 'agent' },
    },
    { promptOver: 200_000 },
  ]);

  await running.refresh();
  const active = await read(h, 'gpt-5');
  expect(active.version).toMatchObject({ state: 'active' });
  expect(active.recalculation).toEqual({ failed: 0, sessions: 1, waiting: 1 });
  expect(active.models[0]?.current).toMatchObject([
    { from: '2026-10-01', input: 2, promptOver: null, source: 'override' },
    { input: 4, promptOver: 200_000, source: 'override' },
  ]);
  expect(active.models[0]?.history).toHaveLength(3);

  await refreshSessionInsight(h.db.sql);
  expect((await read(h)).recalculation).toEqual({ failed: 0, sessions: 1, waiting: 0 });
  await h.db.sql`
    INSERT INTO stale_sessions (harness, system, source, session_id, stretches, totals, repriced, attempts)
    SELECT harness, system, source, session_id, false, true, true, 3 FROM projected_sessions`;
  expect((await read(h)).recalculation).toEqual({ failed: 1, sessions: 1, waiting: 0 });

  await change(h, { remove: [{ model: 'gpt-5', validFrom: '2026-10-01' }] }, NOW + MINUTE);
  expect((await read(h)).latest).toMatchObject({
    fields: [],
    removed: ['override.gpt-5@2026-10-01'],
    setBy: { kind: 'client', name: 'agent' },
  });
});

test('a price change leaves the Sessions that used no changed model out of the count, before and after the Hub finds them', async () => {
  await using h = await startHub();
  await started(h);
  const running = testPrices(h.db.sql, { startedAt: STARTED });
  await running.start();
  await seeded(h);
  await timeline(NOW).addSession(h.db.sql, {
    id: 's-2',
    requests: [{ at: -DAY, model: 'local-coder-30b' }],
    system: 'laptop-1',
  });

  await change(h, { add: [{ ...OWN, model: 'never-used' }] });
  await running.refresh();
  expect((await read(h)).recalculation).toEqual({ failed: 0, sessions: 2, waiting: 0 });

  await change(h, { add: [OWN] }, NOW + MINUTE);
  await running.refresh();
  const affected = { failed: 0, sessions: 2, waiting: 1 };
  expect((await read(h)).recalculation).toEqual(affected);
  await h.db.sql`SELECT expand_stale_ranges()`;
  expect((await read(h)).recalculation).toEqual(affected);
});

test('a Hub that was given no source reads as fetching from the built-in list', async () => {
  await using h = await startHub();
  await started(h, { prices: {} });
  expect((await read(h)).source).toMatchObject({
    active: { kind: 'list', url: LITELLM_PRICE_LIST },
    origin: 'builtin',
    stored: null,
  });
});

test('while a change of the source is pending, the one in use is not said to come from it', async () => {
  await using h = await startHub();
  await started(h, { prices: {} });
  await change(h, { source: 'off' });
  expect((await read(h)).source).toMatchObject({
    active: { kind: 'list', url: LITELLM_PRICE_LIST },
    origin: 'builtin',
    stored: { setBy: { name: 'agent' }, value: { kind: 'off' } },
  });
  await testPrices(h.db.sql, { startedAt: STARTED }).start();
  expect((await read(h)).source).toMatchObject({ active: { kind: 'off' }, origin: 'stored' });
});

test('a Hub of the previous release reads as fetching from the source it started with, as hub_settings says', async () => {
  await using h = await startHub();
  await started(h);
  const value = { kind: 'list', url: 'https://prices.example/list.json' };
  // Its status row has the applied record and no stored settings in use.
  await h.db.sql`UPDATE hub_status SET settings = NULL,
    applied = applied || ${h.db.sql.json({ priceSource: { source: 'file', value } })}::jsonb`;
  expect((await read(h)).source).toMatchObject({ active: value, origin: 'file' });
  const settings = await readHubSettings(h.db.sql, { now: NOW, query: {} });
  expect(settings?.prices.source).toMatchObject({ source: 'file', value });
  // A record that another start left says nothing of this Hub.
  await h.db.sql`UPDATE hub_status SET started_at = started_at + interval '1 minute'`;
  expect((await read(h)).source).toMatchObject({ active: null, origin: 'unknown' });
});

test('a list address reads without its query, and an answer caps its models and counts the rest', async () => {
  await using h = await startHub();
  await started(h, { prices: { source: 'https://prices.example/list.json?key=s3cret' } });
  const many = PRICES_MAX_MODELS + 3;
  await change(h, {
    add: Array.from({ length: many }, (_, n) => ({ ...OWN, model: `model-${String(n)}` })),
  });

  const prices = await read(h);

  expect(prices.source.active).toEqual({ kind: 'list', url: 'https://prices.example/list.json?…' });
  expect(prices.source.stored?.value).toEqual(prices.source.active!);
  expect(JSON.stringify(prices)).not.toContain('s3cret');
  expect(prices.models).toHaveLength(PRICES_MAX_MODELS);
  expect(prices.omitted.models).toBe(3);
  const whole = await readPrices(h.db.sql, { isWhole: true, now: NOW, query: {} });
  expect(whole.models).toHaveLength(many);
});
