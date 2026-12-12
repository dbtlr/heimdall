import { describe, expect, test } from 'bun:test';

import { NOW, push, report, startHub, timeline, unpair } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';

import { findGaps, inSnapshot, laneStatus, projectOf, readFleetGlance } from './fleet-overview.ts';

const MINUTE = 60_000;
const BUCKET = 5 * MINUTE;
const HOUR = 12 * BUCKET;

const { addCondition } = timeline(NOW);
const seconds = (ms: number) => ms / 1000;

const overview = (h: Hub, now = NOW, unpaired = false) =>
  readFleetGlance(h.db.sql, { now, unpaired });

const lane = async (h: Hub, name: string, now = NOW) => {
  const found = (await overview(h, now)).lanes.find((l) => l.name === name);
  if (found === undefined) {
    throw new Error(`no lane for ${name}`);
  }
  return found;
};

const hear = async (
  h: Hub,
  system: string,
  {
    cpu = [],
    receivedAt = NOW,
    sleeps,
    times = [receivedAt],
  }: { cpu?: number[]; receivedAt?: number; sleeps?: boolean; times?: number[] } = {},
) => {
  h.clock.now = receivedAt;
  const sent = report(system, times);
  for (const [i, busyPercent] of cpu.entries()) {
    const sample = sent.samples[i];
    if (sample !== undefined) {
      sample.cpu = { busyPercent };
    }
  }
  const response = await push(
    h.hub,
    { ...sent, sleeps },
    { token: `${system.split('-')[0]}-token` },
  );
  expect(response.status).toBe(200);
};

const silence = (h: Hub, system: string, until: number) =>
  h.db.sql`
    INSERT INTO silences (system, until, created_at)
    VALUES (${system}, ${new Date(until)}, ${new Date(NOW - HOUR)})
  `;

describe('pure helpers', () => {
  test('projectOf prefers repository folder name and falls back to working directory', () => {
    expect(projectOf('/srv/work/api/', '/srv/trees/feature')).toBe('api');
    expect(projectOf('/', '/notes')).toBe('notes');
    expect(projectOf(null, '/srv/trees/feature')).toBe('feature');
    expect(projectOf(null, null)).toBeUndefined();
  });

  test('findGaps merges missing buckets and detects leading, trailing, and aligned gaps', () => {
    const from = NOW - 6 * HOUR;
    const all = Array.from({ length: 72 }, (_, i) => from + i * BUCKET);
    expect(findGaps(all, { from, now: NOW })).toEqual([]);
    expect(
      findGaps(
        all.filter((t) => t < NOW - 3 * HOUR || t >= NOW - 3 * HOUR + 3 * BUCKET),
        { from, now: NOW },
      ),
    ).toEqual([{ from: NOW - 3 * HOUR, to: NOW - 3 * HOUR + 3 * BUCKET }]);
    expect(
      findGaps([from + 2 * BUCKET, from + 3 * BUCKET], { from, now: NOW + 2 * MINUTE }),
    ).toEqual([
      { from, to: from + 2 * BUCKET },
      { from: from + 4 * BUCKET, to: NOW },
    ]);
    expect(findGaps([], { from: from + MINUTE, now: from + 2 * BUCKET })).toEqual([
      { from, to: from + 2 * BUCKET },
    ]);
  });

  test('laneStatus prioritizes unpaired, never_seen, needs_you, asleep, and up', () => {
    const base = {
      hasOpenCondition: false,
      lastSeenAt: NOW,
      now: NOW,
      paired: true,
      sleeps: false,
    };
    expect(laneStatus({ ...base, lastSeenAt: NOW - 2 * MINUTE, sleeps: true })).toBe('up');
    expect(laneStatus({ ...base, lastSeenAt: NOW - 2 * MINUTE - 1, sleeps: true })).toBe('asleep');
    expect(laneStatus({ ...base, lastSeenAt: NOW - 3 * MINUTE })).toBe('up');
    expect(laneStatus({ ...base, hasOpenCondition: true, paired: false })).toBe('unpaired');
    expect(laneStatus({ ...base, hasOpenCondition: true, lastSeenAt: undefined })).toBe(
      'never_seen',
    );
    expect(
      laneStatus({ ...base, hasOpenCondition: true, lastSeenAt: NOW - 3 * MINUTE, sleeps: true }),
    ).toBe('needs_you');
  });
});

