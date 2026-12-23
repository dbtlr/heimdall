import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { LITELLM_PRICE_LIST } from '@heimdall/schema';
import type { SQL } from 'bun';

import { dailyFetch } from './fetched-prices.ts';
import type { PassRecord } from './hub-status.ts';
import { pricePass } from './price-pass.ts';
import type { PriceSettings } from './price-settings.ts';
import { parsePriceOverrides } from './price-table.ts';
import { BROKEN_ANSWERS, rawServer } from './testing/broken-answers.ts';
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

// The Hub's first start, which imports the overrides file at `path`, and fetching off.
const firstStart = (config: { path: string }, path: string) =>
  invoke(['serve', ...configArgs(config), '--price-overrides', path]);

describe('prices update', () => {
  test('adds new models from the stored source, warns on unit errors, and reports up to date on second run', async () => {
    await using db = await migratedDatabase();
    await using list = listServer(() => Response.json({ ...LIST, ...SUSPECT }));
    await using overrides = await overridesFile();
    await using config = await hubConfig(db);
    await firstStart(config, overrides.path);
    await invoke(['prices', 'source', list.url, ...configArgs(config)]);
    const args = ['prices', 'update', ...configArgs(config)];

    const first = await invoke(args);
    // Another source, which has no effect any more.
    const second = await invoke([...args, '--price-source', 'http://127.0.0.1:1/other.json']);

    expect(first.code).toBe(0);
    expect(first.stderr).toContain('Skipped gpt-5, a possible unit error: Its input price');
    expect(first.stdout).toBe(
      'Added fetched prices for fixture-model from 2020-01-01: every prompt.\nSkipped 2 models.\n',
    );
    expect(second.code).toBe(0);
    expect(second.stderr).toContain('have no effect, and differ from what the Hub imported');
    expect(second.stderr).not.toContain('other.json');
    expect(second.stdout).toBe('Prices are up to date.\nSkipped 2 models.\n');
    expect(list.requests).toBe(2);
    expect(await configuredCount(db.sql)).toBe(1);
    expect(await fetchedModels(db.sql)).toEqual(['fixture-model']);
  });

  test('with the source off loads only bundled prices and overrides, and fetches again once it is set to a list', async () => {
    await using db = await migratedDatabase();
    await using list = listServer(() => Response.json(LIST));
    await using overrides = await overridesFile();
    await using config = await hubConfig(db);
    await firstStart(config, overrides.path);
    const update = ['prices', 'update', ...configArgs(config)];

    const offRun = await invoke(update);
    expect(offRun.code).toBe(0);
    expect(offRun.stdout).toBe(
      'Fetching prices is off, so only the bundled prices and overrides were loaded.\n',
    );
    expect(await configuredCount(db.sql)).toBe(1);
    expect(list.requests).toBe(0);

    const set = await invoke(['prices', 'source', list.url, ...configArgs(config)]);
    expect(set.stdout).toContain('Stored version 2 of the prices.');
    expect((await invoke(update)).code).toBe(0);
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
    await firstStart(config, overrides.path);
    await invoke(['prices', 'source', list.url, ...configArgs(config)]);

    const cases: [() => Response, string][] = [
      [() => new Response('{}', { status: 503 }), 'status 503'],
      [() => new Response('[]'), 'not a JSON object'],
      [() => Response.json({ x: NEW_MODEL.mode }), 'no model'],
    ];

    for (const [nextAnswer, why] of cases) {
      answer = nextAnswer;
      // oxlint-disable-next-line no-await-in-loop -- run each failure response in turn.
      const { code, stderr } = await invoke(['prices', 'update', ...configArgs(config)]);
      expect(stderr).toContain(why);
      expect(code).toBe(1);
      // oxlint-disable-next-line no-await-in-loop -- verify DB state after each failure.
      expect(await configuredCount(db.sql)).toBe(1);
      // oxlint-disable-next-line no-await-in-loop -- verify no fetched prices stored.
      expect(await fetchedModels(db.sql)).toEqual([]);
    }
  });
});

