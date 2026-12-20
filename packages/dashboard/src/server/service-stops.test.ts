import { expect, test } from 'bun:test';

import { NOW, report, startHub, storeReport, storeToken, unpair } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import { ServiceStopsReadSchema } from '@heimdall/schema';
import type { SentServiceStop } from '@heimdall/schema';

import { Route } from '../routes/api.v1.service-stops.ts';
import { readServiceStops, serviceStopsAnswer } from './service-stops.ts';

const STOP: SentServiceStop = {
  exitStatus: 1,
  ongoing: false,
  restarts: 2,
  result: 'exit-code',
  service: 'webapp',
  startedAt: NOW - 30_000,
  stoppedAt: NOW - 60_000,
};

const sentStop = (fields: Partial<SentServiceStop>) => ({ ...STOP, ...fields });

const send = (h: Hub, stops: SentServiceStop[], system = 'laptop-1') =>
  storeReport(h.db.sql, {
    onWarn: (message) => h.warnings.push(message),
    receivedAt: NOW + 410,
    report: { ...report(system, []), serviceStops: { stops } },
    token: system === 'server-1' ? 'server-token' : 'laptop-token',
  });

const ask = (
  h: Hub,
  query = '',
  onError: (error: unknown) => void = (error) => {
    throw error;
  },
) =>
  serviceStopsAnswer({
    database: () => Promise.resolve(h.db.sql),
    onError,
    url: new URL(`http://dashboard.test/api/v1/service-stops${query}`),
  });

const read = async (h: Hub, query = '') => {
  const response = await ask(h, query);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('application/json');
  return ServiceStopsReadSchema.parse(await response.json()).stops;
};

test('reads stored stops with UTC ms, null fields for ongoing/unobserved ends, expanded years, and empty list', async () => {
  await using h = await startHub();
  expect(await read(h)).toEqual([]);

  await send(h, [
    STOP,
    { ...STOP, exitStatus: null, ongoing: true, result: null, service: 'live', startedAt: null },
    {
      ...STOP,
      service: 'far-future',
      startedAt: 8_640_000_000_000_000,
      stoppedAt: Date.UTC(10_000, 0, 1) + 1,
    },
  ]);

  const stops = await read(h);
  expect(stops.find((s) => s.service === 'webapp')).toEqual({
    exitStatus: 1,
    ongoing: false,
    paired: true,
    receivedAt: '2026-10-06T12:00:00.410Z',
    restarts: 2,
    result: 'exit-code',
    sentAt: '2026-10-06T12:00:00.000Z',
    service: 'webapp',
    startedAt: '2026-10-06T11:59:30.000Z',
    stoppedAt: '2026-10-06T11:59:00.000Z',
    system: 'laptop-1',
  });
  expect(stops.find((s) => s.service === 'live')).toMatchObject({
    exitStatus: null,
    ongoing: true,
    result: null,
    startedAt: null,
  });
  expect(stops.find((s) => s.service === 'far-future')).toMatchObject({
    startedAt: '+275760-09-13T00:00:00.000Z',
    stoppedAt: '+010000-01-01T00:00:00.001Z',
  });
});

test('filters by exact System, Service, and inclusive since (with offset) and matches readServiceStops', async () => {
  await using h = await startHub();
  await send(h, [
    sentStop({ stoppedAt: STOP.stoppedAt - 1 }),
    STOP,
    sentStop({ stoppedAt: STOP.stoppedAt + 1 }),
    { ...STOP, service: 'webapp-worker' },
  ]);
  await send(h, [STOP], 'server-1');

  expect(
    (await read(h, '?system=server-1&service=webapp')).map((s) => [s.system, s.service]),
  ).toEqual([['server-1', 'webapp']]);
  expect(await read(h, '?system=laptop')).toEqual([]);
  expect(await read(h, '?service=Webapp')).toEqual([]);
  expect(
    (await read(h, '?system=laptop-1&service=webapp&since=2026-10-06T13:59:00%2B02:00')).map(
      (s) => s.stoppedAt,
    ),
  ).toEqual(['2026-10-06T11:59:00.001Z', '2026-10-06T11:59:00.000Z']);

  const direct = await readServiceStops(h.db.sql, {
    includeUnpaired: false,
    service: 'webapp',
    since: new Date(STOP.stoppedAt),
    system: 'laptop-1',
  });
  expect(direct).toEqual(
    await read(h, '?system=laptop-1&service=webapp&since=2026-10-06T11:59:00Z'),
  );
});

