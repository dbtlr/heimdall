import {
  appliedSettings,
  conditionOverrides,
  hubStatusRecorder,
  NOW,
  parseConditionLimits,
  push,
  recordListening,
  report,
  storeConditionLimits,
  testDelivery,
  testLimits,
  testPrices,
  testRetention,
} from '@heimdall/hub/testing';
import type { Hub, PriceInputs } from '@heimdall/hub/testing';
import { BUILTIN_RETENTION } from '@heimdall/schema';

// Hubs that recorded what they applied, for the Hub settings read and the
// `hub_settings` MCP tool's tests.

export const SECRET_URL = 'postgres://heimdall:db-s3cret@db.example:5432/heimdall';
export const MINUTE = 60_000;
export const STARTED = NOW - 60 * MINUTE;
const PASSES = {
  conditions: { budgetMs: 30_000, intervalMs: 60_000 },
  listening: { budgetMs: 30_000, intervalMs: 30_000 },
  prices: { budgetMs: 180_000, intervalMs: 3_600_000 },
};

export type Start = Parameters<typeof appliedSettings>[0];

// The applied record of a Hub started with nothing but its database URL in
// the environment, changed by `change`.
export const startOf = (change: Partial<Start> = {}): Start => ({
  argv: ['serve'],
  config: {},
  env: { HEIMDALL_DATABASE_URL: SECRET_URL },
  listening: '127.0.0.1:8080',
  options: {
    host: '127.0.0.1',
    'insight-reader': undefined,
    port: '8080',
  },
  windows: BUILTIN_RETENTION,
  ...change,
});

// A Hub that started an hour ago with `start`, or recorded nothing of what it
// applied when `start` is null, judging Conditions by `section`, and last
// heard `heardAt`. The one that recorded nothing is older than stored settings.
// It delivers by `delivery`, its `[delivery]` section, and imported `prices`. Answers the limits the newer
// one uses.
export const started = async (
  h: Hub,
  {
    delivery,
    heardAt = NOW,
    prices = { source: 'off' },
    section,
    start = startOf(),
  }: {
    delivery?: unknown;
    heardAt?: number;
    prices?: PriceInputs | undefined;
    section?: unknown;
    start?: Start | null;
  } = {},
) => {
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });
  const status = hubStatusRecorder({ now: () => STARTED, sql: h.db.sql, warn: () => {} });
  await status.start({
    ...(start === null ? {} : { applied: appliedSettings(start) }),
    deliveryConfigured: delivery !== undefined,
    passes: PASSES,
    version: '1.2.3',
  });
  const limits = testLimits(h.db.sql, { section, startedAt: STARTED });
  if (start === null) {
    await h.db.sql.begin((tx) =>
      storeConditionLimits(tx, parseConditionLimits(section), conditionOverrides(section)),
    );
  } else {
    await limits.start();
    await testDelivery(h.db.sql, {
      home: h.home,
      section: delivery,
      startedAt: STARTED,
    }).running.start();
    await testPrices(h.db.sql, { section: prices, startedAt: STARTED }).start();
    await testRetention(h.db.sql, { startedAt: STARTED }).start();
  }
  await recordListening(h.db.sql, heardAt);
  return limits;
};
