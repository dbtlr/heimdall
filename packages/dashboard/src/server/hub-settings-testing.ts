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
} from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';

// Hubs that recorded what they applied, for the Hub settings read and the
// `hub_settings` MCP tool's tests.

export const SECRET_URL = 'postgres://heimdall:db-s3cret@db.example:5432/heimdall';
export const MINUTE = 60_000;
export const STARTED = NOW - 60 * MINUTE;
const PASSES = {
  conditions: { budgetMs: 30_000, intervalMs: 60_000 },
  listening: { budgetMs: 30_000, intervalMs: 30_000 },
  prices: { budgetMs: 180_000, intervalMs: 3_600_000, off: true as const },
};

export type Start = Parameters<typeof appliedSettings>[0];

// The applied record of a Hub started with nothing but its database URL in
// the environment, changed by `change`.
export const startOf = (change: Partial<Start> = {}): Start => ({
  argv: ['serve'],
  config: {},
  delivery: undefined,
  env: { HEIMDALL_DATABASE_URL: SECRET_URL },
  listening: '127.0.0.1:8080',
  options: {
    host: '127.0.0.1',
    'insight-reader': undefined,
    port: '8080',
    'price-source': { kind: 'off' },
  },
  priceOverrideModels: undefined,
  ...change,
});

// A Hub that started an hour ago with `start`, or recorded nothing of what it
// applied when `start` is null, judging Conditions by `section`, and last
// heard `heardAt`.
export const started = async (
  h: Hub,
  {
    heardAt = NOW,
    section,
    start = startOf(),
  }: { heardAt?: number; section?: unknown; start?: Start | null } = {},
) => {
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });
  const status = hubStatusRecorder({ now: () => STARTED, sql: h.db.sql, warn: () => {} });
  await status.start({
    ...(start === null ? {} : { applied: appliedSettings(start) }),
    deliveryConfigured: start?.delivery !== undefined,
    passes: PASSES,
    version: '1.2.3',
  });
  await storeConditionLimits(h.db.sql, parseConditionLimits(section), conditionOverrides(section));
  await recordListening(h.db.sql, heardAt);
};