test('orders Systems and Services by code unit, then each Service’s stops newest first', async () => {
  await using h = await startHub();
  await Promise.all(
    ['a_b', 'ab', 'a-c', 'a-b', 'B'].map(async (system) => {
      await storeToken(h.db.sql, { pairedAt: NOW, system, token: `${system}-token` });
      await send(
        h,
        ['a_b', 'ab', 'a-c', 'a-b', 'B'].map((service) => sentStop({ service })),
        system,
      );
    }),
  );
  await send(h, [{ ...STOP, service: 'B', stoppedAt: STOP.stoppedAt + 1 }], 'B');

  const stops = await read(h);
  expect([...new Set(stops.map((s) => s.system))]).toEqual(['B', 'a-b', 'a-c', 'a_b', 'ab']);
  expect(stops.filter((s) => s.system === 'B').map((s) => [s.service, s.stoppedAt])).toEqual([
    ['B', '2026-10-06T11:59:00.001Z'],
    ['B', '2026-10-06T11:59:00.000Z'],
    ['a-b', '2026-10-06T11:59:00.000Z'],
    ['a-c', '2026-10-06T11:59:00.000Z'],
    ['a_b', '2026-10-06T11:59:00.000Z'],
    ['ab', '2026-10-06T11:59:00.000Z'],
  ]);
});

test('hides unpaired Systems by default, includes them on ?unpaired=include, and restores on re-pairing', async () => {
  await using h = await startHub();
  await send(h, [STOP]);
  await send(h, [STOP], 'server-1');
  await unpair(h.db.sql, 'laptop-1');

  expect((await read(h)).map((s) => [s.system, s.paired])).toEqual([['server-1', true]]);
  expect(await read(h, '?system=laptop-1')).toEqual([]);
  for (const query of ['?unpaired=include', '?unpaired=include&unpaired=include']) {
    // oxlint-disable-next-line no-await-in-loop -- two query checks.
    expect((await read(h, query)).map((s) => [s.system, s.paired])).toEqual([
      ['laptop-1', false],
      ['server-1', true],
    ]);
  }

  await storeToken(h.db.sql, { pairedAt: NOW, system: 'laptop-1', token: 'new-token' });
  expect((await read(h)).map((s) => s.system)).toEqual(['laptop-1', 'server-1']);
});

test('rejects invalid unpaired, system, and since query parameters with 400 before opening the database', async () => {
  const invalid = [
    '?unpaired=yes',
    '?unpaired=include&unpaired=yes',
    '?system=laptop-1&system=laptop-1',
    '?system=',
    '?since=2026-10-06',
    '?since=2026-02-30T00:00:00Z',
    '?since=2026-10-06T24:00:00Z',
  ];
  for (const query of invalid) {
    // oxlint-disable-next-line no-await-in-loop -- sequential validation checks.
    const response = await serviceStopsAnswer({
      database: () => {
        throw new Error('The database must not be opened.');
      },
      onError: (error) => {
        throw error;
      },
      url: new URL(`http://dashboard.test/api/v1/service-stops${query}`),
    });
    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toContain('text/plain');
  }
});

test('route GET handler passes the request query to the answer', async () => {
  const handlers = Route.options.server?.handlers;
  const handler = typeof handlers === 'object' ? handlers.GET : undefined;
  const response = await (handler as (ctx: { request: Request }) => Promise<Response>)({
    request: new Request('http://dashboard.test/api/v1/service-stops?unpaired=INCLUDE'),
  });
  expect(response.status).toBe(400);
});

test('answers 503 with plain text and calls onError when database opening or querying fails', async () => {
  const openErrors: unknown[] = [];
  const openFailed = await serviceStopsAnswer({
    database: () => Promise.reject(new Error('No database URL')),
    onError: (error) => openErrors.push(error),
    url: new URL('http://dashboard.test/api/v1/service-stops'),
  });
  expect(openFailed.status).toBe(503);
  expect(openFailed.headers.get('content-type')).toContain('text/plain');
  expect(await openFailed.text()).toBe('The dashboard cannot answer right now; try again later.');
  expect(openErrors).toEqual([new Error('No database URL')]);

  const h = await startHub();
  await h.db.sql.close();
  const queryErrors: unknown[] = [];
  const queryFailed = await ask(h, '', (error) => queryErrors.push(error));
  expect(queryFailed.status).toBe(503);
  expect(queryErrors).toHaveLength(1);
  await h.db[Symbol.asyncDispose]().catch(() => undefined);
});