describe('the price commands', () => {
  test('before the Hub’s first start they change nothing and say so, and that start imports every input', async () => {
    await using db = await migratedDatabase();
    await using overrides = await overridesFile();
    // The commands see the source alone: the Hub gets its overrides file from a flag.
    await using config = await configFile([
      'host = "127.0.0.1"',
      'port = 0',
      '[database]',
      `url = "${db.url.href}"`,
      '[prices]',
      'source = "off"',
      '[conditions.disk]',
      'warning = 80',
    ]);
    const limits = ['[managed.conditions.disk]', 'alert = 91'];
    await using withPrices = await configFile([...limits, '[managed.prices]', 'source = "off"']);
    await using withoutPrices = await configFile(limits);
    const run = (args: string[]) =>
      invoke([...args, ...configArgs(config)], { configuredPriceSource: true });
    const apply = (file: { path: string }) =>
      run(['settings', 'apply', file.path, '--manager', 'fleet-1']);
    const stored = async () =>
      (
        await db.sql<{ area: string; field: string }[]>`
          SELECT area, field FROM hub_settings ORDER BY area, field`
      ).map(({ area, field }) => `${area} ${field}`);

    for (const refused of [
      await run(['prices', 'source', 'litellm']),
      await run([...OVERRIDE, '--input', '1', '--output', '2', '--context-window', '1000']),
      await run(['prices', 'update']),
      await apply(withPrices),
    ]) {
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain(
        'Nothing changed. Prices are imported by the Hub’s first start. Start the Hub once, then run this command again.',
      );
    }
    expect(await stored()).toEqual([]);

    expect((await apply(withoutPrices)).code).toBe(0);
    const shown = await run(['settings', 'show']);
    expect(shown.stdout).toContain('Prices. Not imported yet.');
    expect(shown.stdout).toContain('disk.alert = 91');
    const exported = await run(['settings', 'export']);
    expect(exported.stdout).toContain('# Prices. Not imported yet.');
    expect(Bun.TOML.parse(exported.stdout)).toEqual({
      conditions: { disk: { alert: 91, warning: 80 } },
    });
    const none = await run(['settings', 'export', '--overrides']);
    expect([none.code, none.stdout]).toEqual([1, '']);
    expect(none.stderr).toContain('Prices are not imported yet');
    expect(await stored()).toEqual(['conditions disk.alert', 'conditions disk.warning']);

    await run(['serve', '--price-overrides', overrides.path]);
    expect(await stored()).toContain('prices override.my-model@2026-07-01');
    expect((await run(['settings', 'show'])).stdout).toContain('prices.source = off (imported');
    expect(await configuredCount(db.sql)).toBe(1);
  }, 20_000);

  const OVERRIDE = ['prices', 'override', 'my-model', '--from', '2026-08-01', '--over', '200000'];

  test('prices override stores a tiered price, settings show and export give it, and --remove takes it away', async () => {
    await using db = await migratedDatabase();
    await using overrides = await overridesFile();
    await using config = await hubConfig(db);
    const run = (args: string[]) => invoke([...args, ...configArgs(config)]);
    await firstStart(config, overrides.path);
    const prices = ['--input', '3.5', '--output', '4', '--context-window', '1000000'];

    const stored = await run([...OVERRIDE, ...prices]);
    expect(stored.stdout).toContain(
      'The override of my-model from 1 Aug 2026 for prompts over 200,000 tokens is stored.',
    );
    const shown = await run(['settings', 'show']);
    expect(shown.stdout).toContain('Prices. Version 2 is stored and pending.');
    expect(shown.stdout).toMatch(
      /prices\.override\.my-model@2026-08-01@200000 = input \$3\.5, output \$4 per million tokens, context window 1,000,000 tokens \(set by the local CLI/u,
    );
    expect(shown.stdout).toContain('prices.source = off (imported from startup configuration');

    const toml = Bun.TOML.parse((await run(['settings', 'export'])).stdout);
    expect(toml).toEqual({ prices: { source: 'off' } });
    const exported = await run(['settings', 'export', '--overrides']);
    // An older Hub reads it with this.
    expect(parsePriceOverrides(exported.stdout)).toEqual([
      { contextWindow: 1000, input: 1, model: 'my-model', output: 2, validFrom: '2026-07-01' },
      {
        contextWindow: 1_000_000,
        input: 3.5,
        model: 'my-model',
        output: 4,
        promptOver: 200_000,
        validFrom: '2026-08-01',
      },
    ]);

    expect((await run([...OVERRIDE, '--remove'])).stdout).toStartWith('Removed.');
    const again = await run([...OVERRIDE, '--remove']);
    expect(again.code).toBe(1);
    expect(again.stderr).toContain('Nothing changed. There is no override of my-model from 1 Aug');
    const dated = await run(['prices', 'override', 'm-20260801', '--from', 'soon', ...prices]);
    expect(dated.code).toBe(1);
    expect(dated.stderr).toContain('Name the model without a date suffix.');
    expect(dated.stderr).toContain('Use a day such as 2026-07-01.');
  });

  test('settings apply manages an override and the source, the commands name the manager, and settings release ends one lock', async () => {
    await using db = await migratedDatabase();
    await using config = await hubConfig(db);
    await using document = await configFile([
      '[managed.prices]',
      'source = "litellm"',
      '[[managed.prices.overrides]]',
      'model = "my-model"',
      'validFrom = "2026-08-01"',
      'promptOver = 200000',
      'input = 3',
      'output = 4',
      'contextWindow = 1000000',
    ]);
    const run = (args: string[]) => invoke([...args, ...configArgs(config)]);
    await run(['serve']);

    const applied = await run(['settings', 'apply', document.path, '--manager', 'fleet-1']);
    expect(applied.stdout).toContain(
      'prices.override.my-model@2026-08-01@200000 = input $3, output $4 per million tokens, context window 1,000,000 tokens (set, managed by fleet-1): applied',
    );
    const refused = await run(['prices', 'source', 'off']);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('The price source is managed by fleet-1.');
    const release = ['settings', 'release', 'prices.override.my-model@2026-08-01@200000', '--yes'];
    expect((await run(release)).stdout).toContain('from fleet-1.');
    expect((await run([...OVERRIDE, '--remove'])).code).toBe(0);
    expect((await run(['prices', 'source', 'off'])).code).toBe(1);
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
  test('fetches as it starts, follows the source to another list and to off without a restart, and keeps to the stored one after it', async () => {
    await using db = await migratedDatabase();
    await using list = listServer(() => Response.json({ ...LIST, ...SUSPECT }));
    await using other = listServer(() => Response.json({ 'other-model': NEW_MODEL }));
    await using config = await hubConfig(db);
    const args = ['serve', ...configArgs(config)];
    const source = (to: string) => invoke(['prices', 'source', to, ...configArgs(config)]);
    const env = { HEIMDALL_PRICE_SOURCE: list.url };

    const { code, stdout } = await invoke(args, {
      env,
      whileServing: async () => {
        await eventually(async () => (await fetchedModels(db.sql)).length === 1);
        await source(other.url);
        await eventually(async () => (await fetchedModels(db.sql)).length === 2);
        await source('off');
        await eventually(async () => (await pricesRun(db.sql))?.off === true);
      },
    });
    expect(code).toBe(130);
    expect(stdout).toMatch(
      /Z Added fetched prices for fixture-model from 2020-01-01: every prompt\.\n/u,
    );
    expect(stdout).toMatch(/Z warning: Skipped gpt-5, a possible unit error: Its input price, /u);
    expect(stdout).not.toContain('fixture-unfit');
    expect([list.requests, other.requests]).toEqual([1, 1]);
    expect(await fetchedModels(db.sql)).toEqual(['fixture-model', 'other-model']);

    // Started again with the list it once imported, and then with another one.
    for (const variable of [env, { HEIMDALL_PRICE_SOURCE: 'http://127.0.0.1:1/new.json' }]) {
      // oxlint-disable-next-line no-await-in-loop -- one start after another.
      const restarted = await invoke(args, {
        env: variable,
        whileServing: () => eventually(async () => (await pricesRun(db.sql))?.off === true),
      });
      const lines = `${restarted.stdout}${restarted.stderr}`;
      expect(lines.includes('startup configuration have no effect')).toBe(variable !== env);
      expect(lines).not.toContain('new.json');
      // oxlint-disable-next-line no-await-in-loop -- as above.
      expect((await pricesRun(db.sql))?.started_at).toBeUndefined();
    }
    expect([list.requests, other.requests]).toEqual([1, 1]);
  }, 20_000);

  test('a price source with another scheme or a password stops the first start, without repeating it', async () => {
    await using db = await migratedDatabase();
    await using config = await hubConfig(db);
    for (const source of [
      'ftp://example.test/prices.json',
      'https://user:s3cret@example.test/prices.json',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one start at a time.
      const refused = await invoke(['serve', ...configArgs(config), '--price-source', source]);
      const said = `${refused.stdout}${refused.stderr}`;
      expect(refused.code).toBe(1);
      expect(said).toContain('without a user name or password');
      expect(said).not.toContain('example.test');
    }
  });

  test('fetches at once when an override is removed, so the model takes the price of the list', async () => {
    await using db = await migratedDatabase();
    await using list = listServer(() => Response.json({ ...LIST, 'my-model': NEW_MODEL }));
    await using overrides = await overridesFile();
    await using config = await hubConfig(db);
    const seen: string[][] = [];
    await invoke(['serve', ...configArgs(config), '--price-overrides', overrides.path], {
      env: { HEIMDALL_PRICE_SOURCE: list.url },
      whileServing: async () => {
        await eventually(async () => (await fetchedModels(db.sql)).length === 1);
        seen.push(await fetchedModels(db.sql));
        await invoke([
          'prices',
          'override',
          'my-model',
          '--from',
          '2026-07-01',
          '--remove',
          ...configArgs(config),
        ]);
        await eventually(async () => (await fetchedModels(db.sql)).length === 2);
        seen.push(await fetchedModels(db.sql));
      },
    });
    expect(seen).toEqual([['fixture-model'], ['fixture-model', 'my-model']]);
  }, 20_000);

  test('an overrides file that cannot be read stops only the start that would import it', async () => {
    await using db = await migratedDatabase();
    await using config = await hubConfig(db);
    const start = (path: string) =>
      invoke(['serve', ...configArgs(config), '--price-overrides', path]);

    const refused = await start('/nowhere/prices.json');
    expect(refused.code).toBe(1);
    expect(`${refused.stdout}${refused.stderr}`).toContain('Invalid Hub prices: Could not read');

    await using overrides = await overridesFile();
    expect((await start(overrides.path)).code).toBe(130);
    expect((await start('/nowhere/prices.json')).code).toBe(130);
    expect(await configuredCount(db.sql)).toBe(1);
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

test('a failed fetch never writes the query of the list’s address to the log, the terminal, the Hub’s status, or a change record', async () => {
  const key = 'list-query-key';
  let answer = BROKEN_ANSWERS['a bad chunk'] ?? [];
  using server = rawServer(() => answer);
  await using db = await migratedDatabase();
  await using config = await hubConfig(db);
  await invoke(['serve', ...configArgs(config)]);
  const address = new URL(`/prices.json?key=${key}`, server.url).href;
  const stored = await invoke(['prices', 'source', address, ...configArgs(config)]);
  expect(stored.code).toBe(0);

  for (const [name, broken] of Object.entries(BROKEN_ANSWERS)) {
    answer = broken;
    // So only this run can record a failing pass.
    // oxlint-disable-next-line no-await-in-loop -- one failure at a time.
    await db.sql`DELETE FROM hub_status`;
    // oxlint-disable-next-line no-await-in-loop -- one failure at a time.
    const update = await invoke(['prices', 'update', ...configArgs(config)]);
    // oxlint-disable-next-line no-await-in-loop -- one failure at a time.
    const served = await invoke(['serve', ...configArgs(config)], {
      whileServing: () =>
        eventually(async () => (await pricesRun(db.sql))?.failing_since !== undefined),
    });
    // oxlint-disable-next-line no-await-in-loop -- one failure at a time.
    const kept = await db.sql`
      SELECT (SELECT json_agg(s) FROM hub_status s)::text AS status,
        (SELECT json_agg(c) FROM change_records c)::text AS changes`;

    expect([name, update.code, update.stderr]).toEqual([
      name,
      1,
      expect.stringContaining('Could not fetch the price list from 127.0.0.1:'),
    ]);
    expect([name, served.stdout]).toEqual([
      name,
      expect.stringContaining('Could not update the fetched prices: Could not fetch the price'),
    ]);
    expect(JSON.stringify(kept)).toContain('failing_since');
    expect(JSON.stringify(kept)).toContain('change_prices');
    expect([name, JSON.stringify([stored, update, served, kept]).includes(key)]).toEqual([
      name,
      false,
    ]);
  }
}, 30_000);

describe('the daily fetch', () => {
  const DAY = 86_400_000;

  test('is due again once the prices in use change, also from off back to the same list', async () => {
    await using db = await migratedDatabase();
    let fetches = 0;
    let now = DAY;
    const list: PriceSettings = {
      overrides: [],
      source: { kind: 'list', url: new URL(LITELLM_PRICE_LIST) },
    };
    let value = list;
    const { look } = pricePass({
      fetch: async () => {
        fetches += 1;
        return Response.json(LIST);
      },
      now: () => now,
      onApplied: async () => {},
      running: { inForce: () => ({ value }) },
      schedule: { budgetMs: 1, intervalMs: 3_600_000 },
      signal: new AbortController().signal,
      sql: db.sql,
      status: {
        pass: async (_, task) => {
          await task();
        },
        reset: async () => {},
      },
    });
    const after = async (next: PriceSettings) => {
      value = next;
      now += 2000;
      await look();
      return fetches;
    };
    expect(await after(list)).toBe(1);
    expect(await after(list)).toBe(1);
    expect(await after({ ...list, source: { kind: 'off' } })).toBe(1);
    expect(await after({ ...list })).toBe(2);
  });

  test('fetches once a day, retries a failure on the next run, and waits for no new source nor a clock that went back', async () => {
    const clock = { now: 10 * DAY };
    let fetches = 0;
    let answer: boolean | Error = true;
    const daily = dailyFetch({ now: () => clock.now });
    const run = async (key = 'one') => {
      const before = fetches;
      await daily(key, async () => {
        fetches += 1;
        if (answer instanceof Error) {
          throw answer;
        }
        return answer;
      }).catch(() => {});
      return fetches - before;
    };

    expect(await run()).toBe(1);
    clock.now += DAY - 1;
    expect(await run()).toBe(0);

    clock.now += 1;
    answer = new Error('unreachable');
    expect(await run()).toBe(1);
    clock.now += 3_600_000;
    answer = true;
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);

    // One whose list the Hub did not take, since the source changed meanwhile.
    answer = false;
    expect(await run('two')).toBe(1);
    expect(await run('two')).toBe(1);

    answer = true;
    expect(await run('two')).toBe(1);
    clock.now -= DAY;
    expect(await run('two')).toBe(1);
  });
});
