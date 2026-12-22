import {
  appliedSettings,
  deliveryArea,
  hubStatusRecorder,
  LITELLM_PRICE_LIST,
  PASS_SCHEDULES,
  recordListening,
  runningSettings,
  testLimits,
} from '@heimdall/hub/testing';
import type { SQL } from 'bun';

// The `[conditions]` section the sample Hub reads from hub.toml: a fleet
// default for disk, and two Systems with limits of their own.
const CONDITIONS = {
  disk: { alert: 92, warning: 85 },
  systems: {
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
// the fields each level set, every timer pass's latest run, and its listening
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
        'price-source': { kind: 'list', url: new URL(LITELLM_PRICE_LIST) },
      },
      priceOverrideModels: undefined,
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
  clock.now = now;
  for (const pass of PASSES) {
    // oxlint-disable-next-line no-await-in-loop -- one pass at a time, as serve records them.
    await status.pass(pass, async () => {});
  }
  await recordListening(sql, now);
};
