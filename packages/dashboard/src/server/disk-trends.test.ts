import { expect, test } from 'bun:test';

import { NOW, push, report, startHub, timeline } from '@heimdall/hub/testing';

import { conditionDetailView } from '../lib/condition-detail.ts';
import { diskForecast, forecastWords } from '../lib/disk-forecast.ts';
import { readConditionDetail } from './condition-detail.ts';
import { readDiskTrends } from './disk-trends.ts';
import { readSystemPage } from './system-detail.ts';

const DAY = 86_400_000;
const GIB = 1024 ** 3;

async function lowDiskId(h: Awaited<ReturnType<typeof startHub>>, mount: string) {
  await timeline(NOW).addCondition(h.db.sql, {
    kind: 'low_disk',
    level: 'note',
    raisedAt: -60,
    subject: mount,
    system: 'server-1',
  });
  const [row]: { id: string }[] = await h.db
    .sql`SELECT id FROM conditions WHERE kind = 'low_disk' AND subject = ${mount}`;
  if (row === undefined) {
    throw new Error('Expected the disk Condition.');
  }
  return row.id;
}

test('SQL summaries fit steady, noisy, flat, shrinking, full, and size-jittered mounts', async () => {
  await using h = await startHub();
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  await h.db.sql`DELETE FROM disk_rollups`;
  const fixtures = [
    ['/steady', 2, 100, 0, 0],
    ['/noisy', 1, 100, 0.3, 0],
    ['/flat', 0, 100, 0, 0],
    ['/shrinking', -1, 100, 0, 0],
    ['/full', 1, 200, 0, 0],
    ['/jitter', 2, 10, 0, 1],
  ] as const;

  const rows = fixtures.flatMap(([mount, rate, initial, noise, jitter]) =>
    Array.from({ length: 169 }, (_, hour) => ({
      bucket: new Date(NOW - 7 * DAY + hour * 3_600_000),
      mount,
      system: 'server-1',
      total_max: 200 * GIB + jitter * (hour % 9) * 1024 ** 2,
      used_max: Math.round(
        (initial + (rate * hour) / 24 + (hour % 2 === 0 ? noise : -noise)) * GIB,
      ),
    })),
  );
  await h.db.sql`INSERT INTO disk_rollups ${h.db.sql(rows)}`;

  const trends = await readDiskTrends(h.db.sql, { now: NOW, system: 'server-1' });
  expect(trends).toHaveLength(6);
  for (const [mount, rate] of fixtures) {
    const trend = trends.find((row) => row.mount === mount);
    expect(trend?.count).toBe(169);
    expect(trend?.growth?.bytesPerDay).toBeCloseTo(rate * GIB, -3);
  }
});

