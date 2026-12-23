import { expect, test } from 'bun:test';

import { MAX_REPORT_BYTES, MAX_SAMPLES_PER_REPORT } from '@heimdall/schema';
import { sample } from '@heimdall/schema/testing';
import { SQL } from 'bun';

import packageJson from '../package.json' with { type: 'json' };
import { createHub } from './hub.ts';
import { listSystems, NOW, push, report, silentServer, startHub } from './testing/hub.ts';

// A missing token answers 401; an unknown token answers 403 so the Collector
// keeps its Reports until the token is fixed.
test('auth rejects missing token with 401, unknown token with 403, and accepts case-insensitive bearer', async () => {
  await using h = await startHub();

  expect((await push(h.hub, report('laptop-1', [NOW]))).status).toBe(401);
  expect((await push(h.hub, report('laptop-1', [NOW]), { token: 'guess' })).status).toBe(403);
  const lowercaseBearer = await h.hub.fetch(
    new Request('http://hub.test/api/v1/reports', {
      body: JSON.stringify(report('laptop-1', [NOW])),
      headers: { authorization: 'bearer laptop-token' },
      method: 'POST',
    }),
  );
  expect(lowercaseBearer.status).toBe(200);
});

test('rejects invalid JSON, schema failures, and unknown schema versions with 422 and a reason', async () => {
  await using h = await startHub();

  for (const body of [
    '{"system": "laptop-1",',
    { ...report('laptop-1', [NOW]), samples: [] },
    { ...report('laptop-1', [NOW]), schemaVersion: 99 },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- each invalid payload in turn.
    const response = await push(h.hub, body, { token: 'laptop-token' });
    expect(response.status).toBe(422);
    // oxlint-disable-next-line no-await-in-loop -- read rejection reason.
    expect(await response.text()).not.toBe('');
  }
});

test('a body over the size cap is rejected as invalid', async () => {
  await using h = await startHub();
  const padding = 'x'.repeat(MAX_REPORT_BYTES);

  const response = await push(
    h.hub,
    { ...report('laptop-1', [NOW]), padding },
    { token: 'laptop-token' },
  );

  expect(response.status).toBe(422);
});

test('the largest Report the schema allows fits under the size cap', async () => {
  await using h = await startHub();
  const times = Array.from({ length: MAX_SAMPLES_PER_REPORT }, (_, i) => NOW + i * 15_000);
  const largest = report('laptop-1', times);
  for (const s of largest.samples) {
    s.disks = Array.from({ length: 8 }, (_, i) => ({
      mount: `/Volumes/A Rather Long Volume Name ${String(i)}`,
      totalBytes: 994_662_584_320,
      usedBytes: 412_316_860_416,
    }));
  }

  const response = await push(h.hub, largest, { token: 'laptop-token' });

  expect(response.status).toBe(200);
});

test('accepted Reports return stored/skipped counts and skip duplicate samples idempotently', async () => {
  await using h = await startHub();

  const first = await push(h.hub, report('laptop-1', [NOW - 30_000, NOW - 15_000]), {
    token: 'laptop-token',
  });
  expect(first.status).toBe(200);
  expect(await first.json()).toEqual({ skipped: 0, stored: 2 });

  const overlap = await push(h.hub, report('laptop-1', [NOW - 15_000, NOW]), {
    token: 'laptop-token',
  });
  expect(await overlap.json()).toEqual({ skipped: 1, stored: 1 });
});

test('samples are keyed by System, so two Systems may share a time', async () => {
  await using h = await startHub();
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });

  const response = await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });

  expect(await response.json()).toEqual({ skipped: 0, stored: 1 });
});

test('lastSeenAt never moves backward and still advances on a duplicate-only Report', async () => {
  await using h = await startHub();
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });

  h.clock.now = NOW - 60 * 60_000;
  await push(h.hub, report('laptop-1', [NOW + 15_000]), { token: 'laptop-token' });
  expect((await listSystems(h.db.sql))[0]?.lastSeenAt).toBe(NOW);

  h.clock.now = NOW + 60 * 60_000;
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });
  expect((await listSystems(h.db.sql))[0]?.lastSeenAt).toBe(NOW + 60 * 60_000);
});

const clockOffset = async (h: Awaited<ReturnType<typeof startHub>>) => {
  const [row]: { at: Date | null; ms: string | number | null }[] = await h.db.sql`
    SELECT clock_offset_ms AS ms, clock_offset_at AS at FROM systems WHERE name = 'laptop-1'
  `;
  return { at: row?.at?.getTime() ?? null, ms: row?.ms === null ? null : Number(row?.ms) };
};

test('records positive and negative clock offsets while rejected Reports record none', async () => {
  await using h = await startHub();

  await push(
    h.hub,
    { ...report('laptop-1', [NOW]), samples: [], sentAt: NOW + 42_000 },
    { token: 'laptop-token' },
  );
  expect(await clockOffset(h)).toEqual({ at: null, ms: null });

  await push(
    h.hub,
    { ...report('laptop-1', [NOW]), sentAt: NOW + 42_000 },
    { token: 'laptop-token' },
  );
  expect(await clockOffset(h)).toEqual({ at: NOW, ms: 42_000 });

  h.clock.now = NOW + 60_000;
  await push(
    h.hub,
    { ...report('laptop-1', [NOW + 15_000]), sentAt: NOW },
    { token: 'laptop-token' },
  );
  expect(await clockOffset(h)).toEqual({ at: NOW + 60_000, ms: -60_000 });
});

