import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SQL } from 'bun';

import { dailyFetch } from './fetched-prices.ts';
import type { PassRecord } from './hub-status.ts';
import { configArgs, configFile, hubConfig, invoke } from './testing/cli.ts';
import { migratedDatabase, startTestServer } from './testing/postgres.ts';

beforeAll(startTestServer, 60_000);

const NEW_MODEL = {
  input_cost_per_token: 2e-6,
  litellm_provider: 'openai',
  max_input_tokens: 400_000,
  mode: 'chat',
  output_cost_per_token: 1e-5,
};
const LIST = {
  'fixture-model': NEW_MODEL,
  'fixture-unfit': { ...NEW_MODEL, max_input_tokens: undefined },
};
const SUSPECT = { 'gpt-5': { ...NEW_MODEL, input_cost_per_token: 1.25e-3 } };

const listServer = (answer: () => Response) => {
  let requests = 0;
  const server = Bun.serve({
    fetch: () => {
      requests += 1;
      return answer();
    },
    hostname: '127.0.0.1',
    port: 0,
  });
  return {
    get requests() {
      return requests;
    },
    url: new URL('/prices.json', server.url).href,
    [Symbol.asyncDispose]: () => server.stop(true),
  };
};

const fetchedModels = async (sql: SQL) => {
  const rows: { model: string }[] =
    await sql`SELECT DISTINCT model FROM fetched_model_prices ORDER BY model`;
  return rows.map(({ model }) => model);
};

const configuredCount = async (sql: SQL) => {
  const [row]: { n: number }[] =
    await sql`SELECT count(*)::int AS n FROM model_prices WHERE source = 'configured'`;
  return row?.n;
};

const OVERRIDES = JSON.stringify({
  prices: [
    { contextWindow: 1000, input: 1, model: 'my-model', output: 2, validFrom: '2026-07-01' },
  ],
});

const overridesFile = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'heimdall-prices-'));
  const path = join(dir, 'prices.json');
  await writeFile(path, OVERRIDES);
  return { path, [Symbol.asyncDispose]: () => rm(dir, { force: true, recursive: true }) };
};

describe('prices update', () => {
  test('loads configured overrides, adds new models, warns on unit errors, and reports up to date on second run', async () => {
    await using db = await migratedDatabase();
    await using list = listServer(() => Response.json({ ...LIST, ...SUSPECT }));
    await using overrides = await overridesFile();
    await using config = await hubConfig(db);
    const args = [
      'prices',
      'update',
      ...configArgs(config),
      '--price-source',
      list.url,
      '--price-overrides',
      overrides.path,
    ];

    const first = await invoke(args);
    const second = await invoke(args);

    expect(first.code).toBe(0);
    expect(first.stderr).toContain('Skipped gpt-5, a possible unit error: Its input price');
    expect(first.stdout).toBe(
      'Added fetched prices for fixture-model from 2020-01-01: every prompt.\nSkipped 2 models.\n',
    );
    expect(second.code).toBe(0);
    expect(second.stdout).toBe('Prices are up to date.\nSkipped 2 models.\n');
    expect(await configuredCount(db.sql)).toBe(1);
    expect(await fetchedModels(db.sql)).toEqual(['fixture-model']);
  });

  test('with source off loads only bundled/configured prices, and reads source URL from hub.toml', async () => {
    await using db = await migratedDatabase();
    await using list = listServer(() => Response.json(LIST));
    await using overrides = await overridesFile();
    await using config = await configFile([
      '[database]',
      `url = "${db.url.href}"`,
      '[prices]',
      `source = "${list.url}"`,
    ]);

    const offRun = await invoke([
      'prices',
      'update',
      ...configArgs(config),
      '--price-overrides',
      overrides.path,
    ]);
    expect(offRun.code).toBe(0);
    expect(offRun.stdout).toBe(
      'Fetching prices is off, so only the bundled and configured prices were loaded.\n',
    );
    expect(await configuredCount(db.sql)).toBe(1);
    expect(list.requests).toBe(0);

    const fromConfig = await invoke(['prices', 'update', ...configArgs(config)], {
      configuredPriceSource: true,
    });
    expect(fromConfig.code).toBe(0);
    expect(list.requests).toBe(1);
  });

  test('on HTTP error, non-object JSON, or empty fitting list, exits 1 with reason while keeping configured prices loaded', async () => {
    await using db = await migratedDatabase();
    await using overrides = await overridesFile();
    await using config = await hubConfig(db);
    let answer: (() => Response) | undefined;
    await using list = listServer(() =>
      answer === undefined ? new Response(null, { status: 500 }) : answer(),
    );

    const cases: [() => Response, string][] = [
      [() => new Response('{}', { status: 503 }), 'status 503'],
      [() => new Response('[]'), 'not a JSON object'],
      [() => Response.json({ x: NEW_MODEL.mode }), 'no model'],
    ];

    for (const [nextAnswer, why] of cases) {
      answer = nextAnswer;
      // oxlint-disable-next-line no-await-in-loop -- run each failure response in turn.
      const { code, stderr } = await invoke([
        'prices',
        'update',
        ...configArgs(config),
        '--price-source',
        list.url,
        '--price-overrides',
        overrides.path,
      ]);
      expect(stderr).toContain(why);
      expect(code).toBe(1);
      // oxlint-disable-next-line no-await-in-loop -- verify DB state after each failure.
      expect(await configuredCount(db.sql)).toBe(1);
      // oxlint-disable-next-line no-await-in-loop -- verify no fetched prices stored.
      expect(await fetchedModels(db.sql)).toEqual([]);
    }
  });

  test('refuses invalid schemes and credentialed URLs without leaking the password', async () => {
    const badScheme = await invoke([
      'prices',
      'update',
      '--database',
      'postgres://127.0.0.1:1/none',
      '--price-source',
      'ftp://example.test/prices.json',
    ]);
    expect(badScheme.stderr).toContain('off');
    expect(badScheme.code).toBe(2);

    const creds = await invoke([
      'prices',
      'update',
      '--database',
      'postgres://127.0.0.1:1/none',
      '--price-source',
      'https://user:secret@example.test/prices.json',
    ]);
    expect(creds.stderr).toContain('without a user name or password');
    expect(creds.stderr).not.toContain('secret');
    expect(creds.code).toBe(2);
  });
});

