import {
  appliedSettings,
  deliveryArea,
  hubStatusRecorder,
  PASS_SCHEDULES,
  recordListening,
  runningSettings,
  testLimits,
  testPrices,
} from '@heimdall/hub/testing';
import { BUILTIN_RETENTION } from '@heimdall/schema';
import type { SQL } from 'bun';

// The `[conditions]` section the sample Hub reads from hub.toml: a fleet
// default for disk, and three Systems with limits of their own, one of them unpaired.
const CONDITIONS = {
  disk: { alert: 92, warning: 85 },
  systems: {
    'build-2': { disk: { alert: 95, warning: 88 } },
    'laptop-1': { clock: { warning: 150 } },
    'workstation-1': { memory: { percent: 80 } },
  },
};

// The `[delivery]` section it reads. The database takes no secret from it: this box
// seals nothing and opens everything, so a Hub started on the sample asks for the
// topic and token again.
const DELIVERY = {
  dashboard: 'https://dashboard.example/',
  token: 'seed-token',
  topic: 'seed-topic',
  url: 'https://ntfy.example.net/',
};
const BOX = {
  exposure: async () => undefined,
  open: async () => '',
  seal: async () => 'sample',
};

// The price overrides it reads: one that corrects a fetched price, and a model with
// a tier of its own for long prompts.
const DAY = 86_400_000;
const pricesAt = (now: number) => {
  const day = (ago: number) => new Date(now - ago * DAY).toISOString().slice(0, 10);
  const codex = { cacheRead: 0.12, contextWindow: 400_000, model: 'gpt-5.1-codex' };
  return {
    overrides: {
      entries: [
        {
          cacheRead: 0.48,
          contextWindow: 1_000_000,
          input: 4.8,
          model: 'claude-opus-5-5',
          output: 24,
          validFrom: day(21),
        },
        { ...codex, input: 1.2, output: 9.5, validFrom: day(37) },
        { ...codex, input: 2.4, output: 14.25, promptOver: 200_000, validFrom: day(37) },
      ],
    },
  };
};

// What fetches of the price list added: a price for each model, and a later one.
const seedFetchedPrices = async (sql: SQL, now: number) => {
  const rows = [
    ['claude-opus-5-5', '2020-01-01', 5, 25],
    ['claude-sonnet-5-5', '2020-01-01', 3, 15],
    ['claude-sonnet-5-5', new Date(now - 12 * DAY).toISOString().slice(0, 10), 2.8, 14],
  ] as const;
  for (const [model, from, input, output] of rows) {
    // oxlint-disable-next-line no-await-in-loop -- three rows.
    await sql`
      INSERT INTO fetched_model_prices
        (model, valid_from, input_per_mtok, output_per_mtok, cache_read_per_mtok, context_window)
      VALUES (${model}, ${`${from}T00:00:00Z`}, ${input}, ${output}, ${input / 10}, 1000000)
      ON CONFLICT DO NOTHING`;
  }
  await sql`
    INSERT INTO fetched_price_applies (last_fetch, applied_at) VALUES (0, ${new Date(now)})
    ON CONFLICT (only_row) DO UPDATE SET applied_at = excluded.applied_at`;
};

// Every timer pass `serve` runs, each recorded once as it would be.
const PASSES = [
  'listening',
  'conditions',
  'delivery',
  'parse',
  'refresh',
  'prune',
  'scale',
  'upstreams',
  'prices',
] as const satisfies readonly (keyof typeof PASS_SCHEDULES)[];

// What a Hub started two hours before `now` recorded, as `serve` records it:
// the settings it applied and where each came from, the Condition limits and
// the fields each level set, prices and what it fetched, every timer pass's latest run, and its listening
// heartbeat. hub.toml holds the database, delivery and limits; a flag sets
// the port; the rest are built in. No secret reaches the record.
export const seedHubSettings = async (sql: SQL, now: number) => {
  const clock = { now: now - 2 * 3_600_000 };
  const status = hubStatusRecorder({ now: () => clock.now, sql, warn: console.warn });
  await status.start({
    applied: appliedSettings({
      argv: ['serve', '--port', '8080'],
      config: { conditions: CONDITIONS, database: { url: 'set' }, delivery: {} },
      env: {},
      listening: '127.0.0.1:8080',
      options: {
        host: '127.0.0.1',
        'insight-reader': undefined,
        port: '8080',
      },
      windows: BUILTIN_RETENTION,
    }),
    deliveryConfigured: true,
    passes: PASS_SCHEDULES,
    version: '0.20.0',
  });
  const startedAt = clock.now;
  await testLimits(sql, { now: () => clock.now, section: CONDITIONS, startedAt }).start();
  await runningSettings({
    area: deliveryArea({ box: BOX, local: undefined }),
    now: () => clock.now,
    section: DELIVERY,
    sql,
    startedAt,
    warn: console.warn,
  }).start();
  await testPrices(sql, { now: () => clock.now, section: pricesAt(now), startedAt }).start();
  await seedFetchedPrices(sql, now);
  clock.now = now;
  for (const pass of PASSES) {
    // oxlint-disable-next-line no-await-in-loop -- one pass at a time, as serve records them.
    await status.pass(pass, async () => {});
  }
  await recordListening(sql, now);
};