test('volume replacement resets fits past 1% size change, excludes the mixed swap bucket, and keeps <=1% changes', async () => {
  await using h = await startHub();
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  await h.db.sql`DELETE FROM disk_rollups`;
  const total = 1000 * GIB;
  await h.db.sql`INSERT INTO disk_rollups (system, mount, bucket, total_max, used_max)
    VALUES
      ('server-1', '/keep', ${new Date(NOW - 3 * DAY)}, ${total}, ${10 * GIB}),
      ('server-1', '/keep', ${new Date(NOW - 2 * DAY)}, ${total}, ${11 * GIB}),
      ('server-1', '/keep', ${new Date(NOW - DAY)}, ${total + 10 * GIB}, ${12 * GIB}),
      ('server-1', '/keep', ${new Date(NOW)}, ${total + 10 * GIB}, ${13 * GIB}),
      ('server-1', '/reset', ${new Date(NOW - 3 * DAY)}, ${total}, ${10 * GIB}),
      ('server-1', '/reset', ${new Date(NOW - 2 * DAY)}, ${total}, ${11 * GIB}),
      ('server-1', '/reset', ${new Date(NOW - DAY)}, ${total + 11 * GIB}, ${12 * GIB}),
      ('server-1', '/reset', ${new Date(NOW)}, ${total + 11 * GIB}, ${13 * GIB}),
      ('server-1', '/swap', ${new Date(NOW - 7 * DAY)}, ${100 * GIB}, ${90 * GIB}),
      ('server-1', '/swap', ${new Date(NOW - 2 * DAY)}, ${1024 * GIB}, ${90 * GIB}),
      ('server-1', '/swap', ${new Date(NOW - (47 * DAY) / 24)}, ${1024 * GIB}, ${Math.round((10 + 1 / 24) * GIB)}),
      ('server-1', '/swap', ${new Date(NOW - DAY)}, ${1024 * GIB}, ${11 * GIB}),
      ('server-1', '/swap', ${new Date(NOW)}, ${1024 * GIB}, ${12 * GIB})`;

  const trends = await readDiskTrends(h.db.sql, { now: NOW, system: 'server-1' });
  const of = (mount: string) => trends.find((t) => t.mount === mount);
  expect(of('/keep')).toMatchObject({ count: 4, sizeChanged: false });
  expect(of('/reset')).toMatchObject({ count: 1, sizeChanged: true });
  expect(of('/swap')?.growth?.bytesPerDay).toBeCloseTo(GIB, -3);
  expect(of('/swap')?.spanMs).toBe((47 * DAY) / 24);
});

test('fits growth starting at exactly one day and returns undefined just under a day', async () => {
  await using h = await startHub();
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  await h.db.sql`DELETE FROM disk_rollups`;
  await h.db.sql`INSERT INTO disk_rollups (system, mount, bucket, total_max, used_max)
    VALUES
      ('server-1', '/day', ${new Date(NOW - DAY)}, ${100 * GIB}, ${10 * GIB}),
      ('server-1', '/day', ${new Date(NOW)}, ${100 * GIB}, ${11 * GIB}),
      ('server-1', '/short', ${new Date(NOW - DAY + 5 * 60_000)}, ${100 * GIB}, ${10 * GIB}),
      ('server-1', '/short', ${new Date(NOW)}, ${100 * GIB}, ${11 * GIB})`;

  const trends = await readDiskTrends(h.db.sql, { now: NOW, system: 'server-1' });
  expect(trends.find((t) => t.mount === '/day')?.growth?.bytesPerDay).toBeCloseTo(GIB, -3);
  expect(trends.find((t) => t.mount === '/short')?.growth).toBeUndefined();
});

test('fits a mount that stopped reporting over the System’s 7-day window whether filtered or not', async () => {
  await using h = await startHub();
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  await h.db.sql`DELETE FROM disk_rollups`;
  await h.db.sql`INSERT INTO disk_rollups (system, mount, bucket, total_max, used_max)
    VALUES ('server-1', '/', ${new Date(NOW - 2 * DAY)}, ${100 * GIB}, ${10 * GIB}),
           ('server-1', '/', ${new Date(NOW)}, ${100 * GIB}, ${12 * GIB}),
           ('server-1', '/old', ${new Date(NOW - 8.5 * DAY)}, ${100 * GIB}, ${GIB}),
           ('server-1', '/old', ${new Date(NOW - 5 * DAY)}, ${100 * GIB}, ${12 * GIB}),
           ('server-1', '/old', ${new Date(NOW - 3 * DAY)}, ${100 * GIB}, ${13 * GIB})`;

  const all = await readDiskTrends(h.db.sql, { now: NOW, system: 'server-1' });
  const [filtered] = await readDiskTrends(h.db.sql, {
    mount: '/old',
    now: NOW,
    system: 'server-1',
  });
  const unfiltered = all.find((trend) => trend.mount === '/old');
  expect(unfiltered?.growth?.bytesPerDay).toBeCloseTo(GIB / 2, -3);
  expect(filtered?.growth?.bytesPerDay).toBe(unfiltered?.growth?.bytesPerDay);
});

