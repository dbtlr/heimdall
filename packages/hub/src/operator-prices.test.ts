import { expect, test } from 'bun:test';

import {
  DocumentAppliedSchema,
  InvalidSettingsSchema,
  LITELLM_PRICE_LIST,
  PricesChangedSchema,
  PricesReleasedSchema,
} from '@heimdall/schema';

import { applyFetchedPrices, startFetch } from './fetched-prices.ts';
import type { PriceInputs } from './price-settings.ts';
import {
  answerOf,
  approveDevice,
  createClient,
  NOW,
  operate,
  refreshSessionInsight,
  refusalOf,
  startHub,
  testPrices,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';
import { seedRequests } from './testing/requests.ts';

const MODEL = 'example-model';
const BASE = {
  contextWindow: 100_000,
  input: 2,
  model: MODEL,
  output: 10,
  validFrom: '2026-10-01',
};
const TIER = { ...BASE, input: 4, output: 20, promptOver: 50_000 };
const nameOf = ({
  model,
  promptOver,
  validFrom,
}: {
  model: string;
  promptOver?: number;
  validFrom: string;
}) => ({
  model,
  ...(promptOver !== undefined && { promptOver }),
  validFrom,
});

const startedHub = async (section?: PriceInputs) => {
  const h = await startHub();
  await h.db.sql`
    INSERT INTO hub_status (version, started_at, delivery_configured, last_runs)
    VALUES ('test', ${new Date(NOW)}, false, '{}')`;
  await h.limits.start();
  await h.delivery.start();
  if (section === undefined) {
    await h.prices.start();
  } else {
    await testPrices(h.db.sql, { section }).start();
    await h.prices.start();
  }
  const desk = await approveDevice(h, 'Desk Firefox');
  return { ...h, desk, [Symbol.asyncDispose]: () => h[Symbol.asyncDispose]() };
};
type Started = Awaited<ReturnType<typeof startedHub>>;

const clientOf = async (h: Started, name: string, grants: string[]) => {
  const created = await createClient(h, h.desk, name);
  await operate(h.hub, ['PUT', `/clients/${created.id}/grants`], {
    body: { grants },
    token: h.desk.token,
  });
  return created;
};

const send = (h: Hub, { token }: { token: string }, body: Record<string, unknown>) =>
  operate(h.hub, ['PUT', '/prices'], { body, token });

// Makes a change the Hub must take and use before it answers, and gives its version.
const changed = async (h: Started, body: Record<string, unknown>, caller = h.desk) => {
  const { body: answer } = await answerOf(send(h, caller, body));
  expect(answer.error).toBeUndefined();
  const { prices } = PricesChangedSchema.parse(answer);
  expect(prices).toMatchObject({ active: true, problem: null });
  return prices.version;
};

const apply = (h: Hub, { token }: { token: string }, body: unknown) =>
  operate(h.hub, ['PUT', '/configuration-document'], { body, token });
const applied = async (h: Hub, caller: { token: string }, document: unknown) =>
  DocumentAppliedSchema.parse((await answerOf(apply(h, caller, document))).body);

const costsIn = async (h: Hub) => {
  const rows: { cost: string | null; id: string }[] = await h.db.sql`
    SELECT request_id AS id, cost_usd::text AS cost FROM insight.requests`;
  return Object.fromEntries(rows.map(({ cost, id }) => [id, cost === null ? null : Number(cost)]));
};

const pricesIn = async (h: Hub): Promise<Record<string, unknown>[]> => [
  ...(await h.db
    .sql`SELECT field, value, origin, manager FROM hub_settings WHERE area = 'prices' ORDER BY field`),
];

const fetched = async (h: Hub, input: number, from?: URL) =>
  applyFetchedPrices(
    h.db.sql,
    [{ entries: [{ contextWindow: 100_000, input, model: MODEL, output: 1 }], model: MODEL }],
    { ...(await startFetch(h.db.sql)), ...(from && { from }) },
  );

test('a dated and tiered override prices the requests it covers without a restart, and no others', async () => {
  await using h = await startedHub();
  const million = 1_000_000;
  await seedRequests(h.db.sql, [
    { at: '2026-09-30T23:59:59Z', id: 'before', input: 1000, model: MODEL },
    { at: '2026-10-01T00:00:00Z', id: 'on', input: 1000, model: MODEL },
    { at: '2026-10-02T00:00:00Z', id: 'at-tier', input: 50_000, model: MODEL },
    { at: '2026-10-02T00:00:00Z', id: 'over-tier', input: 50_001, model: MODEL },
    { at: '2026-10-02T00:00:00Z', id: 'other', input: 1000, model: 'unlisted-model' },
  ]);

  expect(await changed(h, { add: [BASE, TIER], version: 1 })).toBe(2);

  expect(await costsIn(h)).toEqual({
    'at-tier': (50_000 * 2) / million,
    before: null,
    on: (1000 * 2) / million,
    other: null,
    'over-tier': (50_001 * 4) / million,
  });
});

test('an override wins over a fetched price until it is removed, and then the fetched one wins', async () => {
  await using h = await startedHub();
  await seedRequests(h.db.sql, [
    { at: '2026-10-06T00:00:00Z', id: 'r', input: 1_000_000, model: 'gpt-5' },
  ]);
  const own = { ...BASE, contextWindow: 9_000_000, model: 'gpt-5' };
  expect(await costsIn(h)).toEqual({ r: 1.25 });
  await h.db.sql`
    INSERT INTO fetched_model_prices
      (model, valid_from, input_per_mtok, output_per_mtok, context_window)
    VALUES ('gpt-5', '2026-10-01T00:00:00Z', 3, 1, 1000)`;
  await changed(h, { add: [own], version: 1 });
  expect(await costsIn(h)).toEqual({ r: 2 });
  await changed(h, { remove: [nameOf(own)], version: 2 });
  expect(await costsIn(h)).toEqual({ r: 3 });
});

test('startup inputs are imported once, with the prices they gave, and a later one changes nothing', async () => {
  const list = 'https://prices.example/list.json?key=s3cret';
  await using h = await startedHub({ overrides: { entries: [BASE, TIER] }, source: list });
  expect(await pricesIn(h)).toMatchObject([
    { field: `override.${MODEL}@2026-10-01`, origin: 'imported', value: { input: 2, output: 10 } },
    { field: `override.${MODEL}@2026-10-01@50000`, origin: 'imported', value: { input: 4 } },
    { field: 'source', origin: 'imported', value: list },
  ]);

  const later = testPrices(h.db.sql, { section: { source: 'off' } });
  expect(await later.start()).toEqual({ imported: false, startupIgnored: true });
  expect(later.current().source).toEqual({ kind: 'list', url: new URL(list) });
  const unread = testPrices(h.db.sql, { section: { overrides: { error: new Error('gone') } } });
  expect((await unread.start()).startupIgnored).toBe(true);
  expect(unread.current().overrides).toHaveLength(2);
});

test.each([
  ['a duplicate', { add: [BASE] }, `override.${MODEL}@2026-10-01`, undefined],
  [
    'a negative price',
    { add: [{ ...TIER, input: -1 }] },
    `override.${MODEL}@2026-10-01@50000`,
    'input',
  ],
  [
    'a dated model id',
    { add: [{ ...BASE, model: 'm-20261001' }] },
    'override.m-20261001@2026-10-01',
    'model',
  ],
  [
    'an override given twice',
    { add: [TIER, TIER] },
    `override.${MODEL}@2026-10-01@50000`,
    undefined,
  ],
  [
    'a change of one that is not there',
    { change: [TIER] },
    `override.${MODEL}@2026-10-01@50000`,
    undefined,
  ],
  [
    'a list address with a password',
    { source: 'https://u:s3cret@prices.example/' },
    'source',
    undefined,
  ],
])(
  '%s is refused whole, naming the setting, and changes nothing',
  async (_, change, field, part) => {
    await using h = await startedHub();
    await changed(h, { add: [BASE], version: 1 });
    const before = await pricesIn(h);
    const more = 'add' in change ? {} : { add: [{ ...BASE, validFrom: '2026-10-05' }] };

    const { body, status } = await answerOf(send(h, h.desk, { ...change, ...more, version: 2 }));

    expect([status, body.code]).toEqual([400, 'invalid_settings']);
    const [problem] = InvalidSettingsSchema.parse(body).problems;
    expect(problem).toMatchObject({ field, kind: 'value', ...(part && { part }) });
    expect(await pricesIn(h)).toEqual(before);
    const records = await h.db.sql`SELECT * FROM change_records`;
    expect(JSON.stringify([body, records])).not.toContain('s3cret');
  },
);

test('only a device or a client with the prices grant changes prices, from the version it read', async () => {
  await using h = await startedHub();
  const without = await clientOf(h, 'reader', ['condition_limits', 'configuration_document']);
  const granted = await clientOf(h, 'pricer', ['prices']);
  expect(await refusalOf(send(h, without, { source: 'off', version: 1 }))).toEqual([
    403,
    'forbidden',
  ]);
  expect(await changed(h, { source: 'off', version: 1 }, { ...h.desk, token: granted.token })).toBe(
    2,
  );
  expect(h.prices.current().source).toEqual({ kind: 'off' });
  expect(await refusalOf(send(h, h.desk, { source: 'litellm', version: 1 }))).toEqual([
    409,
    'stale_version',
  ]);
});

test('a document’s initial override that was changed or removed stays so when it is applied again', async () => {
  await using h = await startedHub();
  const fleet = await clientOf(h, 'fleet-1', ['configuration_document']);
  const document = { initial: { prices: { overrides: [BASE, TIER], source: 'off' } } };
  expect((await applied(h, fleet, document)).prices).toMatchObject({
    active: true,
    settings: [{ changed: true, field: 'source' }, { changed: true }, { changed: true }],
    version: 2,
  });
  await changed(h, { change: [{ ...BASE, input: 3 }], remove: [nameOf(TIER)], version: 2 });

  const again = await applied(h, fleet, document);

  expect(again.change).toBeNull();
  expect(again.prices.settings).toMatchObject([
    { left: 'equal' },
    { left: 'edited', value: { input: 3 } },
    { left: 'cleared', value: null },
  ]);
  expect(h.prices.current().overrides).toMatchObject([{ input: 3 }]);
});

test('a managed override refuses a device and a granted client by its manager’s name, and a release frees that one alone', async () => {
  await using h = await startedHub();
  const fleet = await clientOf(h, 'fleet-1', ['configuration_document', 'prices']);
  await applied(h, fleet, { managed: { prices: { overrides: [BASE, TIER] } } });
  for (const caller of [h.desk, fleet]) {
    for (const change of [{ change: [{ ...BASE, input: 1 }] }, { remove: [nameOf(BASE)] }]) {
      // oxlint-disable-next-line no-await-in-loop -- one request at a time.
      const { body, status } = await answerOf(send(h, caller, { ...change, version: 2 }));
      expect([status, body.code]).toEqual([409, 'locked']);
      expect(body.error).toBe(
        `The override of ${MODEL} from 1 Oct 2026 for all prompts is managed by fleet-1.`,
      );
    }
  }
  // Another day of the model, and the source, are settings of their own.
  await changed(h, { add: [{ ...BASE, validFrom: '2026-11-01' }], source: 'off', version: 2 });

  const release = {
    area: 'prices',
    field: `override.${MODEL}@2026-10-01`,
    system: null,
    version: 3,
  };
  const { body } = await answerOf(
    operate(h.hub, ['POST', '/setting-releases'], { body: release, token: h.desk.token }),
  );
  expect(PricesReleasedSchema.parse(body).prices).toMatchObject({ active: true, version: 4 });
  await changed(h, { remove: [nameOf(BASE)], version: 4 });
  expect(await refusalOf(send(h, h.desk, { remove: [nameOf(TIER)], version: 5 }))).toEqual([
    409,
    'locked',
  ]);
});

test('a document whose prices are not valid changes no area', async () => {
  await using h = await startedHub();
  const fleet = await clientOf(h, 'fleet-1', ['configuration_document']);
  const { body, status } = await answerOf(
    apply(h, fleet, {
      managed: {
        conditions: { disk: { alert: 91 } },
        delivery: { dashboard: 'https://dashboard.example' },
        prices: { overrides: [BASE, { ...TIER, output: -1 }] },
      },
    }),
  );
  expect([status, body.code]).toEqual([400, 'invalid_settings']);
  expect(InvalidSettingsSchema.parse(body).problems).toMatchObject([{ part: 'output' }]);
  expect(await h.db.sql`SELECT field FROM hub_settings`).toHaveLength(0);
});

test('a fetch that answers after the source changed, or after a later fetch, adds nothing', async () => {
  await using h = await startedHub();
  const [first, second] = [new URL(LITELLM_PRICE_LIST), new URL('http://127.0.0.1:1/list.json')];
  const overtaken = await startFetch(h.db.sql);
  await changed(h, { source: second.href, version: 1 });

  expect(await fetched(h, 5, first)).toMatchObject({ added: [], sourceChanged: true });
  expect((await fetched(h, 6, second)).added).toHaveLength(1);
  const listed = [
    { entries: [{ contextWindow: 1, input: 7, model: MODEL, output: 1 }], model: MODEL },
  ];
  expect(await applyFetchedPrices(h.db.sql, listed, { ...overtaken, from: second })).toEqual({
    added: [],
    skipped: [],
  });
  expect(await h.db.sql`SELECT input_per_mtok::float AS input FROM fetched_model_prices`).toEqual([
    { input: 6 },
  ]);
});

test('a price change is active before the stored totals follow it, and each says so on its own', async () => {
  await using h = await startedHub();
  await seedRequests(h.db.sql, [
    { at: '2026-10-06T00:00:00Z', id: 'r', input: 1_000_000, model: MODEL },
  ]);
  await refreshSessionInsight(h.db.sql);
  const totals = async () => {
    const [row]: { cost: number | null }[] = await h.db
      .sql`SELECT cost_usd::float AS cost FROM insight.session_totals`;
    return row?.cost;
  };
  const waiting = async () => {
    const [row]: { all: boolean; sessions: number }[] = await h.db.sql`
      SELECT (SELECT count(*) > 0 FROM stale_ranges WHERE repriced) AS all,
             (SELECT count(*)::int FROM stale_sessions WHERE repriced) AS sessions`;
    return row;
  };
  expect(await totals()).toBeNull();
  expect(await waiting()).toEqual({ all: false, sessions: 0 });

  await changed(h, { add: [{ ...BASE, contextWindow: 2_000_000 }], version: 1 });
  expect(await waiting()).toEqual({ all: true, sessions: 0 });
  expect(await totals()).toBeNull();
  await h.db.sql`SELECT expand_stale_ranges()`;
  expect(await waiting()).toEqual({ all: false, sessions: 1 });

  await refreshSessionInsight(h.db.sql);
  expect(await totals()).toBe(2);
  expect(await waiting()).toEqual({ all: false, sessions: 0 });
});

test('configured prices that an older Hub loaded from its file are put right when this one starts', async () => {
  await using h = await startedHub();
  await changed(h, { add: [BASE], version: 1 });
  await h.db.sql`UPDATE model_prices SET input_per_mtok = 99 WHERE source = 'configured'`;
  await testPrices(h.db.sql, { startedAt: NOW + 1000 }).start();
  expect(
    await h.db
      .sql`SELECT input_per_mtok::float AS input FROM model_prices WHERE source = 'configured'`,
  ).toEqual([{ input: 2 }]);
});
