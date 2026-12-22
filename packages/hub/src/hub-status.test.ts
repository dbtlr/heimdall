import { beforeAll, describe, expect, test } from 'bun:test';

import { HubAppliedSchema } from '@heimdall/schema';
import type { HubApplied } from '@heimdall/schema';
import type { SQL } from 'bun';

import { conditionOverrides } from './applied-settings.ts';
import { parseConditionLimits, storeConditionLimits } from './condition-limits.ts';
import { hubStatusRecorder } from './hub-status.ts';
import type { PassRecord } from './hub-status.ts';
import { PASS_SCHEDULES } from './serve.ts';
import { configArgs, configFile, hubConfig, invoke } from './testing/cli.ts';
import { startHub } from './testing/hub.ts';
import { migratedDatabase, startTestServer } from './testing/postgres.ts';
import { HUB_VERSION } from './version.ts';

// A test run on its own would otherwise pay for `initdb` within its timeout.
beforeAll(startTestServer, 60_000);

const T0 = 1_800_000_000_000;
const SCHEDULE = { conditions: { budgetMs: 30_000, intervalMs: 60_000 } };

const statusRow = async (sql: SQL) => {
  const [row]: {
    version: string;
    started_at: Date;
    delivery_configured: boolean;
    last_runs: Record<string, PassRecord>;
  }[] = await sql`SELECT version, started_at, delivery_configured, last_runs FROM hub_status`;
  return row;
};

const recorder = (sql: SQL, clock: { now: number }, warnings: string[] = []) =>
  hubStatusRecorder({
    now: () => clock.now,
    sql,
    warn: (message) => {
      warnings.push(message);
    },
  });

describe('the status recorder', () => {
  test('start stores the version, start time, delivery flag, and each pass schedule, replacing the last process', async () => {
    await using h = await startHub();
    const clock = { now: T0 };
    const status = recorder(h.db.sql, clock);
    await status.start({ deliveryConfigured: true, passes: SCHEDULE, version: 'test-version' });
    await status.pass('conditions', async () => {});
    expect(await statusRow(h.db.sql)).toMatchObject({
      delivery_configured: true,
      started_at: new Date(T0),
      version: 'test-version',
    });
    await status.start({
      deliveryConfigured: false,
      passes: { prune: { budgetMs: 1, intervalMs: 2 } },
      version: 'next',
    });
    expect((await statusRow(h.db.sql))?.last_runs).toEqual({
      prune: { budget_ms: 1, interval_ms: 2 },
    });
  });

  test('start records what the Hub applied, and a start without it records none', async () => {
    await using h = await startHub();
    const status = recorder(h.db.sql, { now: T0 });
    const applied = { listening: '127.0.0.1:8080' } as unknown as HubApplied;
    await status.start({ applied, deliveryConfigured: false, passes: SCHEDULE, version: 'test' });
    const appliedOf = async () =>
      ((await h.db.sql`SELECT applied FROM hub_status`) as { applied: unknown }[])[0]?.applied;
    expect(await appliedOf()).toEqual({ ...applied, startedAt: T0 });
    await status.start({ deliveryConfigured: false, passes: SCHEDULE, version: 'test' });
    expect(await appliedOf()).toBeNull();
  });

  test('a pass that is off records that in place of run times', async () => {
    await using h = await startHub();
    const status = recorder(h.db.sql, { now: T0 });
    await status.start({
      deliveryConfigured: false,
      passes: { prices: { budgetMs: 1, intervalMs: 2, off: true } },
      version: 'test',
    });
    expect((await statusRow(h.db.sql))?.last_runs).toEqual({
      prices: { budget_ms: 1, interval_ms: 2, off: true },
    });
  });

  test('a pass records when it started before its work runs, then when it finished and succeeded', async () => {
    await using h = await startHub();
    const clock = { now: T0 };
    const status = recorder(h.db.sql, clock);
    await status.start({ deliveryConfigured: false, passes: SCHEDULE, version: 'test' });
    let during: PassRecord | undefined;
    await status.pass('conditions', async () => {
      during = (await statusRow(h.db.sql))?.last_runs.conditions;
      clock.now = T0 + 1234;
    });
    expect(during).toEqual({ budget_ms: 30_000, interval_ms: 60_000, started_at: T0 });
    expect((await statusRow(h.db.sql))?.last_runs.conditions).toEqual({
      budget_ms: 30_000,
      finished_at: T0 + 1234,
      interval_ms: 60_000,
      started_at: T0,
      succeeded_at: T0 + 1234,
    });
  });

  test('a pass that keeps failing keeps the time of its first failure, and a success clears it', async () => {
    await using h = await startHub();
    const clock = { now: T0 };
    const status = recorder(h.db.sql, clock);
    await status.start({ deliveryConfigured: false, passes: SCHEDULE, version: 'test' });
    await status.pass('conditions', async () => {});
    for (const at of [T0 + 60_000, T0 + 120_000]) {
      clock.now = at;
      // oxlint-disable-next-line no-await-in-loop -- one failing run after another.
      const error = await status
        .pass('conditions', async () => {
          throw new Error('judgment failed');
        })
        .catch((thrown: unknown) => thrown);
      expect(error).toEqual(new Error('judgment failed'));
    }
    expect((await statusRow(h.db.sql))?.last_runs.conditions).toMatchObject({
      failing_since: T0 + 60_000,
      finished_at: T0 + 120_000,
      started_at: T0 + 120_000,
      succeeded_at: T0,
    });
    clock.now = T0 + 180_000;
    await status.pass('conditions', async () => {});
    const run = (await statusRow(h.db.sql))?.last_runs.conditions;
    expect(run?.failing_since).toBeUndefined();
    expect(run?.succeeded_at).toBe(T0 + 180_000);
  });

  test('a failed status write warns without failing startup or a timer pass', async () => {
    await using h = await startHub({ fresh: true });
    await h.db.sql`DROP TABLE hub_status`;
    const warnings: string[] = [];
    const status = recorder(h.db.sql, { now: 123 }, warnings);
    await status.start({ deliveryConfigured: false, passes: SCHEDULE, version: 'test' });
    let ran = false;
    await status.pass('prune', async () => {
      ran = true;
    });
    expect(ran).toBe(true);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toStartWith('Could not record Hub status: ');
  });
});