// A backlog Report takes long to upload; its upload time is not skew.
test('the offset counts from when the Report arrives, not from when its body has been read', async () => {
  await using h = await startHub();
  const body = new TextEncoder().encode(JSON.stringify(report('laptop-1', [NOW])));
  const slow = new ReadableStream({
    pull(controller) {
      h.clock.now = NOW + 90_000;
      controller.enqueue(body);
      controller.close();
    },
  });

  const response = await h.hub.fetch(
    new Request('http://hub.test/api/v1/reports', {
      body: slow,
      duplex: 'half',
      headers: { authorization: 'Bearer laptop-token' },
      method: 'POST',
    }),
  );

  expect(response.status).toBe(200);
  expect(await clockOffset(h)).toEqual({ at: NOW, ms: 0 });
});

// PostgreSQL cannot store NUL or a lone surrogate.
test('text PostgreSQL cannot store is kept as a replacement character', async () => {
  await using h = await startHub();
  const odd = {
    ...sample(NOW),
    disks: [{ mount: '/a\u0000b\uD800c', totalBytes: 1, usedBytes: 0 }],
  };

  const response = await push(
    h.hub,
    {
      ...report('laptop-1', [NOW]),
      collector: { arch: 'arm\u000064', platform: 'darwin', version: '0.1\u0000' },
      samples: [odd],
    },
    { token: 'laptop-token' },
  );

  expect(response.status).toBe(200);
  const [stored] = await h.db.sql`
    SELECT s.collector_version, s.collector_arch, v.disks
    FROM systems s JOIN vitals_samples v ON v.system = s.name
  `;
  expect(stored).toEqual({
    collector_arch: 'arm\uFFFD64',
    collector_version: '0.1\uFFFD',
    disks: [{ mount: '/a\uFFFDb\uFFFDc', totalBytes: 1, usedBytes: 0 }],
  });
});

test('sample times up to the last a Date can hold are stored exactly', async () => {
  await using h = await startHub();
  const last = 8_640_000_000_000_000;
  const times = Array.from({ length: MAX_SAMPLES_PER_REPORT }, (_, i) => last - 1000 + i);

  const response = await push(h.hub, report('laptop-1', times), { token: 'laptop-token' });

  expect(await response.json()).toEqual({ skipped: 0, stored: MAX_SAMPLES_PER_REPORT });
  const [newest] = await h.db.sql`SELECT max(t) AS t FROM vitals_samples`;
  expect(newest.t.getTime()).toBe(last - 1);
});

test('a Report the database cannot take is answered 503, so the Collector retries it', async () => {
  await using h = await startHub();
  await h.db.sql.close();

  const response = await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });

  expect(response.status).toBe(503);
  expect(h.errors).toHaveLength(1);
});

const getHealth = (hub: Awaited<ReturnType<typeof startHub>>['hub']) =>
  hub.fetch(new Request('http://hub.test/api/health'));

test('health check returns 200 with version when DB answers, 503 without error when closed, and 404 on unknown routes/methods', async () => {
  await using h = await startHub();

  const ok = await getHealth(h.hub);
  expect(ok.status).toBe(200);
  expect(ok.headers.get('content-type')).toContain('application/json');
  expect(await ok.json()).toEqual({ database: 'ok', version: packageJson.version });

  const notFound = await Promise.all([
    h.hub.fetch(new Request('http://hub.test/')),
    h.hub.fetch(new Request('http://hub.test/?unpaired')),
    h.hub.fetch(new Request('http://hub.test/api/health', { method: 'POST' })),
  ]);
  expect(notFound.map((r) => r.status)).toEqual([404, 404, 404]);

  await h.db.sql.close();
  const down = await getHealth(h.hub);
  expect(down.status).toBe(503);
  expect(down.headers.get('content-type')).toContain('application/json');
  expect(await down.json()).toEqual({
    database: 'not answering',
    version: packageJson.version,
  });
  expect(h.errors).toHaveLength(0);
});

test('the health check gives up with 503 on a database that hangs', async () => {
  await using h = await startHub();
  await using silent = silentServer();
  const sql = new SQL(`postgres://heimdall@localhost:${String(silent.port)}/heimdall`);
  const hub = createHub({
    delivery: h.delivery,
    healthTimeoutMs: 50,
    limits: h.limits,
    now: () => NOW,
    onError: (error) => h.errors.push(error),
    onWarn: (message) => h.warnings.push(message),
    openDelivery: h.openDelivery,
    prices: h.prices,
    retention: h.retention,
    sql,
  });

  const response = await getHealth(hub).finally(() => void sql.close({ timeout: 0 }));

  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    database: 'not answering',
    version: packageJson.version,
  });
  expect(h.errors).toHaveLength(0);
});
