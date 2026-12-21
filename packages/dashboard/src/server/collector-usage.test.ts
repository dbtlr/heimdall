// The Collector's own CPU and resident memory as the Collectors page reads
// them: weighted bucket averages and the highest sample, gaps where no Report
// arrived, the latest sample, and the long ranges' buckets.

import { expect, test } from 'bun:test';

import { NOW, push, report, startHub } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import { sample } from '@heimdall/schema/testing';

import { readCollectorUsageSnapshot } from './collector-usage.ts';
import { readCollectorsPage } from './collectors.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MIB = 1024 ** 2;

// Samples every 15 s from `from` up to `to`, each with the Collector's use
// `at` gives for its time.
const samplesOf = (
  from: number,
  to: number,
  at: (t: number) => { cpuPercent: number; rssBytes: number },
) => {
  const samples = [];
  for (let t = from; t < to; t += 15 * SECOND) {
    samples.push({ ...sample(t), collector: at(t) });
  }
  return samples;
};

const send = async (h: Hub, samples: ReturnType<typeof samplesOf>) => {
  h.clock.now = NOW;
  const response = await push(
    h.hub,
    { ...report('server-1', []), samples },
    { token: 'server-token' },
  );
  expect(response.status).toBe(200);
};

const quiet = () => ({ cpuPercent: 0.5, rssBytes: 50 * MIB });

test('a short spike shows as the highest sample and is smoothed in its bucket’s average, and an offline interval is a gap, not zero', async () => {
  await using h = await startHub();
  const spikeAt = NOW - 58 * MINUTE;
  await send(h, [
    ...samplesOf(NOW - 60 * MINUTE, NOW - 50 * MINUTE, (t) =>
      t === spikeAt ? { cpuPercent: 40, rssBytes: 80 * MIB } : quiet(),
    ),
    // Offline from 50 to 30 minutes ago.
    ...samplesOf(NOW - 30 * MINUTE, NOW, quiet),
  ]);

  const usage = await readCollectorUsageSnapshot(h.db.sql, {
    name: 'server-1',
    now: NOW,
    range: '12h',
  });

  expect(usage.bucketMs).toBe(5 * MINUTE);
  expect(usage.edges).toBeUndefined();
  const [spiked, after] = usage.buckets;
  expect(spiked).toMatchObject({ cpuHigh: 40, rssHigh: 80 * MIB, samples: 20, t: NOW - HOUR });
  expect(spiked?.cpuAverage).toBeCloseTo((19 * 0.5 + 40) / 20, 9);
  expect(spiked?.rssAverage).toBeCloseTo(((19 * 50 + 80) * MIB) / 20, 3);
  expect(after).toMatchObject({ cpuAverage: 0.5, cpuHigh: 0.5, t: NOW - 55 * MINUTE });
  // No bucket stands in for the offline interval, so nothing reads zero.
  expect(usage.buckets.filter(({ t }) => t >= NOW - 50 * MINUTE && t < NOW - 30 * MINUTE)).toEqual(
    [],
  );
  expect(usage.buckets).toHaveLength(2 + 6);
  // The window before the first sample is missing, then the offline interval.
  expect(usage.gaps).toEqual([
    { from: NOW - 12 * HOUR, to: NOW - HOUR },
    { from: NOW - 50 * MINUTE, to: NOW - 30 * MINUTE },
  ]);
  expect(usage.latest).toEqual({ cpuPercent: 0.5, rssBytes: 50 * MIB, t: NOW - 15 * SECOND });
  expect(usage.sampled).toBe(true);
});

type Rollup = { cpu: [number, number]; rss: [number, number]; samples: number; t: number };

// Rollups as the Hub keeps them, the System's own Vitals flat, so a test can
// weigh buckets older than the raw samples.
const storeRollups = async (h: Hub, rollups: readonly Rollup[]) => {
  for (const { cpu, rss, samples, t } of rollups) {
    // oxlint-disable-next-line no-await-in-loop -- a handful of fixture rows.
    await h.db.sql`
      INSERT INTO vitals_rollups (
        system, bucket, samples, cpu_busy_min, cpu_busy_sum, cpu_busy_max, memory_used_min,
        memory_used_sum, memory_used_max, memory_total_max, load_1_min, load_1_sum, load_1_max,
        uptime_min, collector_cpu_sum, collector_cpu_max, collector_rss_sum, collector_rss_max
      )
      VALUES ('server-1', ${new Date(t)}, ${samples}, 10, ${10 * samples}, 10, 1, ${samples}, 1, 2,
              1, ${samples}, 1, 86400, ${cpu[0]}, ${cpu[1]}, ${rss[0]}, ${rss[1]})
    `;
  }
};