test('System and Condition pages share the mount’s trend and ship only rendered fields', async () => {
  await using h = await startHub();
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  await h.db.sql`DELETE FROM disk_rollups`;
  await h.db.sql`INSERT INTO disk_rollups (system, mount, bucket, total_max, used_max)
    VALUES ('server-1', '/', ${new Date(NOW - 2 * DAY)}, ${100 * GIB}, ${10 * GIB}),
           ('server-1', '/', ${new Date(NOW)}, ${100 * GIB}, ${12 * GIB}),
           ('server-1', '/data', ${new Date(NOW - 2 * DAY)}, ${100 * GIB}, ${10 * GIB}),
           ('server-1', '/data', ${new Date(NOW)}, ${100 * GIB}, ${16 * GIB})`;

  const id = await lowDiskId(h, '/data');
  const system = await readSystemPage(h.db.sql, { name: 'server-1', now: NOW, range: '12h' });
  const detail = await readConditionDetail(h.db.sql, { id, name: 'server-1', now: NOW });

  expect(detail?.diskTrend?.mount).toBe('/data');
  expect(detail?.diskTrend?.growth?.bytesPerDay).toBeCloseTo(3 * GIB, -3);
  expect(detail?.diskTrend).toMatchObject(
    system?.detail.diskTrends.find((t) => t.mount === '/data') ?? {},
  );
  for (const trend of system?.detail.diskTrends ?? []) {
    expect(Object.keys(trend).toSorted()).toEqual(['growth', 'mount', 'sizeChanged', 'spanMs']);
  }
});

test('anchors quiet rates to newest reading, keeps current bucket fresh, and explains short post-swap fits', async () => {
  await using h = await startHub();
  await push(h.hub, report('server-1', [NOW, NOW + 290_000]), { token: 'server-token' });
  await h.db.sql`DELETE FROM disk_rollups`;
  await h.db.sql`INSERT INTO disk_rollups (system, mount, bucket, total_max, used_max)
    VALUES
      ('server-1', '/', ${new Date(NOW - 3 * DAY)}, ${100 * GIB}, ${80 * GIB}),
      ('server-1', '/', ${new Date(NOW)}, ${100 * GIB}, ${83 * GIB}),
      ('server-1', '/swapped', ${new Date(NOW - 7 * DAY)}, ${100 * GIB}, ${50 * GIB}),
      ('server-1', '/swapped', ${new Date(NOW - 6 * DAY)}, ${200 * GIB}, ${50 * GIB}),
      ('server-1', '/swapped', ${new Date(NOW)}, ${200 * GIB}, ${51 * GIB})`;

  const id = await lowDiskId(h, '/');
  const current = await readConditionDetail(h.db.sql, { id, name: 'server-1', now: NOW + 300_000 });
  expect(
    conditionDetailView(current as NonNullable<typeof current>, NOW + 300_000).rate?.text,
  ).toBe('+1.0 GiB a day over the last 3 days. At that rate it is full in about 17 days.');

  const later = NOW + 10 * DAY;
  const quiet = await readConditionDetail(h.db.sql, { id, name: 'server-1', now: later });
  expect(conditionDetailView(quiet as NonNullable<typeof quiet>, later).rate?.text).toBe(
    '+1.0 GiB a day over the 3 days to the newest reading. At that rate it is full in about 17 days from the newest reading.',
  );

  const page = await readSystemPage(h.db.sql, { name: 'server-1', now: later, range: '12h' });
  const swapped = page?.detail.diskTrends.find((t) => t.mount === '/swapped');
  expect(swapped).toMatchObject({ growth: undefined, sizeChanged: true });
  expect(
    forecastWords(
      diskForecast({
        bands: undefined,
        disk: { mount: '/swapped', totalBytes: 200 * GIB, usedBytes: 51 * GIB },
        growth: swapped?.growth,
        sizeChanged: swapped?.sizeChanged ?? false,
      }),
    ),
  ).toBe('Under a day of readings since the size changed, so no forecast.');
});