describe('serve', () => {
  test('writes the start row once it listens, and every pass, delivery included, records its run', async () => {
    await using db = await migratedDatabase();
    await using config = await hubConfig(db, [
      '[delivery]',
      'url = "http://127.0.0.1:1/"',
      'topic = "heimdall-x7Qp"',
      'dashboard = "https://dashboard.example/"',
    ]);
    let runs: Record<string, PassRecord> = {};
    let row: Awaited<ReturnType<typeof statusRow>>;
    const { code } = await invoke(['serve', ...configArgs(config)], {
      whileServing: async () => {
        for (let tries = 0; tries < 200; tries += 1) {
          // oxlint-disable-next-line no-await-in-loop -- polls until every pass has run once.
          row = await statusRow(db.sql);
          runs = row?.last_runs ?? {};
          if (
            Object.values(runs).filter((run) => run.finished_at !== undefined).length ===
            Object.keys(PASS_SCHEDULES).length - 1
          ) {
            return;
          }
          // oxlint-disable-next-line no-await-in-loop -- polls until every pass has run once.
          await Bun.sleep(20);
        }
      },
    });
    expect(code).toBe(130);
    expect(row).toMatchObject({ delivery_configured: true, version: HUB_VERSION });
    expect(runs.scale?.succeeded_at).toBeNumber();
    expect(await db.sql`SELECT outcome FROM scale_passes`).toEqual([{ outcome: 'success' }]);
    expect(Object.keys(runs).toSorted()).toEqual(Object.keys(PASS_SCHEDULES).toSorted());
    // The tests' price source is off, so the prices pass records that instead.
    const { prices, ...ran } = PASS_SCHEDULES;
    expect(runs.prices).toEqual({
      budget_ms: prices.budgetMs,
      interval_ms: prices.intervalMs,
      off: true,
    });
    for (const [name, { budgetMs, intervalMs }] of Object.entries(ran)) {
      expect(runs[name]).toMatchObject({ budget_ms: budgetMs, interval_ms: intervalMs });
      expect(runs[name]?.finished_at).toBeNumber();
      expect(runs[name]?.started_at).toBeNumber();
    }
  });

  test('records what it applied and where each value came from, without secrets or paths', async () => {
    await using db = await migratedDatabase();
    await using config = await hubConfig(db, [
      '[delivery]',
      'url = "http://127.0.0.1:1/"',
      'topic = "heimdall-x7Qp"',
      'token = "tk_s3cret"',
      'dashboard = "https://dashboard.example/"',
      '[conditions.disk]',
      'alert = 92',
      '[conditions.systems.laptop-1.clock]',
      'warning = 150',
    ]);
    let applied: unknown;
    const { code } = await invoke(['serve', ...configArgs(config), '--port', '0'], {
      env: { HEIMDALL_HOST: '127.0.0.1' },
      whileServing: async () => {
        const rows: { applied: unknown }[] = await db.sql`SELECT applied FROM hub_status`;
        applied = rows[0]?.applied;
      },
    });
    expect(code).toBe(130);
    const recorded = HubAppliedSchema.parse(applied);
    expect(recorded).toMatchObject({
      conditions: { source: 'file' },
      configFile: { valuesRead: true },
      database: { source: 'file' },
      delivery: { server: '127.0.0.1:1', source: 'file', tokenSet: true },
      host: { source: 'environment', value: '127.0.0.1' },
      insightReader: { source: 'builtin', value: null },
      port: { source: 'flag', value: '0' },
      priceOverrides: { models: null, source: 'builtin' },
      priceSource: { source: 'environment', value: { kind: 'off' } },
    });
    expect(recorded.listening).toMatch(/^127\.0\.0\.1:\d+$/u);
    const text = JSON.stringify(applied);
    for (const secret of ['x7Qp', 'tk_s3cret', config.path, db.url.href]) {
      expect(text).not.toContain(secret);
    }
    const overrides = await db.sql`SELECT system, overrides FROM condition_limits ORDER BY system`;
    expect(overrides).toEqual([
      { overrides: { disk: { alert: 92 } }, system: '' },
      { overrides: { clock: { warning: 150 } }, system: 'laptop-1' },
    ]);
  });

  test('a Hub that cannot listen leaves the running Hub status row and Condition limits as they were', async () => {
    await using db = await migratedDatabase();
    const live = { prune: { budget_ms: 1, interval_ms: 2, started_at: T0 } };
    await db.sql`INSERT INTO hub_status (version, started_at, delivery_configured, last_runs)
      VALUES ('live', ${new Date(T0)}, true, ${db.sql.json(live)}::jsonb)`;
    await db.sql.begin((tx) =>
      storeConditionLimits(tx, parseConditionLimits(undefined), conditionOverrides(undefined)),
    );
    const limitsOf = () => db.sql`SELECT system, limits, overrides FROM condition_limits`;
    const liveLimits = await limitsOf();
    const holder = Bun.serve({ fetch: () => new Response(), hostname: '127.0.0.1', port: 0 });
    try {
      await using config = await configFile([
        'host = "127.0.0.1"',
        `port = ${String(holder.port)}`,
        '[database]',
        `url = "${db.url.href}"`,
        '[conditions.disk]',
        'alert = 95',
      ]);
      const { code, stderr } = await invoke(['serve', ...configArgs(config)]);
      expect(stderr).toContain('Could not listen on');
      expect(code).toBe(1);
    } finally {
      await holder.stop(true);
    }
    expect(await statusRow(db.sql)).toEqual({
      delivery_configured: true,
      last_runs: live,
      started_at: new Date(T0),
      version: 'live',
    });
    expect(await limitsOf()).toEqual(liveLimits);
  });
});