const pricesRun = async (sql: SQL) => {
  const [row]: { last_runs: Record<string, PassRecord> }[] =
    await sql`SELECT last_runs FROM hub_status`;
  return row?.last_runs.prices;
};

const eventually = async (check: () => Promise<boolean>) => {
  for (let tries = 0; tries < 200; tries += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polls until it holds.
    if (await check()) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- polls until it holds.
    await Bun.sleep(20);
  }
};

describe('serve', () => {
  test('fetches on startup, logs added/suspect models, keeps entries across restart, and records off pass without fetching', async () => {
    await using db = await migratedDatabase();
    await using list = listServer(() => Response.json({ ...LIST, ...SUSPECT }));
    await using config = await configFile([
      'host = "127.0.0.1"',
      'port = 0',
      '[database]',
      `url = "${db.url.href}"`,
      '[prices]',
      'source = "off"',
    ]);
    const args = ['serve', ...configArgs(config)];

    const { code, stdout } = await invoke(args, {
      env: { HEIMDALL_PRICE_SOURCE: list.url },
      whileServing: () =>
        eventually(async () => (await pricesRun(db.sql))?.succeeded_at !== undefined),
    });
    expect(list.requests).toBe(1);

    await invoke(args, {
      configuredPriceSource: true,
      whileServing: () => eventually(async () => (await pricesRun(db.sql))?.off === true),
    });

    expect(code).toBe(130);
    expect(stdout).toMatch(
      /Z Added fetched prices for fixture-model from 2020-01-01: every prompt\.\n/u,
    );
    expect(stdout).toMatch(/Z warning: Skipped gpt-5, a possible unit error: Its input price, /u);
    expect(stdout).not.toContain('fixture-unfit');
    expect(await fetchedModels(db.sql)).toEqual(['fixture-model']);
    const offRun = await pricesRun(db.sql);
    expect(offRun).toMatchObject({ off: true });
    expect(offRun?.started_at).toBeUndefined();
    expect(list.requests).toBe(1);
  });

  test('warns when a fetch fails, keeps serving, and records the prices pass failing', async () => {
    await using db = await migratedDatabase();
    await using list = listServer(() => new Response('gone', { status: 404 }));
    await using config = await hubConfig(db);
    let health = 0;

    const { code, stdout } = await invoke(['serve', ...configArgs(config)], {
      env: { HEIMDALL_PRICE_SOURCE: list.url },
      whileServing: async (hub) => {
        await eventually(async () => (await pricesRun(db.sql))?.failing_since !== undefined);
        health = (await fetch(new URL('api/health', hub))).status;
      },
    });

    expect(stdout).toMatch(/Z warning: Could not update the fetched prices: .*status 404/u);
    expect(health).toBe(200);
    expect(code).toBe(130);
    expect(await fetchedModels(db.sql)).toEqual([]);
  });
});

describe('the daily fetch', () => {
  const DAY = 86_400_000;

  test('fetches once per day, retries failures on next run, and re-runs when the clock goes back', async () => {
    const clock = { now: 10 * DAY };
    let fetches = 0;
    let fails = false;
    const run = dailyFetch({
      fetch: async () => {
        fetches += 1;
        if (fails) {
          throw new Error('unreachable');
        }
      },
      now: () => clock.now,
    });

    await run();
    clock.now += DAY - 1;
    await run();
    expect(fetches).toBe(1);

    clock.now += 1;
    fails = true;
    let failure: unknown;
    try {
      await run();
    } catch (error) {
      failure = error;
    }
    expect(failure).toEqual(new Error('unreachable'));

    clock.now += 3_600_000;
    fails = false;
    await run();
    expect(fetches).toBe(3);

    clock.now += DAY - 1;
    await run();
    expect(fetches).toBe(3);

    clock.now -= DAY;
    await run();
    expect(fetches).toBe(4);
  });
});