describe('readFleetGlance', () => {
  test('reads asleep/up status, newest Vitals with memory %, and handles no samples or zero memory capacity', async () => {
    await using h = await startHub();
    expect((await lane(h, 'laptop-1')).latest).toBeUndefined();

    await hear(h, 'laptop-1', { receivedAt: NOW - 3 * MINUTE, sleeps: true });
    await hear(h, 'server-1', { cpu: [30], times: [NOW - 10 * MINUTE] });
    await hear(h, 'server-1', { cpu: [70], times: [NOW - MINUTE] });
    await addCondition(h.db.sql, {
      clearedAt: seconds(-HOUR / 2),
      kind: 'service_down',
      raisedAt: seconds(-HOUR),
      system: 'server-1',
    });

    expect(await lane(h, 'laptop-1')).toMatchObject({ sleeps: true, status: 'asleep' });
    expect(await lane(h, 'server-1')).toMatchObject({
      latest: { cpuBusyPercent: 70, memoryUsedPercent: 37.5, t: NOW - MINUTE },
      status: 'up',
    });

    const zeroMem = report('server-1', [NOW]);
    if (zeroMem.samples[0]) {
      zeroMem.samples[0].memory = { totalBytes: 0, usedBytes: 0 };
    }
    expect((await push(h.hub, zeroMem, { token: 'server-token' })).status).toBe(200);
    expect((await lane(h, 'server-1')).latest?.memoryUsedPercent).toBeUndefined();
  });

  test('lists open Conditions newest first (leaving notes healthy until warning/alert) and excludes cleared Conditions', async () => {
    await using h = await startHub();
    await hear(h, 'server-1', { times: [NOW - 3 * HOUR] });
    await hear(h, 'laptop-1');
    await addCondition(h.db.sql, {
      kind: 'low_disk',
      level: 'note',
      raisedAt: -7200,
      subject: '/',
      system: 'server-1',
    });
    await addCondition(h.db.sql, {
      clearedAt: -60,
      kind: 'drift',
      raisedAt: -300,
      system: 'server-1',
    });

    const withNote = await overview(h);
    expect(withNote.lanes.find(({ name }) => name === 'server-1')?.status).toBe('up');
    expect(withNote.attention.map(({ kind, level }) => [kind, level])).toEqual([
      ['low_disk', 'note'],
    ]);

    await addCondition(h.db.sql, {
      kind: 'job_failing',
      level: 'alert',
      raisedAt: -600,
      subject: 'backup',
      system: 'server-1',
    });
    const withAlert = await overview(h);
    expect(withAlert.lanes.find(({ name }) => name === 'server-1')?.status).toBe('needs_you');
    expect(withAlert.attention.map(({ kind, system }) => [kind, system])).toEqual([
      ['job_failing', 'server-1'],
      ['low_disk', 'server-1'],
    ]);
  });

  test('counts unpaired Systems, hides them by default, shows them with history and Conditions when requested, and handles all-unpaired', async () => {
    await using h = await startHub();
    const initial = await overview(h, NOW, true);
    expect(initial.unpairedCount).toBe(0);
    expect(initial.lanes.map(({ name, status }) => [name, status])).toEqual([
      ['laptop-1', 'never_seen'],
      ['server-1', 'never_seen'],
    ]);

    await hear(h, 'server-1');
    await hear(h, 'laptop-1', { cpu: [42], times: [NOW - 10 * MINUTE] });
    await addCondition(h.db.sql, {
      kind: 'low_disk',
      raisedAt: -3600,
      subject: '/',
      system: 'laptop-1',
    });
    await unpair(h.db.sql, 'laptop-1');

    const hidden = await overview(h);
    expect(hidden.lanes.map(({ name }) => name)).toEqual(['server-1']);
    expect(hidden.unpairedLanes).toEqual([]);
    expect(hidden.unpairedCount).toBe(1);
    expect(hidden.attention).toEqual([]);

    const shown = await overview(h, NOW, true);
    expect(shown.unpairedLanes).toMatchObject([
      { latest: { cpuBusyPercent: 42 }, name: 'laptop-1', status: 'unpaired' },
    ]);
    expect(shown.attention).toMatchObject([
      { kind: 'low_disk', system: 'laptop-1', unpaired: true },
    ]);

    await unpair(h.db.sql, 'server-1');
    const nonePaired = await overview(h, NOW, true);
    expect(nonePaired.lanes).toEqual([]);
    expect(nonePaired.unpairedCount).toBe(2);
  });

  test('carries deliveryFailingSince independently of lanes, attention, and pairing', async () => {
    await using h = await startHub();
    const before = await overview(h);
    expect(before.deliveryFailingSince).toBeUndefined();

    await h.db.sql`UPDATE delivery_status SET failing_since = ${new Date(NOW - 30 * MINUTE)}`;
    const failing = await overview(h);
    expect(failing.deliveryFailingSince).toBe(NOW - 30 * MINUTE);
    expect(failing.lanes).toEqual(before.lanes);
    expect(failing.attention).toEqual(before.attention);

    await unpair(h.db.sql, 'server-1');
    await unpair(h.db.sql, 'laptop-1');
    expect((await overview(h)).deliveryFailingSince).toBe(NOW - 30 * MINUTE);
  });

  test('carries active silences per System, ignores expired ones, clears on unpair, and changes nothing else', async () => {
    await using h = await startHub();
    await hear(h, 'server-1');
    await addCondition(h.db.sql, {
      kind: 'low_disk',
      level: 'alert',
      raisedAt: -3600,
      subject: '/',
      system: 'server-1',
    });
    const before = await overview(h);

    await silence(h, 'server-1', NOW + 2 * HOUR);
    await silence(h, 'laptop-1', NOW);
    const silenced = await overview(h);
    expect(silenced.lanes.find((l) => l.name === 'server-1')).toMatchObject({
      silencedUntil: NOW + 2 * HOUR,
      status: 'needs_you',
    });
    expect(silenced.lanes.find((l) => l.name === 'laptop-1')?.silencedUntil).toBeUndefined();
    expect((await lane(h, 'laptop-1', NOW - MINUTE)).silencedUntil).toBe(NOW);
    expect(silenced.attention).toEqual(before.attention);

    await unpair(h.db.sql, 'server-1');
    expect((await overview(h, NOW, true)).unpairedLanes[0]?.silencedUntil).toBeUndefined();
  });

  test('inSnapshot executes read-only with JIT disabled', async () => {
    await using h = await startHub();
    const settings = inSnapshot(async (tx, _input: undefined) => {
      const [row]: { jit: string; readOnly: string }[] =
        await tx`SELECT current_setting('jit') AS jit, current_setting('transaction_read_only') AS "readOnly"`;
      return row;
    });
    expect(await settings(h.db.sql, undefined)).toEqual({ jit: 'off', readOnly: 'on' });
  });
});