test('over 30 d a bucket averages every sample of its rollups, so a busy rollup of few samples weighs only its samples', async () => {
  await using h = await startHub();
  await send(h, samplesOf(NOW - MINUTE, NOW, quiet));
  // Two rollups in the 3-hour bucket from 09:00 UTC ten days ago: 20 quiet
  // samples, then 2 busy ones after the System woke.
  const nine = NOW - 10 * DAY - 3 * HOUR;
  await storeRollups(h, [
    { cpu: [10, 0.8], rss: [20 * 40 * MIB, 41 * MIB], samples: 20, t: nine },
    { cpu: [60, 50], rss: [2 * 90 * MIB, 95 * MIB], samples: 2, t: nine + 5 * MINUTE },
  ]);

  const usage = await readCollectorUsageSnapshot(h.db.sql, {
    name: 'server-1',
    now: NOW,
    range: '30d',
    timeZone: 'UTC',
  });

  expect(usage.bucketMs).toBe(3 * HOUR);
  expect(usage.edges?.[0]).toBe(NOW - 30 * DAY);
  const bucket = usage.buckets.find(({ t }) => t === nine);
  expect(bucket).toMatchObject({ cpuHigh: 50, rssHigh: 95 * MIB, samples: 22 });
  expect(bucket?.cpuAverage).toBeCloseTo(70 / 22, 9);
  expect(bucket?.rssAverage).toBeCloseTo(((20 * 40 + 2 * 90) * MIB) / 22, 3);
  // Every other bucket before today's is missing, never zero.
  expect(usage.buckets.map(({ t }) => t)).toEqual([nine, NOW - 3 * HOUR]);
  expect(usage.gaps).toEqual([
    { from: NOW - 30 * DAY, to: nine },
    { from: nine + 3 * HOUR, to: NOW - 3 * HOUR },
  ]);
});

test('over 1 y the buckets are the viewer’s local days', async () => {
  await using h = await startHub();
  await send(h, samplesOf(NOW - MINUTE, NOW, quiet));
  const day = Date.UTC(2026, 3, 1, 4, 0, 0);
  await storeRollups(h, [
    { cpu: [5, 1], rss: [10 * 30 * MIB, 30 * MIB], samples: 10, t: day + HOUR },
    { cpu: [15, 4], rss: [10 * 60 * MIB, 60 * MIB], samples: 10, t: day + 20 * HOUR },
  ]);

  const usage = await readCollectorUsageSnapshot(h.db.sql, {
    name: 'server-1',
    now: NOW,
    range: '1y',
    timeZone: 'America/New_York',
  });

  expect(usage.bucketMs).toBe(DAY);
  // 1 April begins at 04:00 UTC in New York, so both rollups share its day.
  const bucket = usage.buckets.find(({ t }) => t === day);
  expect(bucket).toMatchObject({ cpuAverage: 1, cpuHigh: 4, rssHigh: 60 * MIB, samples: 20 });
  expect(bucket?.rssAverage).toBe(45 * MIB);
});

test('a System with no accepted sample reads as never sampled, and one whose samples were pruned does not', async () => {
  await using h = await startHub();
  const none = await readCollectorUsageSnapshot(h.db.sql, {
    name: 'server-1',
    now: NOW,
    range: '12h',
  });
  expect(none).toMatchObject({ buckets: [], latest: undefined, sampled: false });

  // Heard from 20 days ago, its raw samples since pruned.
  await h.db.sql`
    INSERT INTO systems (name, last_seen_at) VALUES ('server-1', ${new Date(NOW - 20 * DAY)})
  `;
  await storeRollups(h, [{ cpu: [1, 1], rss: [MIB, MIB], samples: 1, t: NOW - 20 * DAY }]);
  const pruned = await readCollectorUsageSnapshot(h.db.sql, {
    name: 'server-1',
    now: NOW,
    range: '12h',
  });
  expect(pruned).toMatchObject({ buckets: [], latest: undefined, sampled: true });
});

test('every stored sample carries the Collector’s readings, so the samples divide its sums', async () => {
  await using h = await startHub();
  await send(h, samplesOf(NOW - MINUTE, NOW, quiet));
  expect(
    h.db.sql`UPDATE vitals_rollups SET collector_cpu_sum = NULL WHERE system = 'server-1'`,
  ).rejects.toThrow(/null/u);
  expect(
    h.db.sql`UPDATE vitals_samples SET collector_rss_bytes = NULL WHERE system = 'server-1'`,
  ).rejects.toThrow(/null/u);
});

test('the Collectors page reads the selected Collector’s use, else the default selection’s, over the range asked', async () => {
  await using h = await startHub();
  await send(h, samplesOf(NOW - 10 * MINUTE, NOW, quiet));
  const page = await readCollectorsPage(h.db.sql, {
    now: NOW,
    range: '6h',
    system: undefined,
    timeZone: undefined,
  });
  const selected = page.collectors[0]?.name;
  expect(page.usage?.name).toBe(selected);
  expect(page.usage?.range).toBe('6h');

  const named = await readCollectorsPage(h.db.sql, {
    now: NOW,
    range: '24h',
    system: 'server-1',
    timeZone: undefined,
  });
  expect(named.usage).toMatchObject({ name: 'server-1', range: '24h' });
  expect(named.usage?.buckets).toHaveLength(2);
});
